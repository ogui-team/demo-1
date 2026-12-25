/**
 * createVideoCapture — capture the live `<canvas>` into a WebM recording.
 *
 * WHY THIS MODULE IS IN 4-RUNTIME
 * -------------------------------
 * The capture needs the real canvas element (which the renderer owns) and the
 * DOM (key events + the download link), so it sits above every layer that
 * can host them. Layer 0 stays DOM-free: this module imports no layer-0
 * DOM utilities, it only reads the action registry to find the toggle key.
 *
 * LAYOUT
 * ------
 * - `createVideoCapture(canvas)` builds a controller for one canvas.
 * - The controller toggles on the `video_capture` keybinding action (press,
 *   toggle; the binding is tap-shaped, `hold: false`).
 * - `start()` calls `canvas.captureStream()` and `new MediaRecorder(stream)`.
 * - Chunks arrive via `ondataavailable`; on stop the recorder emits `onstop`,
 *   the chunks assemble into a Blob, which becomes a download
 *   (`recording.webm`).
 * - `dispose()` stops the recorder, stops the stream tracks and removes the
 *   REC indicator. Without it the MediaStream would linger and the indicator
 *   would leak the DOM.
 *
 * FAILURE MODES
 * -------------
 * - `MediaRecorder` or `canvas.captureStream` missing (headless / sim
 *   mode): the controller reports `supported: false` and every method is a
 *   no-op. The keybinding handler is never attached.
 * - A MediaRecorder error mid-recording: the recording is torn down and the
 *   indicator hidden; no download is triggered for a partial recording.
 */

import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
import { VideoCaptureUI } from '../../ui/VideoCaptureUI';

const DOWNLOAD_FILENAME = 'recording.webm';
const DEFAULT_MIME_TYPE = 'video/webm';

export interface VideoCaptureController {
  /** True when a MediaRecorder and a canvas captureStream are available. */
  readonly supported: boolean;
  /** True while a recording session is active. */
  isRecording(): boolean;
  /** Begin a recording (no-op when unsupported or already recording). */
  start(): void;
  /** Stop a recording; the assembled WebM downloads when the recorder fires onstop. */
  stop(): void;
  /** Toggle start/stop. */
  toggle(): void;
  /** Stop the recorder, drop stream tracks and remove the indicator. */
  dispose(): void;
}

/**
 * Pick a MIME type the Recorder accepts. Browsers without `isTypeSupported`
 * get the default webm; the loop only consults support when it exists.
 */
function pickMimeType(RecorderCtor: typeof MediaRecorder): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', DEFAULT_MIME_TYPE];
  for (const mime of candidates) {
    try {
      if (typeof RecorderCtor.isTypeSupported === 'function' && RecorderCtor.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // A throwing isTypeSupported probe must not abort the search.
    }
  }
  return DEFAULT_MIME_TYPE;
}

export function createVideoCapture(canvas: HTMLCanvasElement): VideoCaptureController {
  const doc = canvas.ownerDocument ?? document;
  const win = doc.defaultView ?? window;
  const logger = getEngineLogger();

  const recorderCtor: typeof MediaRecorder | null =
    typeof MediaRecorder !== 'undefined' ? MediaRecorder : null;
  const canCaptureStream = typeof canvas.captureStream === 'function';
  const supported = recorderCtor !== null && canCaptureStream;

  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let chunks: Blob[] = [];
  let ui: VideoCaptureUI | null = null;
  let recording = false;
  let disposed = false;

  function teardownRecorder(): void {
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // A track already stopped must not throw.
        }
      }
      stream = null;
    }
    recorder = null;
    chunks = [];
  }

  function download(blob: Blob): void {
    if (blob.size === 0) return;
    const url = URL.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = url;
    link.download = DOWNLOAD_FILENAME;
    link.style.display = 'none';
    doc.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      // Defer the revoke: the download needs the object URL alive at click
      // time, and revoke on the next macrotask keeps the blob usable.
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  }

  function start(): void {
    if (disposed || recording || !supported || !recorderCtor || !canCaptureStream) return;

    let captureStream: MediaStream;
    try {
      captureStream = canvas.captureStream();
    } catch (err) {
      logger.warn('VideoCapture', `canvas.captureStream failed: ${String(err)}`);
      return;
    }

    let newRecorder: MediaRecorder;
    try {
      newRecorder = new recorderCtor(captureStream, {
        mimeType: pickMimeType(recorderCtor),
      });
    } catch (err) {
      logger.warn('VideoCapture', `MediaRecorder construction failed: ${String(err)}`);
      for (const track of captureStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      return;
    }

    stream = captureStream;
    recorder = newRecorder;
    chunks = [];

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunks.push(event.data);
      }
    };
    recorder.onstop = () => {
      const mimeType = recorder?.mimeType || DEFAULT_MIME_TYPE;
      const blob = new Blob(chunks, { type: mimeType });
      const collected = chunks;
      chunks = [];
      teardownRecorder();
      download(blob);
      void collected;
    };
    recorder.onerror = (event: Event) => {
      const detail = (event as unknown as { error?: unknown } | null)?.error ?? event;
      logger.warn('VideoCapture', `recorder error: ${String(detail)}`);
      recording = false;
      ui?.hide();
      teardownRecorder();
    };

    try {
      newRecorder.start();
    } catch (err) {
      logger.warn('VideoCapture', `recorder start failed: ${String(err)}`);
      teardownRecorder();
      return;
    }

    recording = true;
    if (!ui) ui = new VideoCaptureUI(doc);
    ui.show();
  }

  function stop(): void {
    if (!recording || !recorder) return;
    recording = false;
    ui?.hide();
    try {
      recorder.stop();
    } catch (err) {
      logger.warn('VideoCapture', `recorder stop failed: ${String(err)}`);
      teardownRecorder();
    }
  }

  function toggle(): void {
    if (recording) {
      stop();
    } else {
      start();
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    // Repeat must not re-toggle: a held binding would fire every repeat
    // tick. The action is tap-shaped anyway (hold: false in the registry).
    if (event.repeat) return;
    if (!isActionBindingActive(event, 'video_capture')) return;
    event.preventDefault();
    toggle();
  }

  if (supported) {
    win.addEventListener('keydown', onKeyDown);
  }

  return {
    supported,
    isRecording: () => recording,
    start,
    stop,
    toggle,
    dispose,
  };

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    if (supported) {
      win.removeEventListener('keydown', onKeyDown);
    }
    if (recording && recorder) {
      recording = false;
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    // Drop the recorder's stop handler so dispose does not download a
    // partial recording.
    if (recorder) {
      recorder.onstop = null;
      recorder.ondataavailable = null;
      recorder.onerror = null;
    }
    teardownRecorder();
    if (ui) {
      ui.dispose();
      ui = null;
    }
  }
}

/**
 * Bootstrap-style entry point: resolve the canvas (the engine renderer may
 * not be wired yet on some boot paths, so a null/undefined canvas makes the
 * controller unsupported) and create the capture controller for it.
 *
 * This is the function the bootstrap calls; it is a thin convenience so the
 * wiring site stays one line.
 */
export function initVideoCapture(canvas: HTMLCanvasElement | null | undefined): VideoCaptureController | null {
  if (!canvas || typeof (canvas as HTMLCanvasElement).captureStream !== 'function') {
    return null;
  }
  return createVideoCapture(canvas);
}

export interface FlightRecorderEntry {
  timestamp: number;
  eventType: string;
  details: Record<string, string | number | boolean | null>;
}

const MAX_RECORDS = 30;

function safeSerializeDetail(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) {
    return null;
  }

  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') {
    return value as string | number | boolean;
  }

  if (Array.isArray(value)) {
    return value.length;
  }

  if (type === 'object') {
    return Object.keys(value as Record<string, unknown>).join(',');
  }

  return String(value);
}

function sanitizeDetails(details: Record<string, unknown>): Record<string, string | number | boolean | null> {
  const sanitized: Record<string, string | number | boolean | null> = {};
  for (const key of Object.keys(details)) {
    sanitized[key] = safeSerializeDetail(details[key]);
  }
  return sanitized;
}

export class FlightRecorder {
  private buffer: FlightRecorderEntry[] = [];
  private frameCounter = 0;
  private clickListener: ((event: MouseEvent) => void) | null = null;
  private sampleFrame: number | null = null;
  // The sampler re-arms itself every frame and nothing could ever take it out
  // of rotation, so `dispose()` left an infinite rAF loop running for the life
  // of the page — including after `Engine.stop()`.
  private disposed = false;

  constructor() {
    if (typeof document !== 'undefined') {
      this.clickListener = this.onDomClick;
      document.addEventListener('click', this.clickListener, { passive: true });
    }

    if (typeof requestAnimationFrame === 'function') {
      this.sampleTicks();
    }
  }

  public recordAction(type: string, details: Record<string, unknown> = {}): void {
    const entry: FlightRecorderEntry = {
      timestamp: performance.now(),
      eventType: type,
      details: sanitizeDetails(details),
    };

    this.buffer.push(entry);

    if (this.buffer.length > MAX_RECORDS) {
      this.buffer.shift();
    }
  }

  public recordSceneChange(sceneName: string): void {
    this.recordAction('scene_change', { sceneName });
  }

  public recordToolActivation(toolName: string): void {
    this.recordAction('tool_activation', { toolName });
  }

  public getEntries(): FlightRecorderEntry[] {
    return [...this.buffer];
  }

  public clear(): void {
    this.buffer = [];
  }

  public dispose(): void {
    // Stop the sampler first: it is the only part of this class that keeps
    // itself alive after the recorder is meant to be gone.
    this.disposed = true;
    if (this.sampleFrame !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.sampleFrame);
    }
    this.sampleFrame = null;

    if (this.clickListener && typeof document !== 'undefined') {
      document.removeEventListener('click', this.clickListener, { passive: true } as AddEventListenerOptions);
      this.clickListener = null;
    }
    this.clear();
  }

  private onDomClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target.tagName.toLowerCase() : 'unknown';
    this.recordAction('ui_click', {
      target,
      button: event.button,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
    });
  };

  private sampleTicks(): void {
    if (this.disposed) return;

    this.frameCounter += 1;
    if (this.frameCounter >= 60) {
      this.recordAction('tick_sample', { sampledFrames: this.frameCounter });
      this.frameCounter = 0;
    }
    this.sampleFrame = requestAnimationFrame(() => this.sampleTicks());
  }
}

export const flightRecorder = new FlightRecorder();

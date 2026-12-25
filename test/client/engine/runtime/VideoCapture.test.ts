// @vitest-environment happy-dom
//
// Mocks `MediaRecorder` and stubs `canvas.captureStream`, so this suite proves
// the start / stop / chunk / download blob flow without a GL context and
// without recording real video.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@engine/0-foundation/logging/EngineLogger', () => ({
  getEngineLogger: vi.fn(() => ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  })),
}))

import { createVideoCapture } from '../../../../client/src/4-runtime/runtime/bootstrap/createVideoCapture'

interface FakeMediaRecorder {
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
  mimeType: string
  ondataavailable: ((event: { data: { size: number } }) => void) | null
  onstop: (() => void) | null
  onerror: ((error: unknown) => void) | null
}

function makeRecorder(): FakeMediaRecorder {
  return {
    start: vi.fn(),
    stop: vi.fn(),
    mimeType: 'video/webm',
    ondataavailable: null,
    onstop: null,
    onerror: null,
  }
}

function stubMediaRecorder(ctors: FakeMediaRecorder[]): void {
  const ctor = vi.fn(function MediaRecorder(_stream: any, options: any) {
    const recorder = makeRecorder()
    recorder.mimeType = options?.mimeType ?? recorder.mimeType
    ctors.push(recorder)
    // Return the object so `new MediaRecorder(...)` yields the same instance
    // the test can later drive (ondataavailable / onstop live on it).
    return recorder
  } as any)
  ctor.isTypeSupported = vi.fn(() => true)
  ;(globalThis as any).MediaRecorder = ctor
}

function stubCaptureStream(canvas: HTMLCanvasElement): void {
  canvas.captureStream = vi.fn(() => ({
    getTracks: vi.fn((): any[] => []),
  })) as any
}

describe('createVideoCapture', () => {
  let canvas: HTMLCanvasElement
  let recorders: FakeMediaRecorder[]

  const win = document.defaultView ?? window

  beforeEach(() => {
    vi.restoreAllMocks()
    recorders = []
    stubMediaRecorder(recorders)
    canvas = document.createElement('canvas')
    stubCaptureStream(canvas)
  })

  afterEach(() => {
    ;(globalThis as any).MediaRecorder = undefined
  })

  it('is unsupported when MediaRecorder is missing', () => {
    ;(globalThis as any).MediaRecorder = undefined
    const ctrl = createVideoCapture(canvas)
    expect(ctrl.supported).toBe(false)
    expect(ctrl.isRecording()).toBe(false)
    ctrl.start()
    ctrl.stop()
    ctrl.toggle()
    ctrl.dispose()
    expect(recorders).toHaveLength(0)
  })

  it('starts recording on the video_capture key (KeyU)', () => {
    const ctrl = createVideoCapture(canvas)
    expect(ctrl.supported).toBe(true)
    expect(recorders.length).toBe(0)

    win.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', key: 'u' }))

    expect(recorders.length).toBe(1)
    expect(recorders[0].start).toHaveBeenCalledTimes(1)
    expect(ctrl.isRecording()).toBe(true)
  })

  it('ignores repeated keys while recording', () => {
    const ctrl = createVideoCapture(canvas)
    win.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', key: 'u' }))
    win.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', key: 'u', repeat: true }))

    expect(recorders.length).toBe(1)
    expect(recorders[0].start).toHaveBeenCalledTimes(1)
    expect(ctrl.isRecording()).toBe(true)
  })

  it('stops on a second press and assembles chunks into a downloaded blob', async () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake')
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const append = vi.spyOn(document.body, 'appendChild')
    const clicks: Element[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: Element) {
      clicks.push(this)
    })

    const ctrl = createVideoCapture(canvas)
    const keyDown = new KeyboardEvent('keydown', { code: 'KeyU', key: 'u' })

    win.dispatchEvent(keyDown) // start
    expect(ctrl.isRecording()).toBe(true)

    const recorder = recorders[recorders.length - 1]
    recorder.ondataavailable!({ data: { size: 10 } })
    recorder.ondataavailable!({ data: { size: 20 } })
    expect(createObjectUrl).not.toHaveBeenCalled()

    win.dispatchEvent(keyDown) // stop
    expect(ctrl.isRecording()).toBe(false)
    expect(recorder.stop).toHaveBeenCalledTimes(1)

    recorder.onstop!()
    expect(createObjectUrl).toHaveBeenCalledTimes(1)
    expect(createObjectUrl.mock.calls[0][0]).toBeInstanceOf(Blob)

    const anchor = (append.mock.calls.find(
      ([el]) => el instanceof HTMLAnchorElement && el.getAttribute('download') === 'recording.webm',
    )?.[0] as HTMLAnchorElement | undefined)
    expect(anchor?.download).toBe('recording.webm')
    expect(clicks).toContain(anchor)

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(revoke).toHaveBeenCalledWith('blob:fake')

    ctrl.dispose()
  })

  it('collects multiple chunks and assembles them into one blob on stop', () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake')
    const ctrl = createVideoCapture(canvas)
    win.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', key: 'u' }))

    const recorder = recorders[recorders.length - 1]
    recorder.ondataavailable!({ data: { size: 1 } })
    recorder.ondataavailable!({ data: { size: 2 } })
    recorder.onstop!()

    const blob = createObjectUrl.mock.calls[0][0] as Blob
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type).toContain('video/webm')
    ctrl.dispose()
  })

  it('disposes without downloading a partial recording', () => {
    const createObjectUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake')
    const ctrl = createVideoCapture(canvas)
    win.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyU', key: 'u' }))
    expect(createObjectUrl).not.toHaveBeenCalled()

    ctrl.dispose()
    expect(createObjectUrl).not.toHaveBeenCalled()
    expect(ctrl.isRecording()).toBe(false)
    expect(() => ctrl.dispose()).not.toThrow() // idempotent
  })
})

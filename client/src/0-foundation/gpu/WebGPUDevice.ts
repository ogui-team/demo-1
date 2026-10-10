export class WebGPUDevice {
  /**
   * Requests an adapter and a device, or resolves null when WebGPU is absent
   * (no `navigator.gpu`) or no adapter can be obtained. Never throws — callers
   * fall back to the WebGL path.
   */
  static async create(): Promise<GPUDevice | null> {
    if (typeof navigator === 'undefined' || !navigator.gpu) {
      return null
    }
    const adapter = await navigator.gpu.requestAdapter()
    if (!adapter) {
      return null
    }
    return adapter.requestDevice()
  }

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.gpu
  }
}

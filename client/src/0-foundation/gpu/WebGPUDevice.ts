export class WebGPUDevice {
  static async create(): Promise<GPUDevice | null> {
    if (typeof navigator === 'undefined') {
      return null
    }
    const nav = navigator as Navigator & { gpu?: GPU }
    if (!nav.gpu) {
      return null
    }
    const adapter = await nav.gpu.requestAdapter()
    if (!adapter) {
      return null
    }
    const device = await adapter.requestDevice()
    return device
  }

  static isSupported(): boolean {
    if (typeof navigator === 'undefined') {
      return false
    }
    const nav = navigator as Navigator & { gpu?: GPU }
    return !!nav.gpu
  }
}

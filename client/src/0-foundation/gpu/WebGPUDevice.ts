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

  /**
   * Wrap a device's `lost` promise so callers can react to context loss.
   * Resolves with a `GPUDeviceLostInfo` when the device is lost; never rejects.
   * Callers should treat any resolution as "the GPU context is gone" and fall
   * back to WebGL or re-create the device.
   */
  static deviceLost(device: GPUDevice): Promise<GPUDeviceLostInfo> {
    return device.lost.catch((info) => info as GPUDeviceLostInfo)
  }

  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.gpu
  }
}

// @vitest-environment happy-dom
//
// The AudioContext stub the minigame suites need since the games were wired
// to the audio engine. happy-dom has no Web Audio, and `new AudioEngine()`
// throws `ReferenceError: AudioContext is not defined` on construction — the
// games must still construct, tick and dispose under test. The stub covers
// the full surface AudioEngine touches (gains, panners, filters, buffers,
// analysers, reverbs); a missing method fails loudly, not silently.

/** Install the stub on globalThis.AudioContext. Idempotent per call. */
export function installAudioContextStub(): void {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = class {
    destination = { connect: () => {} };
    createPanner() { return { connect: () => {}, disconnect: () => {}, setPosition: () => {}, positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 } }; }
    createGain() { return { gain: { value: 1.0, cancelScheduledValues: () => {}, setValueAtTime: () => {}, linearRampToValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: () => {}, disconnect: () => {} }; }
    createBiquadFilter() { return { frequency: { value: 0 }, type: 'lowpass', connect: () => {}, disconnect: () => {} }; }
    createOscillator() { return { frequency: { value: 0 }, type: 'sine', connect: () => {}, disconnect: () => {}, start: () => {}, stop: () => {} }; }
    createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, connect: () => {}, disconnect: () => {}, start: () => {}, stop: () => {} }; }
    createBuffer() { return { getChannelData: () => new Float32Array(0), copyToChannel: () => {}, duration: 1, sampleRate: 44100, numberOfChannels: 2, length: 0 }; }
    createChannelMerger() { return { connect: () => {}, disconnect: () => {} }; }
    createAnalyser() { return { fftSize: 2048, connect: () => {}, disconnect: () => {}, getByteFrequencyData: () => {}, getByteTimeDomainData: () => {} }; }
    createWaveShaper() { return { connect: () => {}, disconnect: () => {} }; }
    createConvolver() { return { buffer: null, connect: () => {}, disconnect: () => {} }; }
    createStereoPanner() { return { pan: { value: 0 }, connect: () => {}, disconnect: () => {} }; }
    createDelay() { return { delayTime: { value: 0 }, connect: () => {}, disconnect: () => {} }; }
    createDynamicsCompressor() { return { connect: () => {}, disconnect: () => {} }; }
    createIIRFilter() { return { connect: () => {}, disconnect: () => {} }; }
    createPeriodicWave() { return {}; }
    suspend() { return Promise.resolve(); }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  };
}
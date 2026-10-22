import type { MusicSynthVoice } from './AudioEngine';

type LeadStep = number | null;

interface ChiptuneBar {
  rootMidi: number;
  lead: readonly LeadStep[];
}

const STEPS_PER_BAR = 16;
const BARS: readonly ChiptuneBar[] = [
  { rootMidi: 50, lead: [12, null, 15, null, 19, 17, 15, null, 12, null, 15, null, 22, 19, 15, null] },
  { rootMidi: 46, lead: [12, null, 15, null, 17, null, 19, null, 17, null, 15, null, 12, null, 10, null] },
  { rootMidi: 48, lead: [12, null, 15, null, 19, null, 17, 15, 12, null, 15, null, 17, 19, 22, null] },
  { rootMidi: 45, lead: [12, null, 16, null, 19, 16, 12, null, 7, null, 12, null, 16, 19, 16, null] },
];

const BPM = 112;
const LOOKAHEAD_SECONDS = 0.15;
const MAX_STEPS_PER_UPDATE = 8;

function midiFrequency(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function setEnvelope(
  param: AudioParam,
  at: number,
  peak: number,
  duration: number,
): void {
  const end = at + Math.max(0.018, duration);
  param.cancelScheduledValues(at);
  param.setValueAtTime(0.0001, at);
  param.linearRampToValueAtTime(peak, at + 0.004);
  param.exponentialRampToValueAtTime(0.0001, end);
}

function createNoiseBuffer(context: AudioContext): AudioBuffer {
  const buffer = context.createBuffer(1, 4096, context.sampleRate);
  const channel = buffer.getChannelData(0);
  let seed = 0x41555245;
  for (let index = 0; index < channel.length; index += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    channel[index] = (seed / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

/**
 * Original four-bar, minor-key chiptune bed. Three fixed channels (square lead,
 * triangle bass, and filtered-by-envelope noise percussion) are scheduled ahead
 * on the shared AudioContext; no timer or per-note oscillator is created.
 */
export class ChiptuneSequencer {
  private readonly context: AudioContext;
  private readonly voice: MusicSynthVoice;
  private readonly lead: OscillatorNode;
  private readonly leadGain: GainNode;
  private readonly bass: OscillatorNode;
  private readonly bassGain: GainNode;
  private readonly noiseGain: GainNode;
  private readonly sources: AudioScheduledSourceNode[] = [];
  private nextStepTime: number;
  private stepIndex = 0;
  private stopped = false;

  constructor(voice: MusicSynthVoice) {
    this.voice = voice;
    this.context = voice.context;
    this.nextStepTime = this.context.currentTime + 0.05;

    this.lead = this.context.createOscillator();
    this.lead.type = 'square';
    this.lead.frequency.value = midiFrequency(BARS[0].rootMidi + 12);
    this.leadGain = this.context.createGain();
    this.leadGain.gain.value = 0.0001;
    this.lead.connect(this.leadGain);
    this.leadGain.connect(voice.output);
    this.lead.start(0);
    this.registerSource(this.lead);

    this.bass = this.context.createOscillator();
    this.bass.type = 'triangle';
    this.bass.frequency.value = midiFrequency(BARS[0].rootMidi - 12);
    this.bassGain = this.context.createGain();
    this.bassGain.gain.value = 0.0001;
    this.bass.connect(this.bassGain);
    this.bassGain.connect(voice.output);
    this.bass.start(0);
    this.registerSource(this.bass);

    const noiseSource = this.context.createBufferSource();
    noiseSource.buffer = createNoiseBuffer(this.context);
    noiseSource.loop = true;
    this.noiseGain = this.context.createGain();
    this.noiseGain.gain.value = 0.0001;
    noiseSource.connect(this.noiseGain);
    this.noiseGain.connect(voice.output);
    noiseSource.start(0);
    this.registerSource(noiseSource);
  }

  update(): void {
    if (this.stopped) return;
    const stepSeconds = 60 / BPM / 4;
    const now = this.context.currentTime;
    if (this.nextStepTime < now) {
      const missed = Math.floor((now - this.nextStepTime) / stepSeconds) + 1;
      this.stepIndex = (this.stepIndex + missed) % (BARS.length * STEPS_PER_BAR);
      this.nextStepTime += missed * stepSeconds;
    }

    const horizon = now + LOOKAHEAD_SECONDS;
    let scheduled = 0;
    while (this.nextStepTime < horizon && scheduled < MAX_STEPS_PER_UPDATE) {
      this.scheduleStep(this.stepIndex, this.nextStepTime, stepSeconds);
      this.stepIndex = (this.stepIndex + 1) % (BARS.length * STEPS_PER_BAR);
      this.nextStepTime += stepSeconds;
      scheduled += 1;
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const source of this.sources) {
      try { source.stop(); } catch (_) {}
      source.disconnect();
    }
    this.leadGain.disconnect();
    this.bassGain.disconnect();
    this.noiseGain.disconnect();
    this.voice.handle.stop();
  }

  private registerSource(source: AudioScheduledSourceNode): void {
    this.sources.push(source);
    this.voice.registerSource(source);
  }

  private scheduleStep(index: number, at: number, stepSeconds: number): void {
    const bar = BARS[Math.floor(index / STEPS_PER_BAR)];
    const step = index % STEPS_PER_BAR;
    const leadOffset = bar.lead[step];

    if (leadOffset !== null) {
      this.lead.frequency.setValueAtTime(midiFrequency(bar.rootMidi + leadOffset), at);
      setEnvelope(this.leadGain.gain, at, 0.12, stepSeconds * 0.78);
    }

    if (step % 4 === 0) {
      const bassOffset = step === 8 ? -5 : -12;
      this.bass.frequency.setValueAtTime(midiFrequency(bar.rootMidi + bassOffset), at);
      setEnvelope(this.bassGain.gain, at, 0.16, stepSeconds * 3.5);
    }

    if (step === 0 || step === 8) {
      setEnvelope(this.noiseGain.gain, at, 0.055, 0.045);
    } else if (step === 4 || step === 12) {
      setEnvelope(this.noiseGain.gain, at, 0.075, 0.075);
    } else if (step % 4 === 2) {
      setEnvelope(this.noiseGain.gain, at, 0.025, 0.025);
    }
  }
}

#!/usr/bin/env node
// generate-cheetahmen-audio.mjs — synthesizes WAV assets for the cheetahmen minigame.
// Pure PCM synthesis, no external dependencies. Every file is a self-contained
// 16-bit stereo WAV at 44100 Hz.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('client/src/assets/audio');
const SAMPLE_RATE = 44100;

fs.mkdirSync(ROOT, { recursive: true });

// ─── WAV writer ────────────────────────────────────────────────────────────

function writeWav(fileName, framesMs, render) {
  const durationSec = framesMs / 1000;
  const totalSamples = Math.round(SAMPLE_RATE * durationSec);
  const channels = 2;
  const bitsPerSample = 16;
  const blockAlign = (channels * bitsPerSample) / 8;
  const byteRate = SAMPLE_RATE * blockAlign;
  const dataSize = totalSamples * blockAlign;
  const fileSize = 36 + dataSize;

  const buf = Buffer.alloc(44 + dataSize);

  // RIFF header
  buf.write('RIFF', 0);
  buf.writeUInt32LE(fileSize, 4);
  buf.write('WAVE', 8);

  // fmt chunk
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);

  // data chunk
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const l = render(t, i, totalSamples, 'L');
    const r = render(t, i, totalSamples, 'R');
    const sl = Math.max(-1, Math.min(1, l)) * 0x7fff;
    const sr = Math.max(-1, Math.min(1, r)) * 0x7fff;
    buf.writeInt16LE(sl, offset); offset += 2;
    buf.writeInt16LE(sr, offset); offset += 2;
  }

  fs.writeFileSync(path.join(ROOT, fileName), buf);
  console.log(`  wrote ${fileName} (${(dataSize / 1024).toFixed(1)} KB)`);
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

function env(t, start, attack, decay, sustain, release, total) {
  const end = start + attack + decay + sustain + release;
  if (t < start) return 0;
  const x = t - start;
  if (x < attack) return x / attack;
  if (x < attack + decay) return 1 - (x - attack) / decay * (1 - sustain);
  if (x < attack + decay + sustain) return sustain;
  if (x < end) return sustain * (1 - (x - (attack + decay + sustain)) / release);
  return 0;
}

function adsrGate(t, noteOn, noteOff, attack, decay, sustain, release) {
  const x = t - noteOn;
  if (x < 0) return 0;
  const dur = noteOff - noteOn;
  const end = noteOn + attack + decay + sustain + release;
  if (t >= end) return 0;
  if (x < attack) return x / attack;
  if (x < attack + decay) return 1 - (x - attack) / decay * (1 - sustain);
  if (x < dur) return sustain;
  if (x < dur + release) return sustain * (1 - (x - dur) / release);
  return 0;
}

// ─── Music stems (chiptune / action-platformer style) ──────────────────────

// Kick: low sine thump with fast decay
writeWav('cheetah_kick.wav', 350, (t) => {
  const e = env(t, 0, 0.01, 0.12, 0, 0.1, 0.35);
  const f = 60 * Math.pow(0.5, t * 4); // pitch drop
  return Math.sin(2 * Math.PI * f * t) * e * 0.8;
});

// Snare: noise burst + low sine snap
writeWav('cheetah_snare.wav', 250, (t) => {
  const e = env(t, 0, 0.005, 0.08, 0, 0.06, 0.25);
  const noise = (Math.sin(t * 12345) * 0.5 + Math.sin(t * 67890) * 0.5);
  const snap = Math.sin(2 * Math.PI * 120 * t) * Math.exp(-t * 20);
  return (noise * 0.6 + snap * 0.4) * e * 0.7;
});

// Closed hi-hat: noise, fast decay
writeWav('cheetah_hihat.wav', 100, (t) => {
  const e = env(t, 0, 0.001, 0.04, 0, 0.02, 0.1);
  const noise = Math.sin(t * 98765) * Math.sin(t * 54321);
  return noise * e * 0.4;
});

// Bass: sine wave, pluck
writeWav('cheetah_bass.wav', 300, (t) => {
  const e = env(t, 0, 0.01, 0.1, 0.6, 0.15, 0.3);
  return Math.sin(2 * Math.PI * 55 * t) * e * 0.5;
});

// Synth stab notes
const SYNTH_NOTES = { C3: 130.81, E3: 164.81, G3: 196.00, B3: 246.94 };
for (const [name, freq] of Object.entries(SYNTH_NOTES)) {
  writeWav(`cheetah_synth_${name}.wav`, 250, (t) => {
    const e = env(t, 0, 0.005, 0.05, 0.4, 0.1, 0.25);
    return (Math.sin(2 * Math.PI * freq * t) * 0.6 + Math.sin(2 * Math.PI * freq * 2 * t) * 0.4) * e * 0.35;
  });
}

// ─── SFX ───────────────────────────────────────────────────────────────────

// Melee attack: quick square wave swoosh
writeWav('cheetah_attack_melee.wav', 180, (t) => {
  const e = env(t, 0, 0.002, 0.06, 0, 0.04, 0.18);
  const f = 300 + t * 1200; // rising pitch
  return (Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1) * e * 0.5;
});

// Ranged attack / projectile shoot: bright square ping
writeWav('cheetah_attack_ranged.wav', 140, (t) => {
  const e = env(t, 0, 0.001, 0.04, 0, 0.03, 0.14);
  const f = 800 * Math.exp(-t * 8);
  return (Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1) * e * 0.5;
});

// Hit enemy: meaty thud (noise + low sine)
writeWav('cheetah_hit_enemy.wav', 200, (t) => {
  const e = env(t, 0, 0.002, 0.08, 0.3, 0.06, 0.2);
  const noise = Math.sin(t * 34567) * Math.sin(t * 89012);
  const thud = Math.sin(2 * Math.PI * 90 * t) * Math.exp(-t * 15);
  return (noise * 0.5 + thud * 0.5) * e * 0.7;
});

// Enemy defeated: descending arpeggio
writeWav('cheetah_enemy_defeated.wav', 500, (t) => {
  let s = 0;
  const notes = [midiToFreq(64), midiToFreq(60), midiToFreq(55), midiToFreq(52)];
  const noteDur = 0.1;
  for (let i = 0; i < notes.length; i++) {
    const nt = t - i * noteDur;
    if (nt >= 0 && nt < noteDur + 0.1) {
      s += Math.sin(2 * Math.PI * notes[i] * nt) * env(nt, 0, 0.01, 0.05, 0.3, 0.1, 0.25);
    }
  }
  return s * 0.5;
});

// Boss defeated: triumphant fanfare
writeWav('cheetah_boss_defeated.wav', 1200, (t) => {
  let s = 0;
  const notes = [midiToFreq(60), midiToFreq(64), midiToFreq(67), midiToFreq(72)];
  const noteDur = 0.18;
  for (let i = 0; i < notes.length; i++) {
    const nt = t - i * noteDur;
    if (nt >= 0 && nt < noteDur + 0.2) {
      const e = env(nt, 0, 0.01, 0.05, 0.6, 0.2, 0.4);
      s += Math.sin(2 * Math.PI * notes[i] * nt) * e * 0.5;
    }
  }
  return s * 0.5;
});

// Player hurt: dissonant low buzz
writeWav('cheetah_player_hurt.wav', 400, (t) => {
  const e = env(t, 0, 0.01, 0.15, 0.4, 0.1, 0.4);
  return (Math.sin(2 * Math.PI * 110 * t) + Math.sin(2 * Math.PI * 111 * t)) * 0.5 * e * 0.6;
});

// Jump: rising sine blip
writeWav('cheetah_jump.wav', 220, (t) => {
  const e = env(t, 0, 0.002, 0.08, 0, 0.05, 0.22);
  const f = 200 + t * 900;
  return Math.sin(2 * Math.PI * f * t) * e * 0.5;
});

// Stage clear: ascending arpeggio
writeWav('cheetah_stage_clear.wav', 1000, (t) => {
  let s = 0;
  const notes = [midiToFreq(60), midiToFreq(64), midiToFreq(67), midiToFreq(72), midiToFreq(76)];
  const noteDur = 0.15;
  for (let i = 0; i < notes.length; i++) {
    const nt = t - i * noteDur;
    if (nt >= 0 && nt < noteDur + 0.15) {
      const e = env(nt, 0, 0.01, 0.05, 0.7, 0.15, 0.3);
      s += Math.sin(2 * Math.PI * notes[i] * nt) * e * 0.4;
    }
  }
  return s * 0.5;
});

// Boss slam: low boom
writeWav('cheetah_boss_slam.wav', 500, (t) => {
  const e = env(t, 0, 0.01, 0.2, 0.3, 0.2, 0.5);
  const noise = Math.sin(t * 23456) * Math.sin(t * 78901);
  const boom = Math.sin(2 * Math.PI * 40 * t) * Math.exp(-t * 10);
  return (noise * 0.4 + boom * 0.6) * e * 0.7;
});

// Boss shoot: zap
writeWav('cheetah_boss_shoot.wav', 180, (t) => {
  const e = env(t, 0, 0.001, 0.05, 0, 0.03, 0.18);
  const f = 1200 * Math.exp(-t * 15);
  return (Math.sin(2 * Math.PI * f * t) > 0 ? 1 : -1) * e * 0.5;
});

// Boss shockwave: sweeping noise
writeWav('cheetah_boss_shockwave.wav', 600, (t) => {
  const e = env(t, 0, 0.01, 0.15, 0.3, 0.2, 0.6);
  const noise = Math.sin(t * 45678) * Math.sin(t * 12345);
  const sweep = Math.sin(2 * Math.PI * (60 + t * 200) * t);
  return (noise * 0.5 + sweep * 0.5) * e * 0.6;
});

// UI confirm: positive beep
writeWav('cheetah_ui_confirm.wav', 120, (t) => {
  const e = env(t, 0, 0.002, 0.03, 0, 0.02, 0.12);
  return Math.sin(2 * Math.PI * 880 * t) * e * 0.4;
});

// UI cancel: negative beep
writeWav('cheetah_ui_cancel.wav', 120, (t) => {
  const e = env(t, 0, 0.002, 0.03, 0, 0.02, 0.12);
  return Math.sin(2 * Math.PI * 220 * t) * e * 0.4;
});

// Pickup: bright ping
writeWav('cheetah_pickup.wav', 180, (t) => {
  const e = env(t, 0, 0.002, 0.05, 0, 0.03, 0.18);
  return Math.sin(2 * Math.PI * 1320 * t) * e * 0.4;
});

console.log('\nAll cheetahmen audio assets generated.');
console.log(`Output dir: ${ROOT}`);

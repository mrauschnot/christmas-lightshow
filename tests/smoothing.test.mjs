import test from 'node:test';
import assert from 'node:assert/strict';
import { generateFromFeatures, interleaveFastAccents, cuesToProgram, holdSustainedNotes, smoothTempoOctaves } from '../worker.mjs';
import { analyzeAudio } from '../public/audio-analysis.js';

function synthMelody({ noteMs = 1500, tremolo = 0, hats = false } = {}) {
  const rate = 22050, length = rate * 16, mono = new Float32Array(length);
  const pitches = [440, 494, 523, 587, 659, 587, 523, 494, 440, 392, 440];
  let phase = 0, seed = 1;
  for (let i = 0; i < length; i += 1) {
    const t = i / rate - .5;
    if (t < 0) continue;
    const note = Math.floor(t * 1000 / noteMs);
    let sample = 0;
    if (note < pitches.length) {
      const into = t - note * noteMs / 1000;
      phase += 2 * Math.PI * pitches[note] * (1 + .015 * Math.sin(2 * Math.PI * 5.5 * t)) / rate;
      const envelope = Math.min(1, into / .03, (noteMs / 1000 - into) / .02) * (1 - tremolo * (.5 + .5 * Math.sin(2 * Math.PI * 5.5 * t)));
      for (let h = 1; h <= 8; h += 1) sample += Math.sin(h * phase) / h;
      sample *= .35 * Math.max(0, envelope);
    }
    if (hats && t > 4 && t < 12 && t % .125 < .03) {
      seed = (1103515245 * seed + 12345) >>> 0;
      sample += .25 * (seed / 2 ** 31 - 1) * Math.exp(-(t % .125) * 150);
    }
    mono[i] = sample;
  }
  return { duration: 16, length, sampleRate: rate, numberOfChannels: 1, getChannelData: () => mono };
}
const lowerPulses = (built) => built.program.channels.slice(0, 4).flat();

test('legato notes with vibrato hold instead of flashing on every wobble', () => {
  const built = generateFromFeatures(analyzeAudio(synthMelody()), 250);
  assert.equal(built.generation.interleavedAccentCount, 0);
  assert.ok(built.generation.cueCount <= 20, JSON.stringify(built.generation));
  assert.ok(lowerPulses(built).every((pulse) => pulse.durationMs > 300));
});

test('two-second tremolo notes are not split into a rotating chase', () => {
  const built = generateFromFeatures(analyzeAudio(synthMelody({ noteMs: 2000, tremolo: .3 })), 250);
  assert.equal(built.generation.interleavedAccentCount, 0);
  assert.ok(built.generation.cueCount <= 14, JSON.stringify(built.generation));
});

test('sixteenth-note hats over a sustained melody still produce fast accents', () => {
  const built = generateFromFeatures(analyzeAudio(synthMelody({ hats: true })), 250);
  assert.ok(built.generation.interleavedAccentCount > 40, JSON.stringify(built.generation));
});

test('fast accents stay lit while the note rings and release when it decays', () => {
  const hopMs = 256 / 22050 * 1000, durationMs = 4000, n = Math.floor(durationMs / hopMs) + 1;
  const times = Array.from({ length: 8 }, (_, i) => 200 + i * 200);
  const ringing = { hopMs, energy: Array(n).fill(.8) };
  const ring = cuesToProgram(interleaveFastAccents([], [times], durationMs, 250, { features: ringing }).cues, durationMs);
  assert.deepEqual(ring.channels[0], [{ startMs: 200, durationMs: 500 }, { startMs: 1000, durationMs: 500 }]);
  const decaying = { hopMs, energy: Array(n).fill(.05) };
  for (const time of times) for (let i = 0; i <= 4; i += 1) decaying.energy[Math.round(time / hopMs) + i] = .8;
  const decay = cuesToProgram(interleaveFastAccents([], [times], durationMs, 250, { features: decaying }).cues, durationMs);
  assert.deepEqual(decay.channels[0], [{ startMs: 200, durationMs: 250 }, { startMs: 1000, durationMs: 250 }]);
});

test('weak beats inside a sustained note keep the previous lights', () => {
  const cue = (time, beat, label = 'cross') => ({ time, beat, label, outlets: [beat % 2 === 0, beat % 2 === 1, false, false] });
  const cues = [cue(0, 0), cue(500, 1), cue(1000, 2), cue(1500, 3), cue(8000, 16)];
  const beats = [
    { time: 0, strength: 1, energy: .8 },
    { time: 500, strength: .1, energy: .75 },
    { time: 1000, strength: .1, energy: .3 },
    { time: 1500, strength: .9, energy: .8 },
    { time: 8000, strength: .1, energy: .8 },
  ];
  assert.deepEqual(holdSustainedNotes(cues, beats).map((c) => c.time), [0, 1000, 1500, 8000]);
});

test('isolated half or double tempo regions follow their neighbours', () => {
  const map = (bpms) => bpms.map((bpm, i) => ({ fromMs: i * 2000, toMs: i * 2000 + 2000, bpm, confidence: bpm ? .8 : 0 }));
  assert.deepEqual(smoothTempoOctaves(map([120, 240, 120])).map((e) => e.bpm), [120, 120, 120]);
  assert.deepEqual(smoothTempoOctaves(map([120, 60, 121])).map((e) => e.bpm), [120, 120.5, 121]);
  assert.deepEqual(smoothTempoOctaves(map([120, 240, 240])).map((e) => e.bpm), [120, 240, 240]);
  assert.deepEqual(smoothTempoOctaves(map([120, 150, 120])).map((e) => e.bpm), [120, 150, 120]);
  assert.deepEqual(smoothTempoOctaves(map([null, 240, 120])).map((e) => e.bpm), [null, 240, 120]);
});

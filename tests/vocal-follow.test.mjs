import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { generateFromFeatures, normalizeProgram } from '../worker.mjs';
import { analyzeAudio } from '../public/audio-analysis.js';

function voicedOverKick() {
  const rate = 22050, length = rate * 12, mono = new Float32Array(length);
  let phase = 0;
  const voiceAt = [1.2, 2.1, 3.0, 4.2, 5.1, 6.0, 7.2, 8.1, 9.0];
  for (let i = 0; i < length; i += 1) {
    const t = i / rate;
    const kick = t % .5;
    let sample = kick < .08 ? Math.sin(2 * Math.PI * 70 * t) * Math.exp(-kick * 40) : 0;
    const syllable = voiceAt.find((start) => t >= start && t < start + .35);
    if (syllable !== undefined) {
      const into = t - syllable;
      phase += 2 * Math.PI * 740 / rate;
      const envelope = Math.min(1, into / .02, (.35 - into) / .04);
      sample += .55 * envelope * (Math.sin(phase) + .6 * Math.sin(2 * phase) + .3 * Math.sin(3 * phase));
    }
    mono[i] = sample;
  }
  return { duration: 12, length, sampleRate: rate, numberOfChannels: 1, getChannelData: () => mono };
}

const features = analyzeAudio(voicedOverKick());

test('follow stays on the drums until it is asked to track the voice', () => {
  const drums = generateFromFeatures(features, 250, true, { follow: 0 });
  const voice = generateFromFeatures(features, 250, true, { follow: 1 });
  assert.equal(drums.generation.vocalCueCount, 0);
  assert.equal(drums.generation.follow, 0);
  assert.ok(voice.generation.vocalCueCount >= 4, JSON.stringify(voice.generation));
  const vocalTimes = voiceAtTimes();
  const starts = voice.program.channels.slice(0, 4).flatMap((channel) => channel.map((pulse) => pulse.startMs));
  const nearVoice = starts.filter((start) => vocalTimes.some((time) => Math.abs(start - time) <= 180)).length;
  const drumOnly = starts.filter((start) => !vocalTimes.some((time) => Math.abs(start - time) <= 300) && start % 500 < 80).length;
  assert.ok(nearVoice >= 6, `voice starts ${nearVoice}`);
  assert.ok(nearVoice > drumOnly, `voice ${nearVoice} drum-only ${drumOnly}`);
});

function voiceAtTimes() {
  return [1.2, 2.1, 3.0, 4.2, 5.1, 6.0, 7.2, 8.1, 9.0].map((time) => time * 1000);
}

test('smoothness is stored with the song and a higher setting makes fewer changes', () => {
  const twitchy = generateFromFeatures(features, 250, true, { smoothness: 0, follow: 0 });
  const smooth = generateFromFeatures(features, 250, true, { smoothness: 1, follow: 0 });
  assert.ok(smooth.generation.cueCount <= twitchy.generation.cueCount);
  const normalized = normalizeProgram(smooth.program, smooth.durationMs);
  assert.equal(normalized.analysis.smoothness, 1);
  assert.equal(normalized.analysis.follow, 0);
});

test('generation rejects dials outside 0 to 1', async () => {
  const body = JSON.stringify(features);
  const env = { INTRASTACK_DEV_ACTOR: 'test@example.com' };
  const post = (query) => worker.fetch(new Request(`https://app.test/api/generate?${query}`, { method: 'POST', body }), env);
  assert.equal((await post('follow=2')).status, 400);
  assert.equal((await post('smoothness=-0.1')).status, 400);
  const ok = await post('smoothness=0.25&follow=0.8');
  assert.equal(ok.status, 200);
  const built = await ok.json();
  assert.equal(built.generation.smoothness, 0.25);
  assert.equal(built.generation.follow, 0.8);
  assert.equal(built.program.analysis.follow, 0.8);
});

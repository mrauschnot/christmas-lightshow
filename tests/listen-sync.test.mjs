import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function player({ currentTime = 49, ranges = [[0, 100]] } = {}) {
  let time = currentTime;
  const seeks = [];
  const audio = {
    duration: 100, paused: false, seeking: false, readyState: 4, playbackRate: 1,
    get currentTime() { return time; },
    set currentTime(value) { seeks.push(value); time = value; },
    buffered: { length: ranges.length, start: i => ranges[i][0], end: i => ranges[i][1] },
    pause() { this.paused = true; }, removeAttribute() {}, load() {},
    addEventListener() {}, removeEventListener() {}, async play() { this.paused = false; },
  };
  const state = { listenLastSeekMs: 100000, listenBuffering: false, listening: true };
  const context = vm.createContext({ listenAudio: audio, state, Date: { now: () => 100000 },
    clamp: (n, min, max) => Math.max(min, Math.min(max, n)), clearInterval() {}, setInterval() { return 1; }, renderQueue() {},
    setJukeboxStatus() {}, applyLightsHealth() {},
    fetch: async () => ({ok:true, json:async () => ({online:true, playlistShowId:'s1', trackDurationMs:100000, endsAtMs:150000})}),
  });
  vm.runInContext(source.slice(source.indexOf('const LISTEN_LEAD_MS'), source.indexOf('const audio =')) +
    source.slice(source.indexOf('function resolveEndsAtMs('), source.indexOf('async function skipQueueEntry(')) +
    '\nthis.sync = () => seekListenAudio(100000, 150000, {force:false});' +
    '\nthis.initial = () => seekListenAudio(100000, 150000); this.stop = stopListening; this.start = startListening;', context);
  return { audio, state, seeks, sync: context.sync, initial: context.initial, stop: context.stop, start: context.start };
}

test('joining live playback does not re-seek after play resolves', async () => {
  const p = player();
  p.state.listening = false;
  await p.start({showId:'s1', title:'Live song', durationMs:100000});
  assert.equal(p.state.listening, true);
  assert.equal(p.state.listenSyncTimer, 1);
  assert.deepEqual(p.seeks, [50]);
});

test('initial join seeks once to house time without an artificial one-second lead', () => {
  const p = player();
  p.initial();
  assert.deepEqual(p.seeks, [50]);
});

test('repeated small drift corrections preserve playback and use bounded speed changes', () => {
  const p = player();
  for (let i = 0; i < 30; i++) p.sync();
  assert.deepEqual(p.seeks, []);
  assert.equal(p.audio.playbackRate, 1.03);
  p.audio.currentTime = 51;
  p.sync();
  assert.equal(p.audio.playbackRate, 0.97);
  p.audio.currentTime = 50.1;
  p.sync();
  assert.equal(p.audio.playbackRate, 1);
});

for (const condition of [{seeking:true}, {readyState:2}, {paused:true}]) {
  test(`no correction while ${JSON.stringify(condition)}`, () => {
    const p = player({currentTime:40});
    p.state.listenLastSeekMs = 0;
    Object.assign(p.audio, condition, {playbackRate:1.03});
    p.sync();
    assert.deepEqual(p.seeks, []);
    assert.equal(p.audio.playbackRate, 1);
  });
}

test('waiting for the network does not trigger catch-up seeks', () => {
  const p = player({currentTime:40});
  p.state.listenBuffering = true;
  p.state.listenLastSeekMs = 0;
  p.sync();
  assert.deepEqual(p.seeks, []);
  assert.equal(p.audio.playbackRate, 1);
});

test('large drift seeks only to buffered audio and respects the cooldown', () => {
  const p = player({currentTime:40});
  p.sync();
  assert.deepEqual(p.seeks, [], 'initial buffering has a grace period');
  p.state.listenLastSeekMs = 80000;
  p.sync();
  assert.deepEqual(p.seeks, [50]);
  p.audio.currentTime = 40;
  p.sync();
  assert.deepEqual(p.seeks, [50, 40], 'another correction cannot immediately seek again');
});

test('unbuffered targets and short buffers cannot cause repeated seeks', () => {
  const p = player({currentTime:40, ranges:[[0, 40.5]]});
  p.state.listenLastSeekMs = 0;
  for (let i = 0; i < 30; i++) p.sync();
  assert.deepEqual(p.seeks, []);
  assert.equal(p.audio.playbackRate, 1, 'low buffer is not drained by catch-up speed');
});

test('muting resets drift correction and buffering state', () => {
  const p = player();
  p.audio.playbackRate = 1.03;
  p.state.listenBuffering = true;
  p.stop();
  assert.equal(p.audio.playbackRate, 1);
  assert.equal(p.state.listenBuffering, false);
  assert.equal(p.state.listening, false);
});

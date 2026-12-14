import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { applyDwell } from '../public/dwell.js';

test('dwell extends a short pulse without moving its ON edge', () => {
  const pulses = [{ startMs: 1000, durationMs: 10 }];
  assert.deepEqual(applyDwell(pulses, 300, 5000), [{ startMs: 1000, durationMs: 300 }]);
  assert.equal(pulses[0].durationMs, 10);
});

test('dwell fills a short gap and leaves a long gap alone', () => {
  const pulses = [
    { startMs: 1000, durationMs: 300 },
    { startMs: 1400, durationMs: 300 },
    { startMs: 2200, durationMs: 300 },
  ];
  assert.deepEqual(applyDwell(pulses, 200, 5000), [
    { startMs: 1000, durationMs: 700 },
    { startMs: 2200, durationMs: 300 },
  ]);
});

test('a gap exactly as long as the dwell still turns off', () => {
  assert.deepEqual(applyDwell([
    { startMs: 1000, durationMs: 300 },
    { startMs: 1600, durationMs: 300 },
  ], 300, 5000), [
    { startMs: 1000, durationMs: 300 },
    { startMs: 1600, durationMs: 300 },
  ]);
});

test('dwell clamps at the end of the song', () => {
  assert.deepEqual(applyDwell([{ startMs: 2400, durationMs: 10 }], 300, 2500),
    [{ startMs: 2400, durationMs: 100 }]);
});

test('a dwell of 0 leaves the pulses unchanged', () => {
  const pulses = [{ startMs: 1000, durationMs: 10 }];
  assert.deepEqual(applyDwell(pulses, 0, 5000), pulses);
});

test('the design preview follows the stored pulses', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const state = { program: { channels: [[{ startMs: 1000, durationMs: 300 }]] } };
  const context = vm.createContext({ state, position: 0 });
  vm.runInContext(source.slice(source.indexOf('function channelOn('), source.indexOf('function prepareCanvas(')), context);
  vm.runInContext(source.slice(source.indexOf('function cueMs('), source.indexOf('function audioFraction(')) +
    '\nfunction playbackMs() { return position; }', context);
  const onAt = (position) => {
    context.position = position;
    return vm.runInContext('channelOn(0, cueMs(0))', context);
  };
  assert.equal(onAt(999), false);
  assert.equal(onAt(1000), true);
  assert.equal(onAt(1299), true);
  assert.equal(onAt(1300), false);
});

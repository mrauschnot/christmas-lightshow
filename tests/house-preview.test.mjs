import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function fixture({ fail = false } = {}) {
  const draws = [];
  const ctx = { drawImage(image) { draws.push([image.src, this.globalCompositeOperation]); } };
  class Element {
    hidden = false;
    attributes = {};
    listeners = {};
    addEventListener(type, handler) { this.listeners[type] = handler; }
    setAttribute(key, value) { this.attributes[key] = value; }
    getContext() { return ctx; }
    click() { this.listeners.click(); }
  }
  const elements = new Map();
  const buttons = Array.from({ length: 8 }, () => new Element());
  const root = {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, new Element());
      return elements.get(selector);
    },
    querySelectorAll() { return buttons; },
  };
  const requests = [];
  const context = vm.createContext({
    fetch: async url => {
      requests.push(url);
      return { ok: !fail, json: async () => ({ width: 100, height: 75, background: 'background.webp', channels: buttons.map((_, i) => `channel-${i + 1}.webp`) }) };
    },
    Image: class { set src(value) { this.url = value; queueMicrotask(() => this.onload()); } get src() { return this.url; } },
  });
  const source = fs.readFileSync(new URL('../public/house-preview.js', import.meta.url), 'utf8').replace('export class', 'class');
  vm.runInContext(`${source}\nthis.HousePreview = HousePreview;`, context);
  const preview = new context.HousePreview(root);
  return { preview, root, buttons, draws, requests, recover() { fail = false; } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('photo layers load once and composite exactly the active channels, in additive mode', async () => {
  const { preview, draws, requests } = fixture();
  await settle();
  assert.equal(preview.ready, true);
  assert.equal(preview.canvas.width, 100);
  draws.length = 0;
  preview.update([true, false, true, false, false, false, false, true], true);
  assert.deepEqual(draws, [
    ['/house-preview/background.webp', 'source-over'],
    ['/house-preview/channel-1.webp', 'lighter'],
    ['/house-preview/channel-3.webp', 'lighter'],
    ['/house-preview/channel-8.webp', 'lighter'],
  ]);
  preview.update([true, false, true, false, false, false, false, true], true);
  assert.equal(draws.length, 4, 'unchanged animation frames do not redraw photos');
  assert.deepEqual(requests, ['/house-preview/manifest.json']);
});

test('inspection is local and playback restores the program without changing it', async () => {
  const { preview, root, buttons, requests } = fixture();
  await settle();
  const programStates = [true, false, false, false, false, false, false, false];
  preview.update(programStates, false);
  root.querySelector('[data-house-all]').click();
  assert.ok(buttons.every(b => b.attributes['aria-pressed'] === 'true'));
  root.querySelector('[data-house-off]').click();
  buttons[4].click();
  assert.equal(preview.canvas.attributes['aria-label'], 'House preview. Channels 5 on.');
  assert.deepEqual(programStates, [true, false, false, false, false, false, false, false]);
  preview.update(programStates, true);
  assert.equal(preview.inspection, null);
  assert.equal(preview.canvas.attributes['aria-label'], 'House preview. Channels 1 on.');
  assert.ok(buttons.every(b => b.disabled));
  assert.deepEqual(requests, ['/house-preview/manifest.json'], 'inspection never sends a hardware request');
});

test('missing photos show a recoverable error and retry loads the preview', async () => {
  const { preview, root, recover } = fixture({ fail: true });
  await settle();
  assert.equal(preview.ready, false);
  assert.equal(root.querySelector('[data-house-retry]').hidden, false);
  assert.match(root.querySelector('[data-house-status]').textContent, /could not load/);
  recover();
  await preview.load();
  assert.equal(preview.ready, true);
  assert.equal(root.querySelector('[data-house-retry]').hidden, true);
});

test('photo preview receives the same timed channel states as bulbs during playback and recording', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const paintLights = source.slice(source.indexOf('function paintLights()'), source.indexOf('\nfunction channelOn'));
  const bulbStates = [];
  let photoStates, playing;
  const cues = [];
  const state = { output: 'photo', performanceMode: 'idle' };
  const context = vm.createContext({ state,
    els: { preview: Array.from({ length: 8 }, (_, i) => ({ classList: { toggle(_class, on) { bulbStates[i] = on; } } })) },
    cueMs: i => 1000 - i * 100,
    channelOn: (i, ms) => { cues[i] = ms; return i % 2 === 0; },
    performanceChannels: () => [false, true, false, true, false, true, false, true],
    designIsPlaying: () => true,
    housePreview: { update(channels, active) { photoStates = [...channels]; playing = active; } },
  });
  vm.runInContext(paintLights + '\npaintLights();', context);
  assert.deepEqual(photoStates, bulbStates);
  assert.deepEqual(cues, [1000, 900, 800, 700, 600, 500, 400, 300]);
  assert.equal(playing, true);
  state.performanceMode = 'recording';
  vm.runInContext('paintLights();', context);
  assert.deepEqual(photoStates, [false, true, false, true, false, true, false, true]);
  assert.deepEqual(photoStates, bulbStates);
});

test('saved photo output survives reload and unknown values fall back to browser', () => {
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const stored = source.slice(source.indexOf('function storedPlayOutput()'), source.indexOf('\nfunction setOutput'));
  for (const saved of ['photo', 'house', 'browser', 'invalid', null]) {
    const result = vm.runInNewContext(stored + '\nstoredPlayOutput();', { localStorage: { getItem: () => saved } });
    assert.equal(result, ['photo', 'house'].includes(saved) ? saved : 'browser');
  }
});

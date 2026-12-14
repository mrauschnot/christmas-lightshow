import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function setup({ok = true, reject = false} = {}) {
  const state = {admin:true, lightsOnline:true, mapBusy:false, timingLoaded:true,
    timingDirty:false, timingBusy:false, mapChannels:Array(8).fill(true)};
  const requests = [], messages = [];
  let finish;
  const context = vm.createContext({state, setMapStatus:message => messages.push(message),
    syncMapControls() {}, renderMapToggles() {}, renderPlayLabel() {}, stopLoop() {},
    setTimeout(callback) { finish = callback; },
    async fetch(url, options) {
      requests.push({url, body:JSON.parse(options.body)});
      if (reject) throw new Error('Network unavailable');
      return {ok, json:async () => ({ok, syncTestDurationMs:2000, error:'Update the laptop player'})};
    },
  });
  vm.runInContext(source.slice(source.indexOf('async function testChannelSync('), source.indexOf('async function setMapChannels(')), context);
  return {state, requests, messages, run:context.testChannelSync, finish:() => finish()};
}

test('channel sync serializes tests and stays busy through the laptop tone', async () => {
  const p = setup();
  const pending = p.run(3);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(p.requests, [{url:'/api/lights/session', body:{action:'sync_test', channel:3}}]);
  assert.equal(p.state.mapBusy, true);
  assert.equal(p.state.hardStopped, true);
  assert.ok(p.state.mapChannels.every(on => !on));
  await p.run(4);
  assert.equal(p.requests.length, 1);
  p.finish();
  await pending;
  assert.equal(p.state.mapBusy, false);
  assert.match(p.messages.at(-1), /Channel 4 test complete/);
});

for (const options of [{ok:false}, {reject:true}]) {
  test(`failed sync releases controls and reports the error ${JSON.stringify(options)}`, async () => {
    const p = setup(options);
    await p.run(0);
    assert.equal(p.state.mapBusy, false);
    assert.match(p.messages.at(-1), /Update the laptop|Network unavailable/);
  });
}

test('sync requires saved timing, admin access and an online player', async () => {
  for (const override of [{admin:false}, {lightsOnline:false}, {timingLoaded:false}, {timingDirty:true}, {timingBusy:true}]) {
    const p = setup();
    Object.assign(p.state, override);
    await p.run(0);
    assert.equal(p.requests.length, 0);
  }
});

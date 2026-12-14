import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

class Element {
  children = [];
  attributes = {};
  hidden = false;
  disabled = false;
  textContent = '';
  value = '';
  listeners = {};
  classList = { toggle() {}, add() {}, remove() {} };
  addEventListener(type, handler) { this.listeners[type] = handler; }
  setAttribute(key, value) { this.attributes[key] = value; }
  removeAttribute(key) { delete this.attributes[key]; }
  append(...children) {
    for (const child of children) {
      child?.remove?.();
      if (child && typeof child === "object") child.parentElement = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }
  remove() {
    const siblings = this.parentElement?.children;
    if (!siblings) return;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentElement = null;
  }
  get childNodes() { return this.children; }
}
function app(fetch) {
  const nodes = new Map();
  const document = {
    querySelector(id) { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); },
    querySelectorAll() { return []; },
    createElement() { return new Element(); },
    addEventListener() {}, body: new Element(),
  };
  const context = vm.createContext({ document, window: { addEventListener() {} },
    localStorage: { getItem() { return null; } }, setInterval() {}, clearInterval() {},
    setTimeout, clearTimeout, fetch, crypto: { randomUUID: () => 'test-key' }, console,
  });
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replace('\nboot();', '');
  vm.runInContext(source + '\nthis.ui = {state, els, queueSong, removeQueueEntry, runQueueEntry, skipShuffleTrack, skipQueueEntry, stopQueueShow, refreshQueue, renderQueue, renderCatalog, updatePlayerProgress, renderAutoShuffle, toggleAutoShuffle};', context);
  const ui = context.ui;
  ui.state.admin = true;
  ui.state.catalog = [{id:'s1', title:'A song', artist:'An artist', durationMs:100000}];
  return ui;
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const response = data => ({ok:true, status:200, json:async()=>data});
const tick = () => new Promise(r => setImmediate(r));
for (const method of ['stopQueueShow', 'skipQueueEntry', 'skipShuffleTrack', 'removeQueueEntry', 'runQueueEntry']) {
  for (const outcome of ['changed queue', 'unchanged queue', 'request failure', 'refresh failure']) {
    test(`${method} restores library buttons after ${outcome}`, async () => {
      const entry = {id:'q1', showId:'s1', title:'A song', status:'playing', durationMs:100000};
      const pending = deferred();
      let mutations = 0;
      const ui = app(async (url, options) => {
        if (options?.method) {
          mutations++;
          await pending.promise;
          if (outcome === 'request failure') return {ok:false, json:async()=>({error:'Action failed'})};
          return response({});
        }
        if (url === '/api/queue') {
          if (outcome === 'refresh failure') throw new Error('Refresh failed');
          return response({entries:outcome === 'unchanged queue' ? [entry] : []});
        }
        return response({online:true});
      });
      ui.state.queue = [entry];
      ui.state.playlistActive = true;
      ui.renderCatalog();
      const buttons = () => ui.els.catalogList.children[0].children[1].children;
      const action = ui[method](entry);
      try {
        assert.ok(buttons().every(button => button.disabled), 'library is disabled during the action');
        await ui[method](entry);
        assert.equal(mutations, 1, 'double submission is ignored');
        // Polling can redraw the library while the action is still busy.
        ui.renderCatalog();
      } finally {
        pending.resolve();
        await action;
        clearTimeout(ui.state.jukeboxStatusTimer);
      }
      assert.equal(ui.state.queueBusy, false);
      assert.equal(ui.state.queueAction, null);
      assert.ok(buttons().every(button => !button.disabled), 'library is clickable without refreshing');
      assert.equal(buttons()[0].textContent, outcome === 'changed queue' ? 'Play song' : 'Add to queue');
      if (outcome === 'request failure') assert.equal(ui.els.jukeboxStatus.textContent, 'Action failed');
    });
  }
}
for (const next of [false, true]) {
  test(`${next ? 'Play next' : 'Queue'} stays busy until the updated queue arrives`, async () => {
    const post = deferred(), refresh = deferred(); let posts = 0;
    const ui = app((_url, options) => {
      if (options?.method === 'POST') { posts++; return post.promise; }
      return refresh.promise;
    });
    const action = ui.queueSong('s1', next);
    const buttons = () => ui.els.catalogList.children[0].children[1].children;
    assert.equal(buttons()[next ? 1 : 0].attributes['aria-busy'], 'true');
    assert.ok(buttons().every(button => button.disabled));
    await ui.queueSong('s1', next);
    assert.equal(posts, 1, 'double submission is ignored');
    post.resolve(response({})); await tick();
    assert.equal(ui.state.queueBusy, true, 'spinner remains during refresh');
    refresh.resolve(response({entries:[{id:'q1',showId:'s1',title:'A song',status:'queued',durationMs:100000}]}));
    await action;
    assert.equal(ui.state.queueBusy, false);
    assert.equal(ui.els.queueCount.textContent, '1');
    assert.equal(buttons()[next ? 1 : 0].attributes['aria-busy'], 'false');
    assert.ok(buttons().every(button => !button.disabled));
    assert.equal(buttons().length, 2);
    assert.equal(buttons()[0].textContent, 'Add to queue');
    assert.equal(buttons()[1].textContent, 'Play next');
    assert.equal(ui.els.catalogList.children[0].children[0].children.at(-1).textContent, 'In queue');
  });
}
test('guests play a song when the queue is empty and add to the queue after that', () => {
  const ui = app();
  ui.state.admin = false;
  ui.renderCatalog();
  const buttons = () => ui.els.catalogList.children[0].children[1].children;
  assert.equal(buttons().length, 1);
  assert.equal(buttons()[0].textContent, 'Play song');
  ui.state.queue = [{ id: 'q1', showId: 's1', status: 'queued', title: 'A song' }];
  ui.renderCatalog();
  assert.equal(buttons().length, 1);
  assert.equal(buttons()[0].textContent, 'Add to queue');
});
test('failed queue actions clear busy state and show the server error', async () => {
  const ui = app(async()=>({ok:false,status:400,headers:{get:()=>null},json:async()=>({error:'Queue is full'})}));
  await ui.queueSong('s1', false);
  assert.equal(ui.state.queueBusy, false);
  assert.equal(ui.state.queueAction, null);
  assert.equal(ui.els.jukeboxStatus.textContent, 'Queue is full');
});
test('a failed refresh preserves the current player and reports the error', async () => {
  const ui = app(async()=>{throw new Error('Network unavailable');});
  ui.state.queue = [{id:'q1',showId:'s1',title:'Live song',status:'playing'}];
  await assert.rejects(ui.refreshQueue({throwOnError:true}), /Network unavailable/);
  assert.equal(ui.state.queue[0].title, 'Live song');
  assert.equal(ui.els.jukeboxStatus.textContent, 'Network unavailable');
});
test('older polling results cannot overwrite a newer queue refresh', async () => {
  const older = deferred(), newer = deferred(); let calls = 0;
  const ui = app(()=> (++calls === 1 ? older.promise : newer.promise));
  const first = ui.refreshQueue(); const second = ui.refreshQueue();
  newer.resolve(response({entries:[{id:'new',status:'queued',title:'New queue'}]})); await second;
  older.resolve(response({entries:[]})); await first;
  assert.equal(ui.state.queue[0].id, 'new');
});
test('queue previews two songs and expands without losing live playback', () => {
  const ui = app();
  ui.state.queue = [{id:'q0',showId:'s1',status:'playing',title:'Live song',durationMs:100000}, ...[1,2,3,4].map(i=>({id:'q'+i,status:'queued',title:'Song '+i}))];
  ui.state.playingQueueId = 'q0'; ui.state.endsAtMs = Date.now()+50000;
  ui.renderQueue();
  assert.equal(ui.els.queueList.children.length, 2);
  assert.equal(ui.els.bottomPlayer.hidden, false);
  assert.ok(ui.els.playerProgress.value > 49 && ui.els.playerProgress.value < 51);
  ui.state.queueExpanded = true; ui.renderQueue();
  assert.equal(ui.els.queueList.children.length, 4);
  assert.equal(ui.els.expandQueue.attributes['aria-expanded'], 'true');
  ui.state.queue = []; ui.renderQueue();
  assert.equal(ui.els.bottomPlayer.hidden, true);
  assert.equal(ui.els.liveBanner.hidden, true);
});
test('browse songs sits in the empty porch and returns to the header while something is playing or queued', () => {
  const ui = app();
  ui.state.queue = [];
  ui.renderQueue();
  assert.equal(ui.els.nowPlaying.textContent, 'Nothing on the porch yet.');
  assert.equal(ui.els.browseLibrary.parentElement, ui.els.nowPlaying);
  assert.equal(ui.els.soundtrackHead.children.includes(ui.els.browseLibrary), false);
  ui.state.queue = [{id:'q0', showId:'s1', status:'playing', title:'Live song', durationMs:100000}];
  ui.renderQueue();
  assert.equal(ui.els.browseLibrary.parentElement, ui.els.soundtrackHead);
  assert.equal(ui.els.nowPlaying.children.includes(ui.els.browseLibrary), false);
  ui.state.admin = false;
  ui.state.queue = [{id:'q1', status:'queued', title:'Waiting song'}];
  ui.renderQueue();
  assert.equal(ui.els.nowPlaying.textContent, 'Songs are queued.');
  assert.equal(ui.els.browseLibrary.parentElement, ui.els.soundtrackHead);
});


test('auto-shuffle control is admin-only and describes both modes', () => {
  const ui = app();
  ui.renderAutoShuffle();
  assert.equal(ui.els.autoShuffleControls.hidden, false);
  assert.equal(ui.els.autoShuffleToggle.textContent, 'Auto-shuffle: On');
  assert.equal(ui.els.autoShuffleToggle.attributes['aria-pressed'], 'true');
  ui.state.autoShuffleEnabled = false;
  ui.renderAutoShuffle();
  assert.equal(ui.els.autoShuffleToggle.textContent, 'Auto-shuffle: Off');
  assert.match(ui.els.autoShuffleHint.textContent, /all lights on/);
  ui.state.admin = false;
  ui.renderAutoShuffle();
  assert.equal(ui.els.autoShuffleControls.hidden, true);
});

test('auto-shuffle ignores double clicks and reports saved settings awaiting the laptop', async () => {
  const pending = deferred(); let calls = 0;
  const ui = app((url, options) => {
    calls++;
    assert.equal(url, '/api/playback/auto-shuffle');
    assert.equal(options.method, 'PUT');
    assert.deepEqual(JSON.parse(options.body), {enabled:false});
    return pending.promise;
  });
  const toggle = ui.toggleAutoShuffle();
  assert.equal(ui.els.autoShuffleToggle.disabled, true);
  assert.equal(ui.els.autoShuffleToggle.attributes['aria-busy'], 'true');
  await ui.toggleAutoShuffle();
  assert.equal(calls, 1);
  pending.resolve({ok:false, json:async () => ({autoShuffleEnabled:false, error:'Setting saved; laptop update pending'})});
  await toggle;
  assert.equal(ui.state.autoShuffleEnabled, false);
  assert.equal(ui.els.autoShuffleToggle.disabled, false);
  assert.equal(ui.els.autoShuffleToggle.textContent, 'Auto-shuffle: Off');
  assert.equal(ui.els.jukeboxStatus.textContent, 'Setting saved; laptop update pending');
  clearTimeout(ui.state.jukeboxStatusTimer);
});

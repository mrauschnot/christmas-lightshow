import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
function editor({ fail = false, stale = false, uploaded = false } = {}) {
  const original = { version:1, channels:Array.from({length:8},()=>[{startMs:0,durationMs:1000}]) };
  const built = {durationMs:5000,peaks:[.4,.8],program:{version:1,channels:Array.from({length:8},()=>[{startMs:125,durationMs:250}])}};
  const state = { id:'saved-song',file:null,durationMs:5000,peaks:[.1,.2],program:structuredClone(original),
    dirty:false,busy:false,token:1,title:'Song',artist:'Artist',audioDelayMs:700,turnOnLagMs:Array(8).fill(400),dwellMs:300 };
  if (uploaded) {state.id=null;state.file={arrayBuffer:async()=>new ArrayBuffer(8)};}
  const requests = [], messages = [];
  const context = vm.createContext({state,structuredClone,els:{generationStep:{value:'250'}},
    syncControls(){},stopAudio(){},seekPlayback(){},paint(){},setStatus(message){messages.push(message);},
    fetch:async(url,options)=>{requests.push({url,options});return {ok:!fail,arrayBuffer:async()=>new ArrayBuffer(8)};},
    generateAudioProgram:async(bytes,token,step)=>{
      assert.equal(bytes.byteLength,8);assert.equal(step,'250');
      if (fail) throw new Error('Generation failed');
      if (stale) state.token++;
      return built;
    },
  });
  vm.runInContext(source.slice(source.indexOf('async function regenerateShow('),source.indexOf('function emptyProgram(')),context);
  return {state,original,built,requests,messages,regenerate:()=>vm.runInContext('regenerateShow()',context),undo:()=>vm.runInContext('undoRegeneration()',context)};
}

test('regeneration reuses saved audio, preserves identity and global timing, and waits for Save', async()=>{
  const e=editor();
  await e.regenerate();
  assert.deepEqual(e.requests,[{url:'/api/shows/saved-song/audio',options:undefined}]);
  assert.equal(e.state.id,'saved-song');assert.equal(e.state.title,'Song');assert.equal(e.state.artist,'Artist');
  assert.equal(e.state.audioDelayMs,700);assert.equal(e.state.dwellMs,300);
  assert.deepEqual(e.state.turnOnLagMs,Array(8).fill(400));
  assert.deepEqual(e.state.program,e.built.program);assert.equal(e.state.dirty,true);assert.equal(e.state.busy,false);
  e.state.title='Edited title';
  e.undo();
  assert.deepEqual(e.state.program,e.original);assert.equal(e.state.title,'Edited title');
  assert.equal(e.state.dirty,true);assert.equal(e.state.regenerationBackup,null);
});

test('undo restores the previous pattern and its unsaved state after repeated regeneration',async()=>{
  const e=editor();
  await e.regenerate();await e.regenerate();e.undo();
  assert.deepEqual(e.state.program,e.original);assert.deepEqual(Array.from(e.state.peaks),[.1,.2]);assert.equal(e.state.dirty,false);
  const unsaved=editor();unsaved.state.dirty=true;await unsaved.regenerate();unsaved.undo();assert.equal(unsaved.state.dirty,true);
});

test('new uploads can regenerate without fetching stored audio',async()=>{
  const e=editor({uploaded:true});await e.regenerate();assert.equal(e.requests.length,0);assert.equal(e.state.id,null);
  assert.equal(e.state.program,e.built.program);
});

test('audio or generation failures preserve the existing pattern and allow retry',async()=>{
  const e=editor({fail:true});await e.regenerate();
  assert.deepEqual(e.state.program,e.original);assert.equal(e.state.dirty,false);assert.equal(e.state.busy,false);
  assert.match(e.messages.at(-1),/existing pattern is still here/);
  const decoded=editor({uploaded:true,fail:true});await decoded.regenerate();
  assert.deepEqual(decoded.state.program,decoded.original);assert.equal(decoded.state.busy,false);
});

test('an obsolete regeneration cannot overwrite another song',async()=>{
  const e=editor({stale:true});await e.regenerate();assert.deepEqual(e.state.program,e.original);assert.equal(e.state.dirty,false);
});

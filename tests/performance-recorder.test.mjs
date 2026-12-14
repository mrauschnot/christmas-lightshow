import test from 'node:test';
import assert from 'node:assert/strict';
import { PerformanceTake, PerformanceMonitor, replacePerformanceRange } from '../public/performance-recorder.js';
import { normalizeProgram } from '../worker.mjs';
const all = on => Array(8).fill(on);
const tick = async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};

test('holds, short taps, chords and repeated keydowns record mirrored durations',()=>{
  const take=new PerformanceTake(10000);
  take.press(0,100);take.press(0,200);take.press(1,150);
  take.release(0,1200);take.release(1,170);
  const program=take.snapshot(1500);
  assert.deepEqual(program.channels[0],[{startMs:100,durationMs:1100}]);
  assert.deepEqual(program.channels[1],[{startMs:150,durationMs:20}]);
  for(let i=0;i<4;i++)assert.deepEqual(program.channels[i],program.channels[7-i]);
  assert.deepEqual(normalizeProgram(program,10000),program,'short tap survives saving');
  program.channels[7][0].durationMs=1;
  assert.equal(program.channels[0][0].durationMs,1100);
});
test('keyboard and pointer can share a channel without releasing one another',()=>{
  const take=new PerformanceTake(5000);
  take.press(0,100,'keyboard');take.press(0,150,'pointer');
  assert.equal(take.release(0,200,'pointer'),false);assert.equal(take.active[0],true);
  take.release(0,400,'keyboard');
  assert.deepEqual(take.snapshot(400).channels[0],[{startMs:100,durationMs:300}]);
});
test('stop closes held notes, clips to song end, and preserves analysis',()=>{
  const take=new PerformanceTake(1000),analysis={version:1};
  take.press(0,900);take.press(3,700);take.releaseAll(1200);
  const program=take.snapshot(1200,analysis);
  assert.deepEqual(take.active,[false,false,false,false]);
  assert.deepEqual(program.channels[0],[{startMs:900,durationMs:100}]);
  assert.deepEqual(program.channels[3],[{startMs:700,durationMs:300}]);assert.deepEqual(program.analysis,{...analysis,mirrorChannels:true});
});
test('takes stop accepting new notes at the saved pulse budget',()=>{
  const take=new PerformanceTake(20000);
  for(let i=0;i<4000;i++){take.press(0,i*2);take.release(0,i*2+1);}
  assert.equal(take.press(1,9000),false);assert.equal(take.snapshot(10000).channels.reduce((n,p)=>n+p.length,0),8000);
});
function monitor() {
  let time=0,timer=null;const sent=[],pending=[];
  const monitor=new PerformanceMonitor(channels=>new Promise((resolve,reject)=>{
    sent.push([...channels]);pending.push({resolve,reject});
  }),error=>sent.push(error.message),{
    now:()=>time,schedule:(fn,ms)=>{timer={fn,ms};return 1;},cancel:()=>{timer=null;},
  });
  return {monitor,sent,pending,advance:ms=>{time+=ms;const t=timer;timer=null;t?.fn();}};
}
test('house requests serialize and a release during in-flight ON is sent last',async()=>{
  const m=monitor();m.monitor.set(all(true));m.monitor.set(all(false));assert.equal(m.sent.length,1);
  m.pending.shift().resolve();await tick();assert.equal(m.sent.length,1);
  m.advance(250);assert.deepEqual(m.sent[1],all(false));m.pending.shift().resolve();await tick();
  assert.deepEqual(m.monitor.applied,all(false));
});
test('stopping while a key is in flight cannot leave the monitor ON',async()=>{
  const m=monitor();m.monitor.set(all(true));m.monitor.close();m.pending.shift().resolve();await tick();m.advance(250);
  assert.deepEqual(m.sent.at(-1),all(false));m.pending.shift().resolve();await tick();assert.equal(m.monitor.closed,true);
});
test('heartbeat refreshes unchanged holds and a failed request attempts all-off',async()=>{
  const m=monitor();m.monitor.refresh();assert.deepEqual(m.sent[0],all(false));m.pending.shift().resolve();await tick();
  m.monitor.set(all(true));m.pending.shift().reject(new Error('Disconnected'));await tick();assert.deepEqual(m.sent.at(-1),all(false));
  m.pending.shift().resolve();await tick();assert.equal(m.monitor.closed,true);assert.equal(m.sent.at(-1),'Disconnected');
});

import fs from 'node:fs';
import vm from 'node:vm';
function editor() {
  const original={version:1,channels:Array.from({length:8},()=>[{startMs:100,durationMs:500}])};
  const state={view:'design',performanceMode:'idle',performanceToken:0,performanceBackup:null,performanceMonitor:null,
    durationMs:5000,program:structuredClone(original),title:'Song',artist:'Artist',dirty:false,output:'browser',busy:false};
  const audio={src:'/song',currentTime:0,paused:true,seeking:false,readyState:4,
    async play(){this.paused=false;},pause(){this.paused=true;}};
  const key=()=>({classList:{toggle(){}},setAttribute(){},querySelector(){return {};}});
  const els={performanceMirror:{addEventListener(){}},performanceMirrorHint:{},performanceHouse:{checked:false},performanceStatus:{},performanceKeys:Array.from({length:8},key)};
  const context=vm.createContext({state,audio,els,PerformanceTake,PerformanceMonitor,replacePerformanceRange,structuredClone,
    stopAudio(){audio.pause();},setOutput(value){state.output=value;},stopListening(){},syncControls(){},
    startLoop(){},stopLoop(){},paint(){},seekPlayback(ms){audio.currentTime=ms/1000;},
    playbackMs:()=>audio.currentTime*1000,clearInterval(){},setInterval(){return 1;},});
  const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  vm.runInContext(source.slice(source.indexOf('function performanceActive('),source.indexOf('els.performanceRecord.addEventListener(')),context);
  return {state,audio,els,original,run:code=>vm.runInContext(code,context)};
}
test('recording a new take leaves the saved identity alone and Undo restores the previous pattern',async()=>{
  const e=editor();e.state.id='saved-song';await e.run('startPerformance()');
  assert.equal(e.state.performanceMode,'recording');assert.equal(e.audio.currentTime,0);
  e.audio.currentTime=.1;e.run('performanceKey(0,true)');
  e.audio.currentTime=.2;e.run('performanceKey(1,true)');
  e.audio.currentTime=.35;e.run('performanceKey(0,false)');
  e.audio.currentTime=.4;e.run('stopPerformance()');
  assert.deepEqual(e.state.program.channels[0],[{startMs:100,durationMs:250}]);
  assert.deepEqual(e.state.program.channels[1],[{startMs:200,durationMs:200}]);
  assert.equal(e.state.id,'saved-song');assert.equal(e.state.dirty,true);assert.equal(e.audio.paused,true);
  e.run('undoPerformance()');assert.deepEqual(e.state.program,e.original);assert.equal(e.state.dirty,false);
});
test('failed audio start does not replace the original pattern',async()=>{
  const e=editor();e.audio.play=async()=>{throw new Error('Audio unavailable');};await e.run('startPerformance()');
  assert.equal(e.state.performanceMode,'idle');assert.deepEqual(e.state.program,e.original);assert.equal(e.state.dirty,false);
});

test('section replacement splits spanning holds and preserves independent outside edits',()=>{
  const original={version:1,analysis:{version:1},channels:Array.from({length:8},(_,i)=>[
    {startMs:100,durationMs:100},{startMs:500,durationMs:3000},{startMs:4000+i,durationMs:100},
  ])};
  const take=new PerformanceTake(5000);take.press(0,1200);take.release(0,1600);
  const result=replacePerformanceRange(original,take.snapshot(2000),1000,2000);
  assert.deepEqual(result.channels[0],[{startMs:100,durationMs:100},{startMs:500,durationMs:500},
    {startMs:1200,durationMs:400},{startMs:2000,durationMs:1500},{startMs:4000,durationMs:100}]);
  assert.deepEqual(result.channels[7].at(-1),{startMs:4007,durationMs:100});
  assert.deepEqual(result.channels[1],[{startMs:100,durationMs:100},{startMs:500,durationMs:500},
    {startMs:2000,durationMs:1500},{startMs:4001,durationMs:100}]);
  assert.equal(original.channels[0][1].durationMs,3000);assert.deepEqual(result.analysis,{...original.analysis,mirrorChannels:false});
});
test('selected takes start at selection and stop exactly at its end',async()=>{
  const e=editor();e.state.recordingSelection={fromMs:2000,toMs:3000};
  await e.run('startPerformance()');assert.equal(e.audio.currentTime,2);
  e.audio.currentTime=2.1;e.run('performanceKey(0,true)');
  e.audio.currentTime=3.2;e.run('performanceKey(1,true)');
  assert.equal(e.state.performanceMode,'idle');assert.equal(e.audio.currentTime,3);
  assert.deepEqual(e.state.program.channels[0],[{startMs:100,durationMs:500},{startMs:2100,durationMs:900}]);
  assert.deepEqual(e.state.program.channels[1],e.original.channels[1]);
  e.run('undoPerformance()');assert.deepEqual(e.state.program,e.original);
});
test('stopping a selected take early leaves the unperformed tail untouched',async()=>{
  const e=editor();e.state.program.channels[0]=[{startMs:0,durationMs:4000}];
  e.state.recordingSelection={fromMs:1000,toMs:3000};await e.run('startPerformance()');
  e.audio.currentTime=1.2;e.run('performanceKey(0,true)');e.audio.currentTime=1.5;e.run('stopPerformance()');
  assert.deepEqual(e.state.program.channels[0],[{startMs:0,durationMs:1000},{startMs:1200,durationMs:300},{startMs:1500,durationMs:2500}]);
});

test('eight-channel mode records separate holds on channels 1, 5 and 8',()=>{
  const take=new PerformanceTake(5000,{mirror:false});
  take.press(0,100);take.press(4,150);take.press(7,200);
  assert.deepEqual(take.outputStates,[true,false,false,false,true,false,false,true]);
  take.release(0,250);take.release(4,700);take.release(7,1200);
  const program=take.snapshot(1300);
  assert.equal(program.channels.length,8);
  assert.deepEqual(program.channels[0],[{startMs:100,durationMs:150}]);
  assert.deepEqual(program.channels[4],[{startMs:150,durationMs:550}]);
  assert.deepEqual(program.channels[7],[{startMs:200,durationMs:1000}]);
  assert.deepEqual(program.channels[3],[]);
  assert.deepEqual(normalizeProgram(program,5000),program);
});
test('mirror mode maps only the first four keys to reversed pairs',()=>{
  const take=new PerformanceTake(5000,{mirror:true});
  assert.equal(take.press(7,100),false);
  take.press(2,200);
  assert.deepEqual(take.outputStates,[false,false,true,false,false,true,false,false]);
  take.releaseAll(600);
  const program=take.snapshot(700);
  assert.deepEqual(program.channels[2],program.channels[5]);
  assert.equal(program.channels[2][0].durationMs,400);
});
test('independent section recording and undo preserve other sections without imposing mirroring',async()=>{
  const e=editor();e.state.performanceMirrored=false;e.state.recordingSelection={fromMs:1000,toMs:2000};
  await e.run('startPerformance()');assert.equal(e.state.performanceTake.channelCount,8);
  e.audio.currentTime=1.2;e.run('performanceKey(7,true)');e.audio.currentTime=1.7;e.run('performanceKey(7,false)');
  e.audio.currentTime=2.1;e.run('performanceKey(0,true)');
  assert.deepEqual(e.state.program.channels[7],[{startMs:100,durationMs:500},{startMs:1200,durationMs:500}]);
  assert.deepEqual(e.state.program.channels[0],e.original.channels[0]);
  e.run('undoPerformance()');assert.deepEqual(e.state.program,e.original);
});
test('independent recording renders eight individual keys and paired mode hides secondary keys',()=>{
  const e=editor();e.state.performanceMirrored=false;e.run('renderPerformanceKeys()');
  assert.ok(e.els.performanceKeys.every(k=>!k.hidden));
  assert.match(e.els.performanceMirrorHint.textContent,/individually/);
  e.state.performanceMirrored=true;e.run('renderPerformanceKeys()');
  assert.ok(e.els.performanceKeys.slice(4).every(k=>k.hidden));
  assert.match(e.els.performanceMirrorHint.textContent,/pairs/);
});

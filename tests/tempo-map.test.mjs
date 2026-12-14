import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import worker, { buildTempoMap, generateFromFeatures, normalizeProgram, applyTweakOps } from '../worker.mjs';

const hopMs = 256 / 22050 * 1000;
const median = values => [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)];
function song(segments, {subdivisions=1} = {}) {
  const durationMs = segments.at(-1).to;
  const n = Math.floor(durationMs/hopMs)+1;
  const onset=Array(n).fill(0),bass=Array(n).fill(0),energy=Array(n).fill(.8);
  for (const {from,to,bpm} of segments) {
    if (!bpm) {for(let i=Math.ceil(from/hopMs);i<Math.min(n,Math.ceil(to/hopMs));i++)energy[i]=0;continue;}
    let beat=0;
    for(let time=from+200;time<to;time+=60000/bpm/subdivisions,beat++) {
      const frame=Math.round(time/hopMs);
      if(frame>=n)break;
      onset[frame]=beat%subdivisions===0?1:.45;
      bass[frame]=beat%subdivisions===0?1:.04;
    }
  }
  return {version:1,hopMs,durationMs,onset,bass,treble:[...onset],energy,peaks:Array(32).fill(.5)};
}
const bpmIn = (map,from,to) => map.filter(e=>e.fromMs>=from&&e.toMs<=to&&e.bpm).map(e=>e.bpm);

test('overlapping tempo windows recover a steady 120 BPM pulse',()=>{
  const f=song([{from:0,to:24000,bpm:120}]);
  const map=buildTempoMap(f);
  assert.equal(map.length,12);
  assert.ok(map.every(e=>e.confidence>=.45&&Math.abs(e.bpm-120)<3));
  assert.equal(map[0].fromMs,0);assert.equal(map.at(-1).toMs,f.durationMs);
  assert.deepEqual(map,buildTempoMap(f));
});

test('local tempo and beat timestamps follow a sustained 90 to 150 BPM change',()=>{
  const built=generateFromFeatures(song([{from:0,to:20000,bpm:90},{from:20000,to:40000,bpm:150}]));
  const {tempoMap,beatsMs}=built.program.analysis;
  assert.ok(Math.abs(median(bpmIn(tempoMap,4000,14000))-90)<3);
  assert.ok(Math.abs(median(bpmIn(tempoMap,26000,36000))-150)<4);
  const intervalIn=(from,to)=>{
    const times=beatsMs.filter(t=>t>=from&&t<to);
    return median(times.slice(1).map((t,i)=>t-times[i]));
  };
  assert.ok(Math.abs(intervalIn(6000,14000)-60000/90)<25);
  assert.ok(Math.abs(intervalIn(26000,34000)-60000/150)<25);
  assert.ok(tempoMap.some(e=>e.fromMs>=16000&&e.toMs<=24000&&e.confidence<.45),'transition ambiguity is exposed');
});

test('sixteenth-note attacks remain subdivisions of 120 BPM, with fast accents retained',()=>{
  const f=song([{from:0,to:16000,bpm:120}],{subdivisions:4});
  const built=generateFromFeatures(f);
  assert.ok(Math.abs(median(bpmIn(built.program.analysis.tempoMap,4000,12000))-120)<3);
  assert.ok(built.generation.interleavedAccentCount>50);
  for(const channel of built.program.channels) {
    const edges=channel.flatMap(p=>[p.startMs,p.startMs+p.durationMs]);
    assert.ok(edges.slice(1).every((t,i)=>t-edges[i]>=250));
  }
});

test('silent regions and unsupported short clips expose unknown tempo',()=>{
  const f=song([{from:0,to:8000,bpm:120},{from:8000,to:18000,bpm:null},{from:18000,to:26000,bpm:120}]);
  const middle=buildTempoMap(f).filter(e=>e.fromMs>=10000&&e.toMs<=16000);
  assert.ok(middle.every(e=>e.bpm===null&&e.confidence===0));
  assert.ok(buildTempoMap(song([{from:0,to:1000,bpm:120}])).every(e=>e.bpm===null));
});

test('irregular clustered attacks do not trigger a sustained rotating chase',()=>{
  const f=song([{from:0,to:16000,bpm:null}]);f.energy.fill(.8);
  let seed=27;
  for(let t=200;t<15500;) {
    const i=Math.round(t/hopMs);f.onset[i]=1;f.bass[i]=1;f.treble[i]=1;
    seed=(1664525*seed+1013904223)>>>0;t+=110+seed/2**32*130;
  }
  assert.equal(generateFromFeatures(f).generation.interleavedAccentCount,0);
});

test('analysis survives program normalization and pulse edits, while invalid metadata is rejected',()=>{
  const built=generateFromFeatures(song([{from:0,to:10000,bpm:120}]));
  const normalized=normalizeProgram(built.program,10000);
  assert.deepEqual(normalized.analysis,built.program.analysis);
  assert.deepEqual(applyTweakOps(normalized,[{op:'thin',channel:1,keepEvery:2}],10000).analysis,normalized.analysis);
  for(const mutate of [
    p=>p.analysis.tempoMap[0].bpm=999,
    p=>p.analysis.tempoMap[0].confidence=2,
    p=>p.analysis.tempoMap[0].toMs=99999,
    p=>p.analysis.beatsMs=[100,50],
    p=>p.analysis.tempoMap=[],
  ]) {const invalid=structuredClone(normalized);mutate(invalid);assert.throws(()=>normalizeProgram(invalid,10000),/Invalid song tempo analysis/);}
});

test('generation API returns the validated map alongside the generated pattern',async()=>{
  const response=await worker.fetch(new Request('https://app.test/api/generate',{method:'POST',body:JSON.stringify(song([{from:0,to:10000,bpm:120}]))}),{INTRASTACK_DEV_ACTOR:'test@example.com'});
  assert.equal(response.status,200);
  const built=await response.json();
  assert.equal(built.program.analysis.tempoMap.length,5);
  assert.ok(built.program.analysis.beatsMs.length>10);
});

test('Design tempo readout follows playback and labels uncertain regions',()=>{
  const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const state={durationMs:4000,program:{analysis:{tempoMap:[{bpm:120,confidence:.8},{bpm:null,confidence:0}]}}};
  const els={clock:{},tempoReadout:{}};
  const context=vm.createContext({state,els,time:0,formatTime:()=>'',playbackMs:()=>context.time});
  vm.runInContext(source.slice(source.indexOf('function updateClock('),source.indexOf('function markTimingDirty(')),context);
  vm.runInContext('updateClock()',context);assert.equal(els.tempoReadout.textContent,'≈120 BPM');
  context.time=2500;vm.runInContext('updateClock()',context);assert.equal(els.tempoReadout.textContent,'Tempo uncertain');
  state.program={};vm.runInContext('updateClock()',context);assert.equal(els.tempoReadout.hidden,true);
});

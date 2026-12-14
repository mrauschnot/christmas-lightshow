import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import worker, { arrangeBeats, cuesToProgram, generateFromFeatures, applyTweakOps, interleaveFastAccents } from '../worker.mjs';
import { analyzeAudio } from '../public/audio-analysis.js';

function measurements() {
  const hopMs = 256 / 22050 * 1000, n = 1800;
  const onset = Array.from({ length: n }, (_, i) => i % 39 === 0 ? 1 : 0);
  return { version: 1, durationMs: Math.round((n - 1) * hopMs), hopMs,
    energy: Array(n).fill(.7), bass: [...onset], treble: [...onset], onset, peaks: Array(32).fill(.5) };
}

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/phrase-reference.json', import.meta.url)));
for (const step of [250, 500, 1000]) {
  test(`arrangement matches Python reference at ${step}ms`, () => {
    const actual = arrangeBeats(fixture.beats, fixture.durationMs, step);
    const expected = fixture.expected[step];
    assert.equal(actual.length, expected.length);
    actual.forEach((cue, i) => {
      assert.ok(Math.abs(cue.time - expected[i].time) < 1e-6);
      assert.deepEqual(cue.outlets, expected[i].outlets);
      assert.equal(cue.label, expected[i].label);
      assert.equal(cue.beat, expected[i].beat);
    });
  });
}

test('hosted generation is deterministic and both relay states respect dwell', () => {
  const f = measurements(), built = generateFromFeatures(f);
  assert.deepEqual(built, generateFromFeatures(f));
  assert.ok(built.generation.beatCount > 30);
  for (let i = 0; i < 8; i += 1) {
    const channel = built.program.channels[i];
    assert.deepEqual(channel, built.program.channels[7 - i]);
    const edges = channel.flatMap((p) => [p.startMs, p.startMs + p.durationMs]);
    for (let j = 1; j < edges.length; j += 1) assert.ok(edges[j] - edges[j - 1] >= built.generation.minDwellMs);
  }
});

test('long holds and EOF survive server edits and browser normalization', () => {
  const program = cuesToProgram([{ time: 0, outlets: [true, false, true, false] }], 9000);
  assert.deepEqual(program.channels[0], [{ startMs: 0, durationMs: 9000 }]);
  assert.deepEqual(applyTweakOps(program, [], 9000), program);
  const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const context = vm.createContext({ program });
  vm.runInContext(source.slice(source.indexOf('function normalizeProgram('), source.indexOf('async function togglePlay(')) + '\nresult=normalizeProgram(program,9000);', context);
  assert.equal(JSON.stringify(context.result), JSON.stringify(program));
});

test('silence and malformed measurements are rejected', () => {
  const silent = measurements(); silent.onset.fill(0);
  assert.throws(() => generateFromFeatures(silent), /No usable beats/);
  const bad = measurements(); bad.bass[0] = NaN;
  assert.throws(() => generateFromFeatures(bad), /Invalid audio/);
  bad.bass = [];
  assert.throws(() => generateFromFeatures(bad), /Invalid audio/);
  assert.throws(() => generateFromFeatures(measurements(), 10), /valid switching/);
});

test('audio measurements retain a regular pulse and silent input stays silent', () => {
  const rate = 22050, length = rate * 10;
  const mono = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const phase = i % (rate / 2);
    if (phase < 1000) mono[i] = Math.sin(i * 2 * Math.PI * 110 / rate) * Math.exp(-phase / 200);
  }
  const decoded = { duration: 10, length, sampleRate: rate, numberOfChannels: 1, getChannelData: () => mono };
  const f = analyzeAudio(decoded);
  const built = generateFromFeatures(f, 250);
  assert.ok(built.generation.beatCount >= 17 && built.generation.beatCount <= 22);
  mono.fill(0);
  assert.ok(analyzeAudio(decoded).onset.every((v) => v === 0));
});

test('generation route works without any local laptop binding', async () => {
  const response = await worker.fetch(new Request('https://app.test/api/generate', {
    method: 'POST', body: JSON.stringify(measurements()),
  }), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).generation.algorithm, 'beat-phrase-v6');
});

test('generation route requires sign-in and validates its payload', async () => {
  const post = (body, env = {}, suffix = '') => worker.fetch(new Request('https://app.test/api/generate' + suffix, {
    method: 'POST', body,
  }), env);
  assert.equal((await post('{}')).status, 401);
  const env = { INTRASTACK_DEV_ACTOR: 'test@example.com' };
  assert.equal((await post('bad json', env)).status, 400);
  assert.equal((await post('{}', env, '?stepMs=1')).status, 400);
  assert.equal((await post(JSON.stringify(measurements()).replace('"hopMs":', '"hopMs":null,"unused":'), env)).status, 400);
});

function assertDwell(program, durationMs, stepMs) {
  for (const [index, channel] of program.channels.entries()) {
    assert.deepEqual(channel, program.channels[7 - index], 'mirrored channel pair');
    const edges = channel.flatMap(p => [p.startMs, p.startMs + p.durationMs]);
    for (let i = 1; i < edges.length; i += 1) {
      assert.ok(edges[i] - edges[i - 1] >= stepMs, `channel ${index + 1}: ${edges[i - 1]} to ${edges[i]} < ${stepMs}ms`);
    }
    assert.ok(edges.every(t => t >= 0 && t <= durationMs));
  }
}

test('125ms cadence rotates through four mirrored pairs with 250ms on AND off', () => {
  const accents = Array.from({length:16}, (_, i) => i * 125);
  const {cues, accentCount} = interleaveFastAccents([], [accents], 2500, 250);
  const program = cuesToProgram(cues, 2500);
  assert.equal(accentCount,16);
  assert.deepEqual(program.channels[0], [0,500,1000,1500].map(startMs => ({startMs,durationMs:250})));
  assert.deepEqual(program.channels[1], [125,625,1125,1625].map(startMs => ({startMs,durationMs:250})));
  const starts = program.channels.slice(0,4).flatMap(p => p.map(p => p.startMs)).sort((a,b)=>a-b);
  assert.deepEqual(starts,accents);
  assertDwell(program,2500,250);
});

for (const stepMs of [250,500,1000]) {
  test(`fast passages, irregular boundaries, and EOF respect ${stepMs}ms per channel`, () => {
    const durationMs = 12000;
    const backbone = [
      {time:0,outlets:[true,true,true,true]},
      {time:1000,outlets:[false,true,false,true]},
      {time:5000,outlets:[true,false,true,false]},
      {time:11000,outlets:[true,true,true,true]},
    ];
    const runs = [[...Array(8)].map((_,i)=>Math.round(123 + i * stepMs / 2)),
      [...Array(8)].map((_,i)=>Math.round(8111 + i * stepMs / 2))];
    const program = cuesToProgram(interleaveFastAccents(backbone,runs,durationMs,stepMs).cues,durationMs);
    assertDwell(program,durationMs,stepMs);
  });
}

test('raw 125ms attacks survive half-time beat tracking and become fast accents', () => {
  const hopMs = 256 / 22050 * 1000, durationMs = 12000;
  const n = Math.floor(durationMs / hopMs) + 1;
  const onset = Array(n).fill(0);
  for (let time = 500; time < 11500; time += 125) onset[Math.round(time / hopMs)] = 1;
  const features = {version:1,durationMs,hopMs,onset,energy:Array(n).fill(.8),bass:[...onset],treble:[...onset]};
  const built = generateFromFeatures(features,250);
  assert.ok(built.generation.interleavedAccentCount > 70);
  const starts = built.program.channels.slice(0,4).flatMap(p => p.map(p => p.startMs)).sort((a,b)=>a-b);
  assert.ok(starts.filter((t,i) => i && t - starts[i-1] >= 125 && t - starts[i-1] <= 140).length > 60);
  assertDwell(built.program,durationMs,250);
  assert.deepEqual(built,generateFromFeatures(features,250));
});

test('ordinary slow attacks do not invent double-time accents', () => {
  assert.equal(generateFromFeatures(measurements()).generation.interleavedAccentCount,0);
});

test('dense long passages stay within the saved-program pulse budget', () => {
  const durationMs = 1200000;
  const times = Array.from({length:9500},(_,i)=>i*125);
  const {cues} = interleaveFastAccents([], [times], durationMs,250);
  const program = cuesToProgram(cues,durationMs);
  assert.ok(program.channels.reduce((n,p)=>n+p.length,0)<=8000);
  assertDwell(program,durationMs,250);
});

test('measured audio with 125ms attacks produces interleaved accents', () => {
  const rate=22050, length=rate*10, mono=new Float32Array(length);
  for(let i=0;i<length;i++) {
    const phase=i % Math.round(rate/8);
    if(phase<600) mono[i]=Math.sin(i*2*Math.PI*220/rate)*Math.exp(-phase/100);
  }
  const decoded={duration:10,length,sampleRate:rate,numberOfChannels:1,getChannelData:()=>mono};
  const built=generateFromFeatures(analyzeAudio(decoded),250);
  assert.ok(built.generation.interleavedAccentCount>50,JSON.stringify(built.generation));
  assertDwell(built.program,10000,250);
});

for (const stepMs of [250,500,1000]) {
  test(`independent generation arranges all eight channels with ${stepMs}ms dwell`,()=>{
    const built=generateFromFeatures(measurements(),stepMs,false);
    assert.equal(built.generation.mirrorChannels,false);
    assert.equal(built.program.analysis.mirrorChannels,false);
    assert.equal(built.program.channels.length,8);
    assert.ok(built.program.channels.every(p=>p.length>0));
    assert.ok(built.program.channels.some((p,i)=>JSON.stringify(p)!==JSON.stringify(built.program.channels[7-i])));
    for(const channel of built.program.channels) {
      const edges=channel.flatMap(p=>[p.startMs,p.startMs+p.durationMs]);
      assert.ok(edges.slice(1).every((time,i)=>time-edges[i]>=stepMs));
    }
    assert.deepEqual(built,generateFromFeatures(measurements(),stepMs,false));
  });
}

test('independent fast accents rotate across eight channels instead of mirrored pairs',()=>{
  const times=Array.from({length:16},(_,i)=>i*125);
  const {cues}=interleaveFastAccents([], [times],2500,250,{mirror:false});
  const program=cuesToProgram(cues,2500,{mirror:false});
  for(let i=0;i<8;i++)assert.deepEqual(program.channels[i],[{startMs:i*125,durationMs:250},{startMs:1000+i*125,durationMs:250}]);
});

test('generation API validates and honors the shared mirroring option',async()=>{
  const send=mirror=>worker.fetch(new Request(`https://app.test/api/generate?mirrorChannels=${mirror}`,{
    method:'POST',body:JSON.stringify(measurements()),
  }),{INTRASTACK_DEV_ACTOR:'test@example.com'});
  for(const mirror of [true,false]) {
    const response=await send(mirror);assert.equal(response.status,200);
    const built=await response.json();
    assert.equal(built.generation.mirrorChannels,mirror);
    assert.equal(built.program.analysis.mirrorChannels,mirror);
    if(mirror)built.program.channels.forEach((p,i)=>assert.deepEqual(p,built.program.channels[7-i]));
    else assert.notDeepEqual(built.program.channels[4],built.program.channels[3]);
  }
  assert.equal((await send('invalid')).status,400);
  assert.throws(()=>generateFromFeatures(measurements(),250,'false'),/true or false/);
});

test('sound groups keep repeated sounds on the assigned lights and persist their assignments', async () => {
  const f = measurements();
  f.bassBody = f.onset.map((_, i) => i % 150 >= 45 && i % 150 < 105 ? .8 : 0);
  f.midBody = f.onset.map((_, i) => i % 175 >= 65 && i % 175 < 150 ? .6 : 0);
  f.treble = f.onset.map((_, i) => i % 53 === 18 ? 1 : 0);
  const post = (query) => worker.fetch(new Request(`https://app.test/api/generate?${query}`, {
    method: 'POST', body: JSON.stringify(f),
  }), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  const response = await post('soundGroups=drums,bass,voice,bright');
  assert.equal(response.status, 200);
  const first = (await response.json()).program;
  assert.deepEqual(first.analysis.soundGroups, ['drums', 'bass', 'voice', 'bright']);
  for (let i = 0; i < 4; i += 1) {
    const pulses = first.channels[i];
    assert.ok(pulses.length > 1);
    assert.deepEqual(pulses, first.channels[7 - i]);
    const edges = pulses.flatMap(({ startMs, durationMs }) => [startMs, startMs + durationMs]);
    assert.ok(edges.slice(1).every((time, index) => time - edges[index] >= 250));
  }
  assert.equal(new Set(first.channels.slice(0, 4).map((pulses) => JSON.stringify(pulses))).size, 4);
  const remapped = await post('mirrorChannels=false&soundGroups=bright,voice,bass,drums,bright,voice,bass,drums');
  assert.equal(remapped.status, 200);
  const independent = (await remapped.json()).program;
  assert.deepEqual(independent.analysis.soundGroups, ['bright', 'voice', 'bass', 'drums', 'bright', 'voice', 'bass', 'drums']);
  for (let i = 0; i < 4; i += 1) {
    assert.ok(independent.channels[i].length && independent.channels[i + 4].length);
    assert.deepEqual(independent.channels[i], first.channels[3 - i].filter((_, index) => index % 2 === 0));
    assert.deepEqual(independent.channels[i + 4], first.channels[3 - i].filter((_, index) => index % 2 === 1));
  }
  const legacy = await post('mirrorChannels=false&soundGroups=bright,voice,bass,drums');
  assert.equal(legacy.status, 200);
  assert.deepEqual((await legacy.json()).program.analysis.soundGroups, ['bright', 'bright', 'voice', 'voice', 'bass', 'bass', 'drums', 'drums']);
  const distinctSources = 'drums,bass,voice,bright,snare,pluck,warm,high';
  assert.equal((await post(`mirrorChannels=false&soundGroups=${distinctSources}`)).status, 400);
  f.snareHit = f.onset.map((_, i) => i % 71 === 31 ? 1 : 0);
  f.pluckHit = f.onset.map((_, i) => i % 65 === 23 ? 1 : 0);
  f.warmBody = f.onset.map((_, i) => i % 160 >= 20 && i % 160 < 96 ? .7 : 0);
  f.highBody = f.onset.map((_, i) => i % 180 >= 78 && i % 180 < 168 ? .7 : 0);
  const eightSources = await post(`mirrorChannels=false&soundGroups=${distinctSources}`);
  assert.equal(eightSources.status, 200);
  const eightChannels = (await eightSources.json()).program.channels;
  assert.ok(eightChannels.every((pulses) => pulses.length > 0));
  assert.equal(new Set(eightChannels.map((pulses) => JSON.stringify(pulses))).size, 8);
  assert.equal((await post('soundGroups=drums,bass,guitar,bright')).status, 400);
  assert.equal((await (await post('')).json()).generation.algorithm, 'beat-phrase-v6');
});

test('auto-pick rejects duplicate and constant cues, retunes sustained lows, and leaves unused pairs dark', async () => {
  const f = measurements();
  f.bassBody = f.onset.map((_, i) => i % 220 >= 56 && i % 220 < 110 ? .92 : .38);
  f.midBody = f.onset.map(() => .7);
  f.snareHit = [...f.bass];
  f.pluckHit = f.warmBody = f.highBody = f.onset.map(() => 0);
  const post = (mirror) => worker.fetch(new Request(
    `https://app.test/api/generate?mirrorChannels=${mirror}&soundGroups=drums,bass,voice,bright&autoSoundGroups=true`,
    { method: 'POST', body: JSON.stringify(f) },
  ), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  assert.equal((await post(false)).status, 400);
  const response = await post(true);
  assert.equal(response.status, 200);
  const { program } = await response.json();
  const picks = program.analysis.autoSoundGroups;
  assert.equal(picks.filter((source) => source !== null).length, 2);
  assert.ok(picks.includes('bass'));
  assert.equal(picks.filter((source) => ['drums', 'bright', 'snare'].includes(source)).length, 1);
  assert.equal(program.channels[picks.indexOf(null)].length, 0);
  assert.ok(program.channels[picks.indexOf('bass')].length > 1);
  program.channels.forEach((pulses, index) => assert.deepEqual(pulses, program.channels[7 - index]));
});

test('the measured frequency boundaries move with the song spectrum', () => {
  function measure(frequencies) {
    const sampleRate = 22050, duration = 4, length = duration * sampleRate;
    const samples = Float32Array.from({ length }, (_, i) => {
      const time = i / sampleRate;
      const frequency = frequencies[Math.floor(time * 2) % frequencies.length];
      const fade = Math.max(0, Math.min(1, (time % .5) * 70, (.38 - time % .5) * 40));
      return .8 * fade * Math.sin(2 * Math.PI * frequency * time);
    });
    return analyzeAudio({ duration, sampleRate, length, numberOfChannels: 1, getChannelData: () => samples }, { frequencyBandCount: 4 }).frequencyBands;
  }
  const low = measure([150, 235, 395, 570]);
  const high = measure([1120, 1730, 2410, 3600]);
  assert.equal(low.length, 4);
  assert.equal(high.length, 4);
  assert.ok(low.at(-1).highHz < high[0].lowHz);
  assert.ok(low.every((band, i) => i === 0 || band.lowHz === low[i - 1].highHz));
});

test('frequency analysis generates and saves four mirrored or eight independent assignments', async () => {
  const f = measurements();
  const frames = Math.ceil(f.energy.length / 4);
  const bands = Array.from({ length: 8 }, (_, i) => ({
    lowHz: 80 + i * 130,
    highHz: 80 + (i + 1) * 130,
    hits: Array.from({ length: frames }, (_, frame) => frame % 100 === i * 11 + 2 ? 1 : 0),
    level: Array(frames).fill(0),
  }));
  for (const mirror of [true, false]) {
    const frequencyBands = mirror ? bands.slice(0, 4) : bands;
    const soundGroups = (mirror ? ['drums', 'bass', 'voice', 'bright'] : ['drums', 'bass', 'voice', 'bright', 'snare', 'pluck', 'warm', 'high']).join(',');
    const post = (payload) => worker.fetch(new Request(
      `https://app.test/api/generate?mirrorChannels=${mirror}&soundGroups=${soundGroups}&autoSoundGroups=true`,
      { method: 'POST', body: JSON.stringify({ ...f, frequencyBands: payload }) },
    ), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
    const response = await post(frequencyBands);
    assert.equal(response.status, 200);
    const { generation, program } = await response.json();
    assert.equal(generation.algorithm, 'adaptive-frequency-v1');
    assert.deepEqual(program.analysis.frequencyRanges, frequencyBands.map(({ lowHz, highHz }) => ({ lowHz, highHz, trigger: 'hits' })));
    assert.equal(new Set(program.channels.map((pulses) => JSON.stringify(pulses))).size, frequencyBands.length);
    assert.equal((await post([{ ...bands[0], level: [] }])).status, 400);
  }
});

test('attack-to-sustain changes the pulse shape without changing the fitted band', async () => {
  const f = measurements();
  const frequencyBands = [{
    lowHz: 80,
    highHz: 430,
    hits: Array.from({ length: Math.ceil(f.energy.length / 4) }, (_, i) => i % 80 === 8 ? 1 : 0),
    level: Array.from({ length: Math.ceil(f.energy.length / 4) }, (_, i) => i % 80 >= 8 && i % 80 < 44 ? 1 : 0),
  }];
  const post = (frequencyResponse) => worker.fetch(new Request(
    `https://app.test/api/generate?soundGroups=drums,bass,voice,bright&autoSoundGroups=true&frequencyResponse=${frequencyResponse}`,
    { method: 'POST', body: JSON.stringify({ ...f, frequencyBands }) },
  ), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  assert.equal((await post(1.1)).status, 400);
  const attack = (await (await post(0)).json()).program;
  const sustain = (await (await post(1)).json()).program;
  assert.equal(attack.analysis.frequencyResponse, 0);
  assert.equal(sustain.analysis.frequencyResponse, 1);
  assert.deepEqual(attack.analysis.frequencyRanges[0], { lowHz: 80, highHz: 430, trigger: 'hits' });
  assert.deepEqual(sustain.analysis.frequencyRanges[0], { lowHz: 80, highHz: 430, trigger: 'sustained' });
  assert.ok(attack.channels[0].every((pulse) => pulse.durationMs === 250));
  assert.ok(sustain.channels[0].some((pulse) => pulse.durationMs > 1000));
});

test('frequency Follow presets favor swells, voice-like phrases, or rhythmic attacks', async () => {
  const f = measurements();
  const leadAt = (frame) => frame % 80 >= 31 && frame % 80 < 59 ? 1 : 0;
  const band = (lowHz, highHz, offset, level) => ({
    lowHz, highHz,
    hits: Array.from({ length: Math.ceil(f.energy.length / 4) }, (_, i) => i % 80 === offset ? 1 : 0),
    level: Array.from({ length: Math.ceil(f.energy.length / 4) }, (_, i) => level(i)),
  });
  const frequencyBands = [
    band(75, 320, 10, (i) => i % 80 >= 8 && i % 80 < 29 ? 1 : 0),
    band(320, 1800, 32, leadAt),
  ];
  const payload = { ...f, frequencyBands, leadPresence: f.energy.map((_, i) => leadAt(Math.floor(i / 4))) };
  const post = (profile, response = .5) => worker.fetch(new Request(
    `https://app.test/api/generate?soundGroups=drums,bass,voice,bright&autoSoundGroups=true&frequencyFollow=${profile}&frequencyResponse=${response}`,
    { method: 'POST', body: JSON.stringify(payload) },
  ), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  assert.equal((await post('unknown')).status, 400);
  const programs = {};
  for (const profile of ['swells', 'lead', 'rhythm']) {
    const response = await post(profile);
    assert.equal(response.status, 200);
    programs[profile] = (await response.json()).program;
    assert.equal(programs[profile].analysis.frequencyFollow, profile);
    assert.equal(programs[profile].analysis.frequencyResponse, .5);
  }
  assert.equal(programs.swells.analysis.frequencyRanges[0].trigger, 'sustained');
  assert.equal(programs.rhythm.analysis.frequencyRanges[0].trigger, 'hits');
  assert.equal(programs.lead.analysis.frequencyRanges.find((band) => band?.lowHz === 320)?.trigger, 'sustained');
  const rhythmWithHolds = (await (await post('rhythm', 1)).json()).program;
  assert.equal(rhythmWithHolds.analysis.frequencyRanges[0].trigger, 'sustained');
});

test('pitched cues find changing notes over a louder low accompaniment and ignore a held tone', () => {
  const sampleRate = 22050, duration = 5, length = duration * sampleRate;
  const notes = [[.3, 620], [.64, 785], [.98, 705], [1.33, 880], [1.67, 665], [2.02, 990], [2.45, 565]];
  const samples = Float32Array.from({ length }, (_, i) => {
    const time = i / sampleRate;
    const note = notes.findLast(([start]) => time >= start);
    const backing = .45 * Math.sin(2 * Math.PI * 80 * time);
    if (!note) return backing;
    const [start, pitch] = note;
    const elapsed = time - start;
    const envelope = Math.min(1, elapsed / .02) * (start === 2.45 ? 1 : Math.exp(-elapsed * 4));
    const phase = 2 * Math.PI * pitch * elapsed + .7 * Math.sin(2 * Math.PI * 5 * elapsed);
    return backing + .17 * envelope * (Math.sin(phase) + .24 * Math.sin(2 * phase) + .14 * Math.sin(2.75 * phase));
  });
  const sources = ['piano', 'celesta', 'violin', 'melody'];
  const features = analyzeAudio(
    { duration, sampleRate, length, numberOfChannels: 1, getChannelData: () => samples },
    { pitchedSources: sources },
  );
  for (const source of sources) {
    const events = features[`${source}Notes`].flatMap((strength, frame) => strength >= .022 ? [frame * features.hopMs] : []);
    assert.ok(notes.every(([start]) => events.some((event) => Math.abs(event - start * 1000) < 85)), `${source}: ${events.join(', ')}`);
    assert.ok(events.every((event) => event < 2600), `${source} retriggered during the held note`);
  }
  const { program } = generateFromFeatures(features, 250, true, { soundGroups: Array(4).fill('celesta') });
  const playedNotes = program.channels.slice(0, 4).flatMap((channel) => channel.map((pulse) => pulse.startMs));
  assert.ok(notes.every(([start]) => playedNotes.some((event) => Math.abs(event - start * 1000) < 85)));
  assert.ok(program.channels.slice(0, 4).every((channel) => channel.length));
  for (const [index, channel] of program.channels.entries()) {
    assert.deepEqual(channel, program.channels[7 - index]);
    assert.ok(channel.slice(1).every((pulse, i) => pulse.startMs - channel[i].startMs - channel[i].durationMs >= 250));
  }
});

test('pitched cues reserve a free light for the stronger note when two notes conflict', () => {
  const f = measurements();
  f.pianoNotes = f.onset.map((_, i) => i === 25 ? .2 : i === 43 ? 1 : 0);
  const { program } = generateFromFeatures(f, 250, true, { soundGroups: ['piano', 'drums', 'drums', 'drums'] });
  assert.deepEqual(program.channels[0].map(({ startMs }) => startMs), [Math.round(43 * f.hopMs)]);
});

test('manual instrument and sound groups honor Attack to Sustain and save the slider with the show', async () => {
  const f = measurements();
  f.celestaNotes = f.onset.map((_, i) => i % 100 === 16 ? 1 : 0);
  f.bassBody = f.onset.map(() => .7);
  const post = (frequencyResponse) => worker.fetch(new Request(
    `https://app.test/api/generate?soundGroups=celesta,bass,drums,bright&frequencyResponse=${frequencyResponse}`,
    { method: 'POST', body: JSON.stringify(f) },
  ), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  const attackResponse = await post(0);
  const sustainResponse = await post(1);
  assert.equal(attackResponse.status, 200);
  assert.equal(sustainResponse.status, 200);
  const attack = (await attackResponse.json()).program;
  const sustain = (await sustainResponse.json()).program;
  assert.equal(attack.analysis.frequencyResponse, 0);
  assert.equal(sustain.analysis.frequencyResponse, 1);
  assert.ok(attack.channels[0].length > 0 && sustain.channels[0].length > 0);
  assert.ok(attack.channels[0].every((pulse) => pulse.durationMs === 250));
  assert.ok(sustain.channels[0].some((pulse) => pulse.durationMs > 500));
  assert.equal(attack.channels[1].length, 1, 'continuous bass should not retrigger during a hold');
  assert.equal(attack.channels[1][0].durationMs, 250);
  assert.ok(sustain.channels[1][0].durationMs > 1000);
  assert.ok(sustain.channels[2][0].durationMs > attack.channels[2][0].durationMs);
});

test('automatic instrument drafts fill four or eight editable slots and preserve the response slider', async () => {
  const sampleRate = 22050, duration = 8, length = sampleRate * duration;
  const pitches = [660, 610, 860, 750, 920, 540, 710, 660];
  const samples = Float32Array.from({ length }, (_, i) => {
    const time = i / sampleRate;
    const elapsed = time % 1 - .18;
    if (elapsed < 0 || elapsed > .65) return 0;
    const phase = 2 * Math.PI * pitches[Math.floor(time)] * elapsed;
    const amplitude = Math.min(1, elapsed / .02) * Math.min(1, (.65 - elapsed) / .05) * Math.exp(-elapsed * 9);
    return .25 * amplitude * (Math.sin(phase) + .55 * Math.sin(2.75 * phase) + .22 * Math.sin(4.1 * phase));
  });
  const features = analyzeAudio(
    { duration, sampleRate, length, numberOfChannels: 1, getChannelData: () => samples },
    { soundGroups: true, pitchedSources: ['piano', 'celesta', 'violin', 'melody'], estimateInstruments: true },
  );
  const post = (soundGroups, mirror, auto, response = 0) => worker.fetch(new Request(
    `https://app.test/api/generate?mirrorChannels=${mirror}&soundGroups=${soundGroups.join(',')}&frequencyResponse=${response}${auto ? '&autoAssignInstruments=true' : ''}`,
    { method: 'POST', body: JSON.stringify(features) },
  ), { INTRASTACK_DEV_ACTOR: 'test@example.com' });
  for (const mirror of [true, false]) {
    const count = mirror ? 4 : 8;
    const response = await post(Array(count).fill('drums'), mirror, true);
    assert.equal(response.status, 200);
    const { program } = await response.json();
    assert.deepEqual(program.analysis.soundGroups, ['celesta', ...Array(count - 1).fill('off')]);
    assert.equal(program.analysis.frequencyResponse, 0);
    assert.ok(program.channels[0].every(({ durationMs }) => durationMs === 250));
    assert.equal(program.channels.at(-1).length, mirror ? program.channels[0].length : 0);
    const edited = ['melody', ...program.analysis.soundGroups.slice(1)];
    const editedResponse = await post(edited, mirror, false, 1);
    assert.equal(editedResponse.status, 200);
    const editedProgram = (await editedResponse.json()).program;
    assert.deepEqual(editedProgram.analysis.soundGroups, edited);
    assert.ok(editedProgram.channels[0].some(({ durationMs }) => durationMs > 500));
  }
});

test('browser generation forwards the selected mirror mode to the API',async()=>{
  const source=fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const requested=[];
  const state={performanceMirrored:false,token:1};
  const context=vm.createContext({state,setStatus(){},requestAnimationFrame:fn=>fn(),analyzeAudio:()=>measurements(),
    AudioContext:class{async decodeAudioData(){return {};}async close(){}},
    fetch:async url=>{requested.push(url);return {ok:true,json:async()=>({program:{}})};},
  });
  vm.runInContext(source.slice(source.indexOf('async function generateAudioProgram('),source.indexOf('async function regenerateShow(')),context);
  await vm.runInContext('generateAudioProgram(new ArrayBuffer(0),1,250)',context);
  state.performanceMirrored=true;
  await vm.runInContext('generateAudioProgram(new ArrayBuffer(0),1,500)',context);
  assert.deepEqual(requested,['/api/generate?stepMs=250&mirrorChannels=false&smoothness=0.5&follow=0','/api/generate?stepMs=500&mirrorChannels=true&smoothness=0.5&follow=0']);
});

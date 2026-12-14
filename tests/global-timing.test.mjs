import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import worker, { intrastackAutomations } from '../worker.mjs';

const migrations = new URL('../migrations/', import.meta.url);
const globalMigration = fs.readFileSync(new URL('0008_global_light_timing.sql', migrations), 'utf8');
const timing = { audioDelayMs: 700, turnOnLagMs: [0, 400, 0, 0, 0, 0, 0, 0] };

function database({ customized = false } = {}) {
  const sql = new DatabaseSync(':memory:');
  for (const file of fs.readdirSync(migrations).filter(f => f.endsWith('.sql') && f < '0008').sort()) {
    sql.exec(fs.readFileSync(new URL(file, migrations), 'utf8'));
  }
  const insert = sql.prepare(`INSERT INTO shows
    (id, owner_user_id, title, artist, duration_ms, audio_key, audio_bytes, program_json, peaks_json,
     music_offset_ms, lights_offset_ms, channel_offsets_json, updated_at)
    VALUES (?, 'usr_local', ?, 'Artist', 5000, 'audio', 3, ?, '[]', ?, ?, ?, ?)`);
  for (const [id, music, lights, channels, date] of [
    ['a', 750, 0, Array(8).fill(0), '2026-01-01'],
    ['b', 0, 600, Array(8).fill(0), '2026-02-01'],
    ['c', 0, 0, [0, -150, 0, 0, 0, 0, 0, 0], '2026-03-01'],
    ['d', 0, 0, Array(8).fill(0), '2026-04-01'],
  ]) {
    insert.run(id, id, JSON.stringify({version:1, channels:Array.from({length:8}, () => [])}),
      customized ? music : 0, customized ? lights : 0, JSON.stringify(customized ? channels : Array(8).fill(0)), date);
  }
  sql.exec(globalMigration);
  for (const file of fs.readdirSync(migrations).filter(f => f.endsWith('.sql') && f > '0008_global_light_timing.sql').sort()) {
    sql.exec(fs.readFileSync(new URL(file, migrations), 'utf8'));
  }
  const DB = { prepare(query) {
    const stmt = sql.prepare(query);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return stmt.get(...args) ?? null; },
      async all() { return { results: stmt.all(...args) }; },
      async run() { return {success:true, meta:stmt.run(...args)}; },
    };
  }};
  return { sql, env: { DB, INTRASTACK_DEV_ACTOR:'test@example.com' } };
}
const request = (path, method = 'GET', body) => new Request(`https://app.test/api/${path}`, {
  method, ...(body ? {headers:{'content-type':'application/json'}, body:JSON.stringify(body)} : {}),
});
const setTiming = env => worker.fetch(request('lights/timing', 'PUT', timing), env);

for (const action of ['on', 'off']) {
  test(`all ${action} button and automation stop playback, hold all outlets, and audit the action`, async () => {
    const {sql, env} = database();
    try {
      sql.exec("INSERT INTO queue_entries (id,show_id,position,status) VALUES ('q1','a',1,'playing'), ('q2','b',2,'queued')");
      const sessions = [];
      env.INTRASTACK_LOCAL_API = {async fetch(req) {
        if (req.method === 'GET') return Response.json({autoShuffleEnabled:true, running:false});
        const body = await req.json(); sessions.push(body);
        return Response.json({ok:true, manualChannels:body.channels});
      }};
      const result = await worker.fetch(request('lights/all', 'POST', {action}), env);
      assert.equal(result.status, 200);
      assert.deepEqual((await result.json()).manualChannels, Array(8).fill(action === 'on'));
      assert.deepEqual(sessions[0], {action:'manual', channels:Array(8).fill(action === 'on'), playAudio:false});
      assert.equal(sql.prepare("SELECT hard_stopped FROM playback_control").get().hard_stopped, 1);
      assert.equal(sql.prepare("SELECT status FROM queue_entries WHERE id = 'q1'").get().status, 'done');
      assert.equal(sql.prepare("SELECT status FROM queue_entries WHERE id = 'q2'").get().status, 'queued');
      await worker.fetch(request('lights/health'), env);
      assert.equal(sessions.length, 1, 'health polling must not restart queued songs or shuffle');
      const automation = intrastackAutomations.automations.find(a => a.name === `all_${action}`);
      assert.deepEqual(automation.triggers, ['manual', 'cron']);
      const automated = await automation.handler({env, request:request('automation', 'POST', {}), runId:'run-1'});
      assert.equal(automated.ok, true);
      assert.deepEqual(sessions[1], sessions[0]);
      const audits = sql.prepare("SELECT * FROM audit_events WHERE action = ?").all(`lights.all_${action}`);
      assert.equal(audits.length, 2);
      assert.ok(JSON.stringify(audits).includes('run-1'));
    } finally { sql.close(); }
  });
}

test('bulk light actions reject invalid input, unauthorized users, and offline players without recording success', async () => {
  const {sql, env} = database();
  try {
    const invalid = await worker.fetch(request('lights/all', 'POST', {action:'toggle'}), env);
    assert.equal(invalid.status, 400);
    const anonymous = await worker.fetch(request('lights/all', 'POST', {action:'on'}), {DB:env.DB});
    assert.equal(anonymous.status, 401);
    const member = request('lights/all', 'POST', {action:'on'});
    member.headers.set('X-Intrastack-User-Id', 'usr_member');
    member.headers.set('X-Intrastack-User-Email', 'member@example.com');
    assert.equal((await worker.fetch(member, {DB:env.DB})).status, 403);
    await assert.rejects(intrastackAutomations.automations[0].handler({env:{DB:env.DB}, request:member, runId:'denied'}), /Only admins/);
    env.INTRASTACK_LOCAL_API = {async fetch() { return Response.json({error:'Player offline'}, {status:503}); }};
    const failed = await worker.fetch(request('lights/all', 'POST', {action:'off'}), env);
    assert.equal(failed.ok, false);
    assert.equal((await failed.json()).error, 'Player offline');
    await assert.rejects(intrastackAutomations.automations[1].handler({env, request:request('automation'), runId:'failed'}), /Player offline/);
    assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action LIKE 'lights.all_%'").get().n, 0);
    assert.equal(sql.prepare("SELECT hard_stopped FROM playback_control").get().hard_stopped, 0);
  } finally { sql.close(); }
});

test('sync tests use saved timing and physical outlet mapping and prevent idle restart', async () => {
  const {sql, env} = database();
  try {
    await setTiming(env);
    const channelMap = [2, 0, 1, 3, 4, 5, 6, 7];
    await worker.fetch(request('lights/timing', 'PUT', {channelMap}), env);
    const sessions = [];
    env.INTRASTACK_LOCAL_API = {async fetch(req) {
      sessions.push(await req.json());
      return Response.json({ok:true, running:true, syncTestDurationMs:2000});
    }};
    const response = await worker.fetch(request('lights/session', 'POST', {action:'sync_test', channel:1, musicOffsetMs:999}), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).syncTestDurationMs, 2000);
    assert.deepEqual(sessions[0].channels, [true, false, false, false, false, false, false, false]);
    assert.equal(sessions[0].audioDelayMs, timing.audioDelayMs);
    assert.equal(sessions[0].turnOnLagMs[0], 400);
    assert.equal(sql.prepare('SELECT hard_stopped FROM playback_control').get().hard_stopped, 1);
    for (const channel of [-1, 8, 0.5, '1', null]) {
      assert.equal((await worker.fetch(request('lights/session', 'POST', {action:'sync_test', channel}), env)).status, 400);
    }
    assert.equal(sessions.length, 1);
  } finally { sql.close(); }
});

test('migration preserves the latest nonzero calibration, including individual light warm-up', () => {
  const {sql} = database({customized:true});
  const saved = sql.prepare('SELECT * FROM light_timing').get();
  assert.equal(saved.music_offset_ms, 0);
  assert.equal(saved.lights_offset_ms, 0);
  assert.deepEqual(JSON.parse(saved.channel_offsets_json), [0,-150,0,0,0,0,0,0]);
  assert.equal(saved.audio_delay_ms, 0);
  assert.deepEqual(JSON.parse(saved.turn_on_lag_json), [0,150,0,0,0,0,0,0]);
  sql.close();
});

test('global timing persists, is audited, and validates before writing', async () => {
  const {sql, env} = database();
  assert.equal((await setTiming(env)).status, 200);
  assert.deepEqual((await (await worker.fetch(request('lights/timing'), env)).json()).timing, { ...timing, channelMap: [0, 1, 2, 3, 4, 5, 6, 7] });
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE entity = 'light_timing'").get().n, 1);
  for (const invalid of [{...timing, audioDelayMs:2001}, {...timing, turnOnLagMs:[0]}, {...timing, turnOnLagMs:Array(8).fill(-1)}]) {
    assert.equal((await worker.fetch(request('lights/timing', 'PUT', invalid), env)).status, 400);
  }
  assert.deepEqual((await (await worker.fetch(request('lights/timing'), env)).json()).timing, { ...timing, channelMap: [0, 1, 2, 3, 4, 5, 6, 7] });
  assert.equal((await worker.fetch(request('lights/timing'), {DB:env.DB})).status, 401);
  const member = request('lights/timing', 'PUT', timing);
  member.headers.set('X-Intrastack-User-Id','usr_member');
  member.headers.set('X-Intrastack-User-Email','member@example.com');
  assert.equal((await worker.fetch(member, {DB:env.DB})).status, 403);
  sql.close();
});

test('saving and opening songs cannot override global timing', async () => {
  const {sql, env} = database({customized:true});
  await setTiming(env);
  const saved = await worker.fetch(request('shows/a', 'PATCH', {title:'Updated', musicOffsetMs:-999, channelOffsetsMs:Array(8).fill(999)}), env);
  assert.equal(saved.status, 200);
  for (const id of ['a','b']) {
    const show = (await (await worker.fetch(request(`shows/${id}`), env)).json()).show;
    assert.equal(show.musicOffsetMs, undefined);
    assert.equal(show.channelOffsetsMs, undefined);
  }
  assert.equal(sql.prepare("SELECT music_offset_ms FROM shows WHERE id = 'a'").get().music_offset_ms,750);
  assert.deepEqual((await (await worker.fetch(request('lights/timing'), env)).json()).timing, { ...timing, channelMap: [0, 1, 2, 3, 4, 5, 6, 7] });
  sql.close();
});

test('house playback overrides client and playlist timing with saved global timing', async () => {
  const {sql, env} = database();
  await setTiming(env);
  let sent;
  env.INTRASTACK_LOCAL_API = { async fetch(req) { sent = await req.json(); return Response.json({ok:true}); } };
  for (const action of ['play','seek']) {
    const response = await worker.fetch(request('lights/session','POST',{
      action, playAudio:false, musicOffsetMs:1999, lightsOffsetMs:999,
      playlist:[{showId:'a',musicOffsetMs:300},{showId:'b',lightsOffsetMs:400}],
    }),env);
    assert.equal(response.status,200);
    for (const item of [sent,...sent.playlist]) {
      for (const key of Object.keys(timing)) assert.deepEqual(item[key],timing[key]);
    }
  }
  sql.close();
});

test('queue sends the same saved calibration for every song', async () => {
  const {sql, env} = database({customized:true});
  await setTiming(env);
  sql.exec("INSERT INTO queue_entries (id,show_id,position,status) VALUES ('q1','a',1,'queued'), ('q2','b',2,'queued')");
  let sent;
  env.INTRASTACK_LOCAL_API = {async fetch(req) {
    if (req.method === 'GET') return Response.json({ready:true,bytes:3});
    sent = await req.json();
    return Response.json({ok:true});
  }};
  const response = await worker.fetch(request('queue/q1/play','POST',{}),env);
  assert.equal(response.status,200,JSON.stringify(await response.json()));
  assert.equal(sent.playlist.length,2);
  for (const item of sent.playlist) for (const key of Object.keys(timing)) assert.deepEqual(item[key],timing[key]);
  sql.close();
});

test('resetting the editor preserves browser calibration', () => {
  const source = fs.readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
  const state = {...timing, turnOnLagMs:[...timing.turnOnLagMs], token:0};
  const context = vm.createContext({state,stopAudio(){},stopPerformance(){},emptyProgram(){return {channels:[]};},
    audio:{removeAttribute(){},load(){}},els:{title:{},artist:{},feedback:{},editor:{},dropzone:{}},
    writeOffsetInputs(){},writeGenerationInputs(){},syncControls(){},setStatus(){},renderOffsets(){},renderLibrary(){},paint(){}});
  vm.runInContext(source.slice(source.indexOf('function resetEditor('),source.indexOf('function paint(')), context);
  vm.runInContext('resetEditor()',context);
  for (const key of Object.keys(timing)) assert.deepEqual(state[key],timing[key]);
});

test('outlet map swaps show channels onto physical outlets and back', async () => {
  const {sql, env} = database();
  const channelMap = [4, 1, 2, 3, 0, 5, 6, 7];
  const offsets = [10, 20, 30, 40, 50, 60, 70, 80];
  const pulse = [{ startMs: 0, durationMs: 100 }];
  const saved = await worker.fetch(request('lights/timing', 'PUT', {
    ...timing, turnOnLagMs: offsets, channelMap,
  }), env);
  assert.equal(saved.status, 200);
  assert.deepEqual((await saved.json()).timing, { ...timing, turnOnLagMs: offsets, channelMap });
  for (const invalid of [[4, 4, 2, 3, 0, 5, 6, 7], [0, 1, 2], [0, 1, 2, 3, 0, 5, 6, 8]]) {
    assert.equal((await worker.fetch(request('lights/timing', 'PUT', { channelMap: invalid }), env)).status, 400);
  }
  assert.deepEqual((await (await worker.fetch(request('lights/timing'), env)).json()).timing.channelMap, channelMap);
  const mapOnly = await worker.fetch(request('lights/timing', 'PUT', {
    channelMap: [0, 1, 2, 3, 4, 5, 6, 7],
  }), env);
  assert.equal(mapOnly.status, 200);
  assert.deepEqual((await mapOnly.json()).timing.turnOnLagMs, offsets);
  assert.equal((await worker.fetch(request('lights/timing', 'PUT', { ...timing, turnOnLagMs: offsets, channelMap }), env)).status, 200);

  sql.prepare('UPDATE shows SET program_json = ? WHERE id = ?').run(
    JSON.stringify({ version: 1, channels: [pulse, [], [], [], [], [], [], []] }), 'a');
  const physical = [false, false, false, false, true, false, false, false];
  let sent;
  env.INTRASTACK_LOCAL_API = { async fetch(req) {
    if (req.method === 'GET') return Response.json({ ready: true, bytes: 3, playlistActive: true, manualChannels: physical });
    sent = await req.json();
    return Response.json({ ok: true, manualChannels: sent.channels || physical });
  }};
  const manual = await worker.fetch(request('lights/session', 'POST', {
    action: 'manual', playAudio: false, channels: [true, false, false, false, false, false, false, false],
  }), env);
  const manualBody = await manual.json();
  assert.equal(manual.status, 200);
  assert.deepEqual(sent.channels, physical);
  assert.deepEqual(manualBody.manualChannels, [true, false, false, false, false, false, false, false]);

  const play = await worker.fetch(request('lights/session', 'POST', {
    action: 'play', playAudio: false,
    program: { version: 1, channels: [pulse, [], [], [], [], [], [], []] },
    turnOnLagMs: Array(8).fill(1),
  }), env);
  assert.equal(play.status, 200);
  assert.deepEqual(sent.turnOnLagMs, [50, 20, 30, 40, 10, 60, 70, 80]);
  assert.deepEqual(sent.program.channels[4], pulse);
  assert.deepEqual(sent.program.channels[0], []);
  assert.equal(sent.channelMap, undefined);

  sql.exec("INSERT INTO queue_entries (id,show_id,position,status) VALUES ('q1','a',1,'queued')");
  const queued = await worker.fetch(request('queue/q1/play', 'POST', {}), env);
  assert.equal(queued.status, 200, JSON.stringify(await queued.json()));
  assert.deepEqual(sent.playlist[0].turnOnLagMs, [50, 20, 30, 40, 10, 60, 70, 80]);
  assert.deepEqual(sent.playlist[0].program.channels[4], pulse);
  assert.deepEqual(sent.playlist[0].program.channels[0], []);
  assert.equal(sent.playlist[0].channelMap, undefined);

  const health = await worker.fetch(request('lights/health'), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).manualChannels[0], true);
  sql.close();
});


test('auto-shuffle defaults on, persists globally, and requires an admin', async () => {
  const {sql, env} = database();
  const queue = await (await worker.fetch(request('queue'), env)).json();
  assert.equal(queue.autoShuffleEnabled, true);
  assert.equal((await worker.fetch(request('playback/auto-shuffle', 'PUT', {enabled:false}), {DB:env.DB})).status, 401);
  const member = request('playback/auto-shuffle', 'PUT', {enabled:false});
  member.headers.set('X-Intrastack-User-Id', 'usr_member');
  member.headers.set('X-Intrastack-User-Email', 'member@example.com');
  assert.equal((await worker.fetch(member, {DB:env.DB})).status, 403);
  assert.equal((await worker.fetch(request('playback/auto-shuffle', 'PUT', {enabled:'false'}), env)).status, 400);
  const sessions = [];
  env.INTRASTACK_LOCAL_API = {async fetch(req) {
    if (req.method === 'GET') return Response.json({autoShuffleEnabled:false});
    const body = await req.json(); sessions.push(body);
    return Response.json({ok:true, autoShuffleEnabled:false, manualChannels:Array(8).fill(true)});
  }};
  const result = await worker.fetch(request('playback/auto-shuffle', 'PUT', {enabled:false}), env);
  assert.equal(result.status, 200, JSON.stringify(await result.json()));
  assert.equal((await (await worker.fetch(request('queue'), env)).json()).autoShuffleEnabled, false);
  await worker.fetch(request('lights/health'), env);
  assert.deepEqual(sessions.map(s => s.action), ['playback_mode'], 'idle health never starts library shuffle while disabled');
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'playback.auto_shuffle'").get().n, 1);
  sql.close();
});

test('disabled shuffle still starts queued requests and restores the mode after laptop restart', async () => {
  const {sql, env} = database();
  sql.exec("UPDATE playback_control SET auto_shuffle_enabled = 0; INSERT INTO queue_entries (id,show_id,position,status) VALUES ('q1','a',1,'queued'), ('q2','b',2,'queued')");
  let localMode = true;
  const sessions = [];
  env.INTRASTACK_LOCAL_API = {async fetch(req) {
    if (req.method === 'GET') return Response.json({ready:true,bytes:3,autoShuffleEnabled:localMode});
    const body = await req.json(); sessions.push(body);
    localMode = body.autoShuffleEnabled;
    return Response.json({ok:true, autoShuffleEnabled:localMode});
  }};
  assert.equal((await worker.fetch(request('lights/health'), env)).status, 200);
  assert.equal(sessions[0].action, 'playback_mode');
  const play = sessions.find(s => s.action === 'play');
  assert.equal(play.autoShuffleEnabled, false);
  assert.deepEqual(play.playlist.map(item => item.queueEntryId), ['q1','q2']);
  sql.close();
});

test('enabling auto-shuffle resumes the library when the queue is empty', async () => {
  const {sql, env} = database();
  sql.exec('UPDATE playback_control SET auto_shuffle_enabled = 0');
  const sessions = [];
  env.INTRASTACK_LOCAL_API = {async fetch(req) {
    if (req.method === 'GET') return Response.json({ready:true,bytes:3});
    const body = await req.json(); sessions.push(body);
    return Response.json({ok:true, autoShuffleEnabled:true});
  }};
  const result = await worker.fetch(request('playback/auto-shuffle', 'PUT', {enabled:true}), env);
  assert.equal(result.status, 200);
  assert.ok(sessions.some(s => s.action === 'play' && s.playlist.length === 4));
  assert.equal((await (await worker.fetch(request('queue'), env)).json()).autoShuffleEnabled, true);
  sql.close();
});


test('saving a show rewrites its pulses for dwell and round-trips the setting', async () => {
  const {sql, env} = database();
  try {
    const program = { version: 1, channels: [
      [{ startMs: 1000, durationMs: 10 }, { startMs: 1200, durationMs: 20 }, { startMs: 2000, durationMs: 600 }],
      [], [], [], [], [], [], [],
    ]};
    for (const invalid of [-1, 2001]) {
      assert.equal((await worker.fetch(request('shows/a', 'PATCH', { program, dwellMs: invalid }), env)).status, 400);
    }
    const saved = await worker.fetch(request('shows/a', 'PATCH', { program, dwellMs: 300 }), env);
    assert.equal(saved.status, 200, JSON.stringify(await saved.json()));
    const show = (await (await worker.fetch(request('shows/a'), env)).json()).show;
    assert.equal(show.dwellMs, 300);
    assert.deepEqual(show.program.channels[0], [
      { startMs: 1000, durationMs: 500 },
      { startMs: 2000, durationMs: 600 },
    ]);
    assert.equal(show.program.channels[0][0].startMs, program.channels[0][0].startMs);
    const lowered = await worker.fetch(request('shows/a', 'PATCH', { dwellMs: 0 }), env);
    const after = await lowered.json();
    assert.equal(after.show.dwellMs, 0);
    assert.equal(after.show.program.channels[0][0].durationMs, 500);
    let sent;
    env.INTRASTACK_LOCAL_API = {async fetch(req) {
      if (req.method === 'GET') return Response.json({ready:true,bytes:3});
      sent = await req.json(); return Response.json({ok:true});
    }};
    await worker.fetch(request('lights/session', 'POST', { action: 'play', playAudio: false, program }), env);
    assert.deepEqual(sent.program.channels[0], program.channels[0]);
  } finally { sql.close(); }
});

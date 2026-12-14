import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { intrastackWebhooks } from '../worker.mjs';
import { hmacSha256Hex } from '../.intrastack/sdk.mjs';

function fixture() {
  const sql = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(new URL(file, dir), 'utf8'));
  sql.exec(`INSERT INTO shows (id, owner_user_id, title, artist, duration_ms, audio_key, audio_bytes, program_json, peaks_json)
    VALUES ('s1', 'usr_local', 'Carol', 'Singer', 10000, 'audio', 3, '{}', '[]');
    INSERT INTO queue_entries (id, show_id, position, queued_by_user_id, queued_by_email)
    VALUES ('q1', 's1', 1, 'usr_alice', 'alice@example.com'), ('q2', 's1', 2, NULL, NULL);`);
  const DB = { prepare(query) { const statement = sql.prepare(query); let args = []; return {
    bind(...values) { args = values; return this; },
    async first() { return statement.get(...args) || null; },
    async all() { return { results: statement.all(...args) }; },
    async run() { return { success: true, meta: statement.run(...args) }; },
  }; } };
  const env = { DB, INTRASTACK_DEV_ACTOR: 'admin@example.com', LAPTOP_WEBHOOK_SECRET: 'test-secret' };
  const history = params => worker.fetch(new Request(`https://app.test/api/play-history?${params}`), env);
  const event = async (overrides = {}) => {
    const payload = JSON.stringify({status: {running: true, playEvent: { id: 'event1', showId: 's1', startedAtMs: Date.now(), queueEntryId: 'q1', ...overrides }}});
    const req = new Request('https://app.test/__intrastack/webhooks/playback', {method:'POST', body:payload,
      headers:{'X-Lightshow-Signature': await hmacSha256Hex(env.LAPTOP_WEBHOOK_SECRET, payload)}});
    return intrastackWebhooks.webhooks[0].handler({request:req, env});
  };
  return {sql, env, history, event};
}

test('history is admin-only and invalid periods/cursors are rejected', async () => {
  const f = fixture();
  try {
    assert.equal((await worker.fetch(new Request('https://app.test/api/play-history'), {DB:f.env.DB})).status, 401);
    const request = new Request('https://app.test/api/play-history', {headers:{'X-Intrastack-User-Id':'usr_member', 'X-Intrastack-User-Email':'member@example.com'}});
    assert.equal((await worker.fetch(request, {DB:f.env.DB})).status, 403);
    for (const params of ['period=bad', 'until=bad', 'beforeTime=bad&beforeId=id', 'beforeId=id']) assert.equal((await f.history(params)).status, 400);
  } finally {f.sql.close();}
});

test('signed starts snapshot requester/song, deduplicate retries, and distinguish guest/shuffle/direct', async () => {
  const f = fixture();
  try {
    assert.equal((await f.event()).status, 200);
    assert.equal((await f.event()).status, 200);
    await f.event({id:'guest', queueEntryId:'q2'});
    await f.event({id:'shuffle', queueEntryId:null, automatic:true});
    await f.event({id:'direct', queueEntryId:null, automatic:false});
    f.sql.exec("DELETE FROM queue_entries; DELETE FROM shows;");
    const data = await (await f.history('period=all')).json();
    assert.equal(data.total, 4);
    assert.equal(data.entries.find(e => e.id === 'event1').user_email, 'alice@example.com');
    assert.equal(data.entries.find(e => e.id === 'event1').title, 'Carol');
    assert.deepEqual(data.songs.map(s => [s.plays,s.guests,s.users,s.automatic,s.direct]), [[4,1,1,1,1]]);
  } finally { f.sql.close(); }
});

test('period totals use actual starts and per-song filters; pagination keeps tied timestamps', async () => {
  const f = fixture();
  try {
    const end = new Date('2026-12-07T20:00:00.000Z');
    const insert = f.sql.prepare("INSERT INTO play_history (id,show_id,title,played_at,source) VALUES (?,?,'Carol',?,'guest')");
    for (let i=0; i<56; i++) insert.run(`id${String(i).padStart(3,'0')}`, 's1', end.toISOString());
    insert.run('old2','s2', new Date(+end - 2*86400000).toISOString());
    insert.run('old8','s2', new Date(+end - 8*86400000).toISOString());
    insert.run('old31','s2', new Date(+end - 31*86400000).toISOString());
    insert.run('future','s2', new Date(+end + 1).toISOString());
    const base = `until=${end.toISOString()}`;
    for (const [period,total] of [['24h',56],['week',57],['month',58],['all',59]]) {
      const data = await (await f.history(`${base}&period=${period}`)).json();
      assert.equal(data.total,total);
    }
    const first = await (await f.history(base)).json();
    assert.equal(first.entries.length,50);
    const second = await (await f.history(`${base}&beforeTime=${first.next.beforeTime}&beforeId=${first.next.beforeId}`)).json();
    assert.equal(second.entries.length,6);
    assert.equal(second.next,null);
    assert.equal(new Set([...first.entries,...second.entries].map(e=>e.id)).size,56);
    assert.equal((await (await f.history(`${base}&period=month&song=s2`)).json()).total,2);
  } finally {f.sql.close();}
});

test('delayed starts retain song/requester snapshots after queue and library deletion', async () => {
  const f = fixture();
  try {
    f.sql.exec('DELETE FROM queue_entries; DELETE FROM shows;');
    const response = await f.event({title:'Deleted carol',artist:'Singer',requester:{id:'usr_alice',email:'alice@example.com'}});
    assert.equal(response.status,200);
    const data = await (await f.history('period=all')).json();
    assert.equal(data.total,1);
    assert.equal(data.entries[0].title,'Deleted carol');
    assert.equal(data.entries[0].source,'user');
    assert.equal(data.entries[0].user_email,'alice@example.com');
  } finally {f.sql.close();}
});

test('one queue request counts once even when concurrent starts have different event IDs', async () => {
  const f = fixture();
  try {
    await Promise.all([f.event({id:'start-a'}),f.event({id:'start-b'}),f.event({id:'start-c'})]);
    assert.equal((await (await f.history('period=all')).json()).total,1);
    await f.event({id:'another-request',queueEntryId:'q2'});
    assert.equal((await (await f.history('period=all')).json()).total,2);
  } finally {f.sql.close();}
});

test('migration repairs repeated queue starts without merging separate requests or unqueued plays', () => {
  const sql = new DatabaseSync(':memory:');
  try {
    sql.exec(fs.readFileSync(new URL('../migrations/0004_queue.sql', import.meta.url),'utf8'));
    sql.exec(fs.readFileSync(new URL('../migrations/0015_play_history.sql', import.meta.url),'utf8'));
    const insert = sql.prepare("INSERT INTO play_history (id,show_id,title,played_at,queue_entry_id,source) VALUES (?,'s1','Carol',?,?,'user')");
    insert.run('first','2026-12-08T02:59:13.000Z','q1');
    insert.run('second','2026-12-08T02:59:13.000Z','q1');
    insert.run('third','2026-12-08T02:59:14.000Z','q1');
    insert.run('separate-request','2026-12-08T02:59:14.000Z','q2');
    insert.run('direct1','2026-12-08T02:59:14.000Z',null);
    insert.run('direct2','2026-12-08T02:59:14.000Z',null);
    sql.exec(fs.readFileSync(new URL('../migrations/0016_unique_queue_plays.sql', import.meta.url),'utf8'));
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM play_history').get().n,4);
    assert.deepEqual(sql.prepare('SELECT id FROM play_history_duplicate_archive ORDER BY id').all().map(r=>r.id),['second','third']);
    assert.equal(sql.prepare("SELECT id FROM play_history WHERE queue_entry_id='q1'").get().id,'first');
    assert.throws(()=>insert.run('late','2026-12-08T02:59:15.000Z','q1'),/UNIQUE/);
  } finally {sql.close();}
});

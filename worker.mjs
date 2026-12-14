import {
  IntrastackAiError,
  IntrastackAuditError,
  IntrastackObjectError,
  LocalApiError,
  createObject,
  defineAutomations,
  defineWebhooks,
  deleteObject,
  fetchLocalApi,
  getActorUser,
  hmacSha256Hex,
  listAppUsers,
  searchObjects,
  timingSafeEqual,
  updateObject,
  useAi,
  withAudit,
} from "./.intrastack/sdk.mjs";

const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const MAX_PULSES = 8000;
const MAX_PEAKS = 4000;
const MIN_PEAKS = 16;
const OFFSET_LIMIT = 2000;
const MAX_DURATION_MS = 20 * 60 * 1000;
const MAX_FEEDBACK = 2000;
const MAX_OPS = 30;
const CATALOG_LIMIT = 50;

export const intrastackAutomations = defineAutomations(
  ["on", "off"].map((action) => ({
    name: `all_${action}`,
    description: `Turn all lights ${action}. Stops music and holds the lights ${action} until playback starts again. Requires the laptop player online.`,
    scopes: ["app"],
    triggers: ["manual", "cron"],
    configSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler({ env, request, runId }) {
      if (!await isAdmin(env, actor(request, env))) {
        throw new Error("Only admins can control all lights.");
      }
      return setAllLights(request, env, action, runId);
    },
  })),
);

const showAccess = {
  scope: "owner",
  ownerColumn: "owner_user_id",
  writableColumns: [
    "id",
    "title",
    "artist",
    "duration_ms",
    "audio_key",
    "audio_bytes",
    "program_json",
    "peaks_json",
    "dwell_ms",
    "created_at",
    "updated_at",
  ],
};

const showUpdateAccess = {
  scope: "app",
  writableColumns: [
    "title",
    "artist",
    "duration_ms",
    "program_json",
    "peaks_json",
    "dwell_ms",
    "updated_at",
  ],
};

const showDeleteAccess = {
  scope: "app",
  writableColumns: [
    "id",
    "title",
    "artist",
    "duration_ms",
    "audio_key",
    "audio_bytes",
    "music_offset_ms",
    "lights_offset_ms",
    "channel_offsets_json",
    "program_json",
    "peaks_json",
    "created_at",
    "updated_at",
  ],
};

const queueAccess = {
  scope: "app",
  writableColumns: ["id", "show_id", "position", "status", "queued_by_user_id", "queued_by_email", "created_at"],
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/")) {
        return await handleApi(request, env, url);
      }
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Assets are not configured", { status: 500 });
    } catch (error) {
      return errorResponse(error);
    }
  },
};

async function handleApi(request, env, url) {
  if (url.pathname === "/api/session" && request.method === "GET") {
    return sessionInfo(request, env);
  }
  if (url.pathname === "/api/catalog" && request.method === "GET") {
    return listCatalog(request, env, url);
  }
  if (url.pathname === "/api/queue" && request.method === "GET") {
    return listQueue(env);
  }
  if (url.pathname === "/api/queue" && request.method === "POST") {
    return postQueue(request, env);
  }
  if (url.pathname === "/api/lights/health" && request.method === "GET") {
    return lightsHealth(env);
  }

  const audioMatch = url.pathname.match(/^\/api\/shows\/([^/]+)\/audio$/);
  if (audioMatch && (request.method === "GET" || request.method === "HEAD")) {
    const showId = decodeURIComponent(audioMatch[1]);
    if (await isShowCurrentlyPlaying(env, showId)) {
      return streamAudio(request, env, showId);
    }
  }

  const queueItem = url.pathname.match(/^\/api\/queue\/([^/]+)$/);
  if (queueItem) {
    const id = decodeURIComponent(queueItem[1]);
    if (request.method === "DELETE") return removeQueueEntry(request, env, id);
  }

  const queuePlay = url.pathname.match(/^\/api\/queue\/([^/]+)\/play$/);
  if (queuePlay && request.method === "POST") {
    return playQueueEntry(request, env, decodeURIComponent(queuePlay[1]));
  }

  const queueSkip = url.pathname.match(/^\/api\/queue\/([^/]+)\/skip$/);
  if (queueSkip && request.method === "POST") {
    return skipQueueEntry(request, env, decodeURIComponent(queueSkip[1]));
  }

  const queueComplete = url.pathname.match(/^\/api\/queue\/([^/]+)\/complete$/);
  if (queueComplete && request.method === "POST") {
    return completeQueueEntry(request, env, decodeURIComponent(queueComplete[1]));
  }

  const user = actor(request, env);
  if (!user) {
    return json({ error: "Sign in to continue." }, 401);
  }
  const admin = await isAdmin(env, user);
  if (!admin) {
    return json({ error: "Only admins can design Santa's Jukebox shows." }, 403);
  }

  if (url.pathname === "/api/play-history" && request.method === "GET") {
    return listPlayHistory(env, url);
  }

  if (url.pathname === "/api/playback/auto-shuffle" && request.method === "PUT") {
    return saveAutoShuffle(request, env);
  }

  if (url.pathname === "/api/lights/timing") {
    if (request.method === "GET") return json({ timing: await loadTiming(env) });
    if (request.method === "PUT") return saveTiming(request, env);
  }

  if (url.pathname === "/api/shows" && request.method === "GET") {
    return listShows(env);
  }
  if (url.pathname === "/api/shows" && request.method === "POST") {
    return createShow(request, env, user);
  }
  if (url.pathname === "/api/generate" && request.method === "POST") {
    return generateShow(request, env, url);
  }
  if (url.pathname === "/api/tweak" && request.method === "POST") {
    return tweakShow(request, env);
  }
  if (url.pathname === "/api/lights/session" && request.method === "POST") {
    return lightsSession(request, env);
  }
  if (url.pathname === "/api/lights/all" && request.method === "POST") {
    const { action } = await readJson(request);
    return json(await setAllLights(request, env, action));
  }

  if (audioMatch && (request.method === "GET" || request.method === "HEAD")) {
    return streamAudio(request, env, decodeURIComponent(audioMatch[1]));
  }

  const showMatch = url.pathname.match(/^\/api\/shows\/([^/]+)$/);
  if (showMatch) {
    const id = decodeURIComponent(showMatch[1]);
    if (request.method === "GET") return getShow(env, id);
    if (request.method === "PATCH") return patchShow(request, env, id);
    if (request.method === "DELETE") return removeShow(env, request, id);
  }

  return json({ error: "Not found" }, 404);
}

async function loadTiming(env) {
  const row = await env.DB.prepare("SELECT * FROM light_timing WHERE id = 'global'").first();
  if (!row) throw new Error("Light timing settings are missing. Apply database migrations.");
  return {
    audioDelayMs: readOffset(row.audio_delay_ms),
    turnOnLagMs: readTurnOnLags(row.turn_on_lag_json),
    channelMap: readChannelMap(row.channel_map_json),
  };
}

async function saveTiming(request, env) {
  const body = await readJson(request);
  const mapOnly = body.channelMap !== undefined
    && body.audioDelayMs === undefined
    && body.turnOnLagMs === undefined;
  if (mapOnly) {
    await updateObject(env, request, {
      access: {
        scope: "app",
        writableColumns: ["channel_map_json", "updated_at"],
      },
      table: "light_timing",
      type: "light_timing",
      id: "global",
      data: {
        channel_map_json: JSON.stringify(readChannelMap(body.channelMap)),
        updated_at: new Date().toISOString(),
      },
    });
    return json({ timing: await loadTiming(env) });
  }
  if (body.audioDelayMs === undefined || !Array.isArray(body.turnOnLagMs)) {
    return json({ error: "Set the audio delay and each light's turn-on lag." }, 400);
  }
  const savedTiming = await loadTiming(env);
  const channelMap = body.channelMap === undefined
    ? savedTiming.channelMap
    : readChannelMap(body.channelMap);
  await updateObject(env, request, {
    access: {
      scope: "app",
      writableColumns: ["audio_delay_ms", "turn_on_lag_json", "channel_map_json", "updated_at"],
    },
    table: "light_timing",
    type: "light_timing",
    id: "global",
    data: {
      audio_delay_ms: readOffset(body.audioDelayMs),
      turn_on_lag_json: JSON.stringify(readTurnOnLags(body.turnOnLagMs)),
      channel_map_json: JSON.stringify(channelMap),
      updated_at: new Date().toISOString(),
    },
  });
  return json({ timing: await loadTiming(env) });
}

async function sessionInfo(request, env) {
  const user = actor(request, env);
  if (!user) return json({ signedIn: false, admin: false, email: null });
  return json({
    signedIn: true,
    admin: await isAdmin(env, user),
    email: user.email || null,
  });
}

function actor(request, env) {
  try {
    const user = getActorUser(request, env);
    if (!user.id?.startsWith("usr_")) return null;
    return user;
  } catch (error) {
    if (error instanceof IntrastackAuditError) return null;
    throw error;
  }
}

function guestActor(request, env) {
  try {
    const user = getActorUser(request, env);
    if (user.id?.startsWith("usr_")) return user;
    return null;
  } catch (error) {
    if (error instanceof IntrastackAuditError) return null;
    throw error;
  }
}

async function isAdmin(env, user) {
  if (!user?.id?.startsWith("usr_")) return false;
  if (user.id.startsWith("usr_local")) return true;
  try {
    const users = await listAppUsers(env);
    const email = (user.email || "").toLowerCase();
    const row = users.find(
      (entry) =>
        (entry.userId && entry.userId === user.id) ||
        (entry.email && entry.email.toLowerCase() === email),
    );
    // Intrastack syncs the app creator as "owner"; invited managers are "admin".
    return row?.role === "owner" || row?.role === "admin";
  } catch {
    return false;
  }
}

function writeRequest(request) {
  const email = request.headers.get("X-Intrastack-User-Email")?.trim();
  if (email) return request;
  const headers = new Headers(request.headers);
  headers.set("X-Intrastack-User-Email", "guest");
  return new Request(request.url, { method: request.method, headers });
}

async function listCatalog(request, env, url) {
  const query = (url.searchParams.get("q") || "").trim();
  if (query) {
    const results = await searchObjects(env, request, {
      query,
      table: "shows",
      columns: ["id", "title", "artist", "duration_ms"],
      limit: CATALOG_LIMIT,
    });
    return json({
      songs: (results ?? []).map((row) => ({
        id: row.id,
        title: row.title,
        artist: row.artist || "",
        durationMs: row.duration_ms,
      })),
    });
  }

  const { results } = await env.DB.prepare(
    `SELECT id, title, artist, duration_ms
     FROM shows
     ORDER BY title COLLATE NOCASE ASC
     LIMIT ?`,
  )
    .bind(CATALOG_LIMIT)
    .all();
  return json({
    songs: (results ?? []).map((row) => ({
      id: row.id,
      title: row.title,
      artist: row.artist || "",
      durationMs: row.duration_ms,
    })),
  });
}

async function listQueue(env) {
  const { results } = await env.DB.prepare(
    `SELECT q.id, q.show_id, q.position, q.status, q.queued_by_user_id, q.created_at,
            s.title, s.artist, s.duration_ms
     FROM queue_entries q
     JOIN shows s ON s.id = q.show_id
     WHERE q.status IN ('queued', 'playing')
     ORDER BY
       CASE q.status WHEN 'playing' THEN 0 ELSE 1 END,
       q.position ASC`,
  ).all();
  return json({
    autoShuffleEnabled: await autoShuffleEnabled(env),
    entries: (results ?? []).map((row) => ({
      id: row.id,
      showId: row.show_id,
      title: row.title,
      artist: row.artist || "",
      durationMs: row.duration_ms,
      position: row.position,
      status: row.status,
      queuedByUserId: row.queued_by_user_id,
      createdAt: row.created_at,
    })),
  });
}

async function postQueue(request, env) {
  const body = await readJson(request);
  const showId = typeof body.showId === "string" ? body.showId.trim() : "";
  if (!showId) return json({ error: "Choose a song." }, 400);
  const playNext = Boolean(body.next);

  const show = await env.DB.prepare("SELECT id FROM shows WHERE id = ?").bind(showId).first();
  if (!show) return json({ error: "Song not found." }, 404);

  const user = guestActor(request, env);
  const admin = user ? await isAdmin(env, user) : false;
  if (playNext && !admin) {
    return json({ error: "Only admins can play a song next." }, 403);
  }
  return insertQueueEntry(request, env, showId, user, playNext);
}

async function insertQueueEntry(request, env, showId, user, playNext) {
  const write = writeRequest(request);
  const position = playNext ? await allocateNextPosition(env, write) : await allocateEndPosition(env);
  const now = new Date().toISOString();
  const row = await createObject(env, write, {
    access: queueAccess,
    table: "queue_entries",
    type: "queue_entry",
    data: {
      id: crypto.randomUUID(),
      show_id: showId,
      position,
      status: "queued",
      queued_by_user_id: user?.id?.startsWith("usr_") ? user.id : null,
      queued_by_email: user?.email || null,
      created_at: now,
    },
  });
  const show = await env.DB.prepare("SELECT id, title, artist, duration_ms FROM shows WHERE id = ?")
    .bind(showId)
    .first();
  await setHardStopped(env, false);
  await spliceOrContinuePlayback(env, write);
  return json(
    {
      entry: {
        id: row.id,
        showId: row.show_id,
        title: show?.title || "Song",
        artist: show?.artist || "",
        durationMs: show?.duration_ms || 0,
        position: row.position,
        status: row.status,
        queuedByUserId: row.queued_by_user_id,
        createdAt: row.created_at,
      },
    },
    201,
  );
}

async function allocateEndPosition(env) {
  const row = await env.DB.prepare(
    `SELECT COALESCE(MAX(position), 0) AS max_pos
     FROM queue_entries
     WHERE status IN ('queued', 'playing')`,
  ).first();
  return (row?.max_pos ?? 0) + 1;
}

async function allocateNextPosition(env, request) {
  const playing = await env.DB.prepare(
    `SELECT position FROM queue_entries
     WHERE status = 'playing'
     ORDER BY position ASC
     LIMIT 1`,
  ).first();
  if (playing) {
    const position = playing.position + 1;
    await shiftQueueFrom(env, request, position);
    return position;
  }

  const firstQueued = await env.DB.prepare(
    `SELECT MIN(position) AS min_pos
     FROM queue_entries
     WHERE status = 'queued'`,
  ).first();
  if (firstQueued?.min_pos != null) {
    const position = firstQueued.min_pos;
    await shiftQueueFrom(env, request, position);
    return position;
  }

  return allocateEndPosition(env);
}

async function shiftQueueFrom(env, request, position) {
  await withAudit(
    env,
    request,
    {
      action: "queue_entry.shift",
      entity: "queue_entry",
      details: { fromPosition: position },
    },
    async (db) => {
      await db
        .prepare(
          `UPDATE queue_entries
           SET position = position + 1
           WHERE status IN ('queued', 'playing') AND position >= ?`,
        )
        .bind(position)
        .run();
      return { ok: true };
    },
  );
}

async function removeQueueEntry(request, env, id) {
  const user = actor(request, env);
  if (!user || !(await isAdmin(env, user))) {
    return json({ error: "Only admins can edit the queue." }, 403);
  }
  const row = await env.DB.prepare("SELECT id, status FROM queue_entries WHERE id = ?")
    .bind(id)
    .first();
  if (!row) return json({ error: "Queue item not found." }, 404);
  if (row.status !== "queued" && row.status !== "playing") {
    return json({ error: "Only songs still in the queue can be removed." }, 400);
  }

  if (row.status === "playing") {
    try {
      const health = await fetchLocalApi(env, "/health", { method: "GET" });
      const status = await health.json().catch(() => ({}));
      if (
        health.ok &&
        status.playlistActive &&
        status.playlistQueueEntryId === id
      ) {
        const stop = await postLocalSession(env, { action: "stop" });
        if (!stop.response.ok) {
          return json(
            { error: stop.data.error || `Local player returned ${stop.response.status}` },
            stop.response.status,
          );
        }
      }
    } catch (error) {
      // Laptop offline — still clear the queue entry below.
      if (!(error instanceof LocalApiError)) throw error;
    }
  }

  await deleteObject(env, request, {
    access: queueAccess,
    table: "queue_entries",
    type: "queue_entry",
    id,
  });
  return json({ ok: true });
}

async function playQueueEntry(request, env, id) {
  const user = actor(request, env);
  if (!user || !(await isAdmin(env, user))) {
    return json({ error: "Only admins can run the queue." }, 403);
  }
  try {
    await setHardStopped(env, false);
    const result = await startQueuePlayback(env, id, request);
    if (!result.ok) {
      const body = { error: result.error };
      if (result.code) {
        body.ok = false;
        body.code = result.code;
      } else if (result.status >= 500) {
        body.ok = false;
      }
      return json(body, result.status);
    }
    return json({
      entry: result.entry,
      playlistLength: result.playlistLength,
    });
  } catch (error) {
    return localApiErrorResponse(error);
  }
}

async function startQueuePlayback(env, id, request = null) {
  const entry = await env.DB.prepare(
    `SELECT q.*, s.title, s.artist, s.duration_ms, s.program_json
     FROM queue_entries q
     JOIN shows s ON s.id = q.show_id
     WHERE q.id = ?`,
  )
    .bind(id)
    .first();
  if (!entry) return { ok: false, status: 404, error: "Queue item not found." };
  if (entry.status !== "queued" && entry.status !== "playing") {
    return { ok: false, status: 400, error: "That song is no longer in the queue." };
  }

  const { results: laterRows } = await env.DB.prepare(
    `SELECT q.*, s.title, s.artist, s.duration_ms, s.program_json
     FROM queue_entries q
     JOIN shows s ON s.id = q.show_id
     WHERE q.status = 'queued' AND q.position > ?
     ORDER BY q.position ASC`,
  )
    .bind(entry.position)
    .all();

  const timing = await loadTiming(env);
  const rows = [entry, ...(laterRows ?? [])];
  const playlist = [];
  for (const row of rows) {
    let program;
    try {
      program = JSON.parse(row.program_json);
    } catch {
      return {
        ok: false,
        status: 400,
        error: `Show “${row.title}” has a broken light program.`,
      };
    }
    if (!program || typeof program !== "object") {
      return {
        ok: false,
        status: 400,
        error: `Show “${row.title}” is missing a light program.`,
      };
    }
    playlist.push({
      queueEntryId: row.id,
      requester: row.queued_by_user_id ? { id: row.queued_by_user_id, email: row.queued_by_email || null } : null,
      showId: row.show_id,
      title: row.title,
      artist: row.artist || "",
      durationMs: row.duration_ms,
      ...timing,
      program,
    });
  }

  for (const item of playlist) {
    const pushed = await ensureLocalAudio(env, item.showId);
    if (!pushed.ok) {
      return {
        ok: false,
        status: pushed.status || 502,
        error: pushed.error || `Could not send “${item.title}” to the laptop.`,
        code: pushed.code || "local_audio_push_failed",
      };
    }
  }

  const { response, data } = await postLocalSession(env, {
    action: "play",
    playAudio: true,
    positionMs: 0,
    playlist,
  });
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: data.error || `Local player returned ${response.status}`,
    };
  }

  const markPlaying = async (db) => {
    await db
      .prepare(
        `UPDATE queue_entries
         SET status = 'done'
         WHERE status = 'playing' AND id != ?`,
      )
      .bind(id)
      .run();
    await db.prepare(`UPDATE queue_entries SET status = 'playing' WHERE id = ?`).bind(id).run();
    return { id };
  };
  if (request) {
    await withAudit(
      env,
      request,
      {
        action: "queue_entry.play",
        entity: "queue_entry",
        entityId: id,
      },
      markPlaying,
    );
  } else {
    await markPlaying(env.DB);
  }

  return {
    ok: true,
    entry: {
      id: entry.id,
      showId: entry.show_id,
      title: entry.title,
      artist: entry.artist || "",
      durationMs: entry.duration_ms,
      position: entry.position,
      status: "playing",
      queuedByUserId: entry.queued_by_user_id,
      createdAt: entry.created_at,
    },
    playlistLength: playlist.length,
  };
}

async function ensurePlaybackControl(env) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO playback_control (id, hard_stopped) VALUES ('global', 0)`,
  ).run();
}

async function isHardStopped(env) {
  try {
    await ensurePlaybackControl(env);
    const row = await env.DB.prepare(
      `SELECT hard_stopped FROM playback_control WHERE id = 'global'`,
    ).first();
    return Boolean(row?.hard_stopped);
  } catch {
    return false;
  }
}

async function setHardStopped(env, stopped) {
  try {
    await ensurePlaybackControl(env);
    await env.DB.prepare(
      `UPDATE playback_control
       SET hard_stopped = ?, updated_at = datetime('now')
       WHERE id = 'global'`,
    )
      .bind(stopped ? 1 : 0)
      .run();
  } catch (error) {
    console.warn("setHardStopped:", error?.message || error);
  }
}

async function autoShuffleEnabled(env) {
  const row = await env.DB.prepare(
    `SELECT auto_shuffle_enabled FROM playback_control WHERE id = 'global'`,
  ).first();
  return row?.auto_shuffle_enabled !== 0;
}

async function saveAutoShuffle(request, env) {
  const body = await readJson(request);
  if (typeof body.enabled !== "boolean") return json({ error: "enabled must be a boolean." }, 400);
  await ensurePlaybackControl(env);
  await withAudit(env, request, {
    action: "playback.auto_shuffle", entity: "playback_control", entityId: "global",
  }, async (db) => {
    await db.prepare(`UPDATE playback_control SET auto_shuffle_enabled = ?, updated_at = datetime('now') WHERE id = 'global'`)
      .bind(body.enabled ? 1 : 0).run();
    return { autoShuffleEnabled: body.enabled };
  });
  try {
    const { response, data } = await postLocalSession(env, {
      action: "playback_mode", autoShuffleEnabled: body.enabled,
    });
    if (!response.ok) throw new Error(data.error || "Could not update the laptop player.");
    await advanceFromLaptopStatus(env, data);
    return json({ ok: true, autoShuffleEnabled: body.enabled });
  } catch (error) {
    return json({ error: `Setting saved; laptop update pending: ${error.message}`, autoShuffleEnabled: body.enabled }, 502);
  }
}

function shuffleInPlace(items) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

function playlistItemFromShowRow(row, timing, queueEntryId = null) {
  let program;
  try {
    program = JSON.parse(row.program_json);
  } catch {
    return { error: `Show “${row.title}” has a broken light program.` };
  }
  if (!program || typeof program !== "object") {
    return { error: `Show “${row.title}” is missing a light program.` };
  }
  const item = {
    showId: row.show_id || row.id,
    title: row.title,
    artist: row.artist || "",
    durationMs: row.duration_ms,
    ...timing,
    program,
  };
  if (queueEntryId) {
    item.queueEntryId = queueEntryId;
    item.requester = row.queued_by_user_id ? { id: row.queued_by_user_id, email: row.queued_by_email || null } : null;
  }
  return { item };
}

async function buildPlaylistFromQueuedRows(env) {
  const timing = await loadTiming(env);
  const { results } = await env.DB.prepare(
    `SELECT q.id AS queue_id, q.show_id, q.position, q.queued_by_user_id, q.queued_by_email, s.title, s.artist, s.duration_ms, s.program_json
     FROM queue_entries q
     JOIN shows s ON s.id = q.show_id
     WHERE q.status = 'queued'
     ORDER BY q.position ASC`,
  ).all();
  const playlist = [];
  for (const row of results ?? []) {
    const built = playlistItemFromShowRow(row, timing, row.queue_id);
    if (built.error) return { ok: false, status: 400, error: built.error };
    playlist.push(built.item);
  }
  return { ok: true, playlist };
}

async function pushPlaylistAudio(env, playlist) {
  for (const item of playlist) {
    const pushed = await ensureLocalAudio(env, item.showId);
    if (!pushed.ok) {
      return {
        ok: false,
        status: pushed.status || 502,
        error: pushed.error || `Could not send “${item.title}” to the laptop.`,
        code: pushed.code || "local_audio_push_failed",
      };
    }
  }
  return { ok: true };
}

async function spliceQueuedRequests(env) {
  const built = await buildPlaylistFromQueuedRows(env);
  if (!built.ok) return built;
  const pushed = await pushPlaylistAudio(env, built.playlist);
  if (!pushed.ok) return pushed;
  const { response, data } = await postLocalSession(env, {
    action: "insert_requests",
    playAudio: true,
    playlist: built.playlist,
  });
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: data.error || `Local player returned ${response.status}`,
    };
  }
  return { ok: true, playlistLength: built.playlist.length };
}

async function startLibraryShuffle(env) {
  const timing = await loadTiming(env);
  const { results } = await env.DB.prepare(
    `SELECT id, title, artist, duration_ms, program_json FROM shows`,
  ).all();
  const rows = results ?? [];
  if (!rows.length) {
    return { ok: false, status: 404, error: "No songs in the library to shuffle." };
  }
  shuffleInPlace(rows);
  const playlist = [];
  for (const row of rows) {
    const built = playlistItemFromShowRow(row, timing);
    if (built.error) {
      console.warn("startLibraryShuffle skip:", built.error);
      continue;
    }
    playlist.push(built.item);
  }
  if (!playlist.length) {
    return { ok: false, status: 400, error: "No playable songs in the library." };
  }
  const pushed = await pushPlaylistAudio(env, playlist);
  if (!pushed.ok) return pushed;
  const { response, data } = await postLocalSession(env, {
    action: "play",
    playAudio: true,
    positionMs: 0,
    playlist,
  });
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: data.error || `Local player returned ${response.status}`,
    };
  }
  return { ok: true, playlistLength: playlist.length };
}

async function laptopIsBusy(status) {
  return Boolean(status?.playlistActive || status?.running || status?.audioPlaying);
}

async function purgeOrphanedQueueEntries(env) {
  await env.DB.prepare(
    `DELETE FROM queue_entries
     WHERE show_id NOT IN (SELECT id FROM shows)`,
  ).run();
}

async function maybeContinuePlayback(env, request = null) {
  try {
    if (await isHardStopped(env)) return;

    await purgeOrphanedQueueEntries(env);

    const playing = await env.DB.prepare(
      `SELECT q.id
       FROM queue_entries q
       JOIN shows s ON s.id = q.show_id
       WHERE q.status = 'playing'
       LIMIT 1`,
    ).first();
    if (playing) return;

    let status = null;
    try {
      const health = await fetchLocalApi(env, "/health", { method: "GET" });
      status = await health.json().catch(() => ({}));
      if (health.ok && (await laptopIsBusy(status))) return;
    } catch {
      // Laptop may be offline; start will fail and we swallow below.
    }

    // Only playable queue rows (must join to a show), same as the jukebox list.
    const next = await env.DB.prepare(
      `SELECT q.id
       FROM queue_entries q
       JOIN shows s ON s.id = q.show_id
       WHERE q.status = 'queued'
       ORDER BY q.position ASC
       LIMIT 1`,
    ).first();
    if (next) {
      const result = await startQueuePlayback(env, next.id, request);
      if (result.ok) return;
      console.warn("maybeContinuePlayback:", result.error);
      // Unplayable / gone: do not block library shuffle.
      if (result.status !== 404 && result.status !== 400) return;
    }

    if (!(await autoShuffleEnabled(env))) return;
    const shuffle = await startLibraryShuffle(env);
    if (!shuffle.ok) console.warn("maybeContinuePlayback:", shuffle.error);
  } catch (error) {
    console.warn("maybeContinuePlayback:", error?.message || error);
  }
}

async function spliceOrContinuePlayback(env, request = null) {
  try {
    let status = null;
    try {
      const health = await fetchLocalApi(env, "/health", { method: "GET" });
      status = await health.json().catch(() => ({}));
      if (health.ok && status.playlistActive) {
        const spliced = await spliceQueuedRequests(env);
        if (!spliced.ok) console.warn("spliceOrContinuePlayback:", spliced.error);
        return;
      }
    } catch {
      // Fall through to continue-playback if health/splice fails.
    }
    await maybeContinuePlayback(env, request);
  } catch (error) {
    console.warn("spliceOrContinuePlayback:", error?.message || error);
  }
}

async function skipQueueEntry(request, env, id) {
  const user = actor(request, env);
  if (!user || !(await isAdmin(env, user))) {
    return json({ error: "Only admins can run the queue." }, 403);
  }
  const entry = await env.DB.prepare(
    `SELECT id, status FROM queue_entries WHERE id = ?`,
  )
    .bind(id)
    .first();
  if (!entry) return json({ error: "Queue item not found." }, 404);
  if (entry.status !== "playing") {
    return json({ error: "Only the playing song can be skipped." }, 400);
  }

  let data;
  try {
    const skipped = await postLocalSession(env, { action: "skip" });
    data = skipped.data;
    if (!skipped.response.ok) {
      return json(
        { ok: false, error: data.error || `Local player returned ${skipped.response.status}` },
        skipped.response.status,
      );
    }
  } catch (error) {
    return localApiErrorResponse(error);
  }

  await syncQueueFromPlaylist(env, data);

  const next = await env.DB.prepare(
    `SELECT q.id, q.show_id, q.position, q.status, q.queued_by_user_id, q.created_at,
            s.title, s.artist, s.duration_ms
     FROM queue_entries q
     JOIN shows s ON s.id = q.show_id
     WHERE q.status = 'playing'
     ORDER BY q.position ASC
     LIMIT 1`,
  ).first();

  return json({
    ok: true,
    ...data,
    next: next
      ? {
          id: next.id,
          showId: next.show_id,
          title: next.title,
          artist: next.artist || "",
          durationMs: next.duration_ms,
          position: next.position,
          status: next.status,
          queuedByUserId: next.queued_by_user_id,
          createdAt: next.created_at,
        }
      : null,
  });
}

async function completeQueueEntry(request, env, id) {
  const user = actor(request, env);
  if (!user || !(await isAdmin(env, user))) {
    return json({ error: "Only admins can run the queue." }, 403);
  }
  const entry = await env.DB.prepare("SELECT id, status FROM queue_entries WHERE id = ?")
    .bind(id)
    .first();
  if (!entry) return json({ error: "Queue item not found." }, 404);

  await withAudit(
    env,
    request,
    {
      action: "queue_entry.complete",
      entity: "queue_entry",
      entityId: id,
    },
    async (db) => {
      await db.prepare(`UPDATE queue_entries SET status = 'done' WHERE id = ?`).bind(id).run();
      return { id };
    },
  );

  const next = await env.DB.prepare(
    `SELECT q.id, q.show_id, q.position, q.status, q.queued_by_user_id, q.created_at,
            s.title, s.artist, s.duration_ms
     FROM queue_entries q
     JOIN shows s ON s.id = q.show_id
     WHERE q.status = 'queued'
     ORDER BY q.position ASC
     LIMIT 1`,
  ).first();

  return json({
    ok: true,
    next: next
      ? {
          id: next.id,
          showId: next.show_id,
          title: next.title,
          artist: next.artist || "",
          durationMs: next.duration_ms,
          position: next.position,
          status: next.status,
          queuedByUserId: next.queued_by_user_id,
          createdAt: next.created_at,
        }
      : null,
  });
}

async function listShows(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, title, artist, duration_ms, audio_bytes, created_at, updated_at
     FROM shows
     ORDER BY created_at DESC`,
  ).all();
  return json({ shows: (results ?? []).map((row) => publicShow(row)) });
}

async function getShow(env, id) {
  const row = await loadShow(env, id);
  if (!row) return json({ error: "Show not found" }, 404);
  return json({ show: publicShow(row, true) });
}

async function generateShow(request, env, url) {
  const stepMs = Number(url.searchParams.get("stepMs") || 250);
  const mirrorParam = url.searchParams.get("mirrorChannels");
  if (mirrorParam !== null && mirrorParam !== "true" && mirrorParam !== "false") {
    return json({ error: "Mirror channels must be true or false." }, 400);
  }
  const mirrorChannels = mirrorParam !== "false";
  if (![250, 500, 1000].includes(stepMs)) return json({ error: "Choose a valid switching interval." }, 400);
  const generationSetting = (name) => {
    const raw = url.searchParams.get(name);
    if (raw === null || raw === "") return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 1) return null;
    return value;
  };
  const smoothness = generationSetting("smoothness");
  const follow = generationSetting("follow");
  const frequencyResponse = generationSetting("frequencyResponse");
  const frequencyFollow = url.searchParams.get("frequencyFollow") ?? undefined;
  const soundGroups = url.searchParams.get("soundGroups")?.split(",");
  const autoSoundGroups = url.searchParams.get("autoSoundGroups");
  const autoAssignInstruments = url.searchParams.get("autoAssignInstruments");
  if (autoSoundGroups !== null && autoSoundGroups !== "true") return json({ error: "Invalid automatic cue setting." }, 400);
  if (autoAssignInstruments !== null && autoAssignInstruments !== "true") return json({ error: "Invalid instrument assignment setting." }, 400);
  if (smoothness === null || follow === null) return json({ error: "Smoothness and follow must be between 0 and 1." }, 400);
  if (frequencyResponse === null) return json({ error: "Attack to sustain must be between 0 and 1." }, 400);
  // Limit the measured feature payload, including chunked requests.
  const limit = (soundGroups ? 10 : 8) * 1024 * 1024;
  if (Number(request.headers.get("content-length")) > limit) return json({ error: "Audio analysis is too large." }, 413);
  if (!request.body) return json({ error: "Audio measurements are required." }, 400);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return json({ error: "Audio analysis is too large." }, 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let features;
  try {
    features = JSON.parse(await new Blob(chunks).text());
  } catch {
    return json({ error: "Invalid audio measurements." }, 400);
  }
  const built = generateFromFeatures(features, stepMs, mirrorChannels, {
    smoothness, follow, soundGroups, autoSoundGroups: autoSoundGroups === "true",
    autoAssignInstruments: autoAssignInstruments === "true", frequencyResponse, frequencyFollow,
  });
  return json({
    ...built,
    program: normalizeProgram(built.program, built.durationMs),
    peaks: normalizePeaks(features.peaks),
  });
}

async function createShow(request, env, user) {
  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return json({ error: "Choose an MP3 file." }, 400);
  if (!isMp3(file)) return json({ error: "Use an MP3 file." }, 400);
  if (file.size <= 0 || file.size > MAX_AUDIO_BYTES) {
    return json({ error: "MP3 must be under 32 MB." }, 400);
  }

  const durationMs = readDuration(form.get("durationMs"));
  const title = readTitle(form.get("title"), file.name);
  const artist = readArtist(form.get("artist"));
  const dwellMs = readDwell(form.get("dwellMs"));
  const program = dwellProgram(parseJsonField(form.get("program"), "program"), dwellMs, durationMs);
  const peaks = normalizePeaks(parseJsonField(form.get("peaks"), "peaks"));
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const audioKey = `shows/${user.id}/${id}.mp3`;

  await env.STORAGE.put(audioKey, await file.arrayBuffer(), {
    httpMetadata: { contentType: "audio/mpeg" },
  });

  try {
    const row = await createObject(env, request, {
      access: showAccess,
      table: "shows",
      type: "show",
      data: {
        id,
        title,
        artist,
        duration_ms: durationMs,
        audio_key: audioKey,
        audio_bytes: file.size,
        program_json: JSON.stringify(program),
        peaks_json: JSON.stringify(peaks),
        dwell_ms: dwellMs,
        created_at: now,
        updated_at: now,
      },
      search: { title, text: [title, artist] },
    });
    return json({ show: publicShow(row, true) }, 201);
  } catch (error) {
    try {
      await env.STORAGE.delete(audioKey);
    } catch {
      // The row was not saved. A leftover object can be removed later.
    }
    throw error;
  }
}

async function patchShow(request, env, id) {
  const body = await readJson(request);
  const existing = await env.DB.prepare("SELECT duration_ms, title, artist, dwell_ms, program_json FROM shows WHERE id = ?")
    .bind(id)
    .first();
  if (!existing) return json({ error: "Show not found" }, 404);

  const data = { updated_at: new Date().toISOString() };
  if (body.title !== undefined) data.title = readTitle(body.title);
  if (body.artist !== undefined) data.artist = readArtist(body.artist);
  const durationMs =
    body.durationMs === undefined ? existing.duration_ms : readDuration(body.durationMs);
  if (body.durationMs !== undefined) data.duration_ms = durationMs;
  const dwellMs = body.dwellMs === undefined ? readDwell(existing.dwell_ms) : readDwell(body.dwellMs);
  if (body.dwellMs !== undefined) data.dwell_ms = dwellMs;
  if (body.program !== undefined || body.dwellMs !== undefined) {
    const program = body.program !== undefined ? body.program : JSON.parse(existing.program_json);
    data.program_json = JSON.stringify(dwellProgram(program, dwellMs, durationMs));
  }
  if (body.peaks !== undefined) data.peaks_json = JSON.stringify(normalizePeaks(body.peaks));

  const title = data.title ?? existing.title;
  const artist = data.artist ?? existing.artist ?? "";
  if (!String(artist).trim()) throw new Error("Give the show an artist.");
  const row = await updateObject(env, request, {
    access: showUpdateAccess,
    table: "shows",
    type: "show",
    id,
    data,
    search: { title, text: [title, artist] },
  });
  return json({ show: publicShow(row, true) });
}

async function removeShow(env, request, id) {
  const row = await loadShow(env, id);
  if (!row) return json({ error: "Show not found" }, 404);
  try {
    await env.STORAGE.delete(row.audio_key);
  } catch {
    // Continue so the library does not keep a row with missing audio.
  }
  await env.DB.prepare(`DELETE FROM queue_entries WHERE show_id = ?`).bind(id).run();
  await deleteObject(env, request, {
    access: showDeleteAccess,
    table: "shows",
    type: "show",
    id,
  });
  return json({ ok: true });
}

async function isShowCurrentlyPlaying(env, showId) {
  const row = await env.DB.prepare(
    `SELECT 1 AS ok FROM queue_entries WHERE show_id = ? AND status = 'playing' LIMIT 1`,
  )
    .bind(showId)
    .first();
  return Boolean(row);
}

async function streamAudio(request, env, id) {
  const row = await loadShow(env, id);
  if (!row) return json({ error: "Show not found" }, 404);
  const head = await env.STORAGE.head(row.audio_key);
  if (!head) return json({ error: "Audio file is missing." }, 404);

  const size = head.size;
  const type = head.httpMetadata?.contentType || "audio/mpeg";
  const common = {
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
  };
  if (request.method === "HEAD") {
    return new Response(null, { headers: { ...common, "content-length": String(size) } });
  }
  const range = request.headers.get("Range");
  if (!range) {
    const obj = await env.STORAGE.get(row.audio_key);
    if (!obj) return json({ error: "Audio file is missing." }, 404);
    return new Response(obj.body, {
      headers: { ...common, "content-length": String(size) },
    });
  }

  const parsed = parseRange(range, size);
  if (!parsed) {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${size}` },
    });
  }
  const obj = await env.STORAGE.get(row.audio_key, {
    range: { offset: parsed.start, length: parsed.end - parsed.start + 1 },
  });
  if (!obj) return json({ error: "Audio file is missing." }, 404);
  return new Response(obj.body, {
    status: 206,
    headers: {
      ...common,
      "content-length": String(parsed.end - parsed.start + 1),
      "content-range": `bytes ${parsed.start}-${parsed.end}/${size}`,
    },
  });
}

async function tweakShow(request, env) {
  const body = await readJson(request);
  const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
  if (!feedback) return json({ error: "Describe what to change." }, 400);
  if (feedback.length > MAX_FEEDBACK) {
    return json({ error: "Keep feedback under 2000 characters." }, 400);
  }
  const durationMs = readDuration(body.durationMs);
  const program = normalizeProgram(body.program, durationMs);
  const packed = JSON.stringify(program);
  const programText =
    packed.length > 60000
      ? `${summarizeProgram(program, durationMs)}\n\nThe full pulse list was omitted because it is long. Use range operations.`
      : packed;

  let result;
  try {
    result = await useAi(env, request, {
      system: tweakSystem(durationMs, program.analysis?.mirrorChannels),
      prompt: `Feedback:\n${feedback}\n\nSong tempo estimates (BPM is separate from faster note subdivisions):\n${JSON.stringify(program.analysis?.tempoMap || [])}\n\nCurrent show:\n${programText}`,
    });
  } catch (error) {
    if (error instanceof IntrastackAiError) {
      const status = error.status === 503 ? 503 : error.status || 502;
      return json(
        {
          error:
            status === 503
              ? "AI tweaks need a provider configured in Intrastack Settings."
              : error.message,
        },
        status,
      );
    }
    throw error;
  }

  let parsed;
  try {
    parsed = extractJson(result.text);
  } catch (error) {
    return json({ error: error.message }, 502);
  }
  const ops = Array.isArray(parsed.ops) ? parsed.ops : null;
  if (!ops) return json({ error: "The model did not return edit operations." }, 502);
  if (ops.length > MAX_OPS) return json({ error: "The edit was too large to apply." }, 400);
  let next;
  try {
    next = applyTweakOps(program, ops, durationMs);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "The edit could not be applied." }, 400);
  }
  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim().slice(0, 400)
      : ops.length
        ? "Updated Santa's light show."
        : "No changes.";
  return json({ program: next, summary, opCount: ops.length });
}

function tweakSystem(durationMs, mirrorChannels) {
  return `You edit an 8-channel Santa's Jukebox Christmas light show. Channels are on/off only.
${mirrorChannels === true ? "Channels are mirrored pairs: 1/8, 2/7, 3/6, 4/5. Apply matching edits to both members of each pair." : "All eight channels can have independent patterns. Preserve their separate musical roles."}
Prefer held patterns with at least 500 ms on and off for mechanical relays.
The show lasts ${durationMs} ms. Pulse times are milliseconds from the start.
Return JSON only, with no markdown:
{"summary":"one short sentence","ops":[...]}
Allowed ops:
{"op":"clear","channel":1-8,"fromMs":0,"toMs":1000} removes pulses overlapping the range. Omit fromMs and toMs to clear the channel.
{"op":"thin","channel":1-8,"keepEvery":2-8,"fromMs":0,"toMs":1000} keeps every Nth pulse in the range.
{"op":"shift","channel":1-8,"deltaMs":-2000 to 2000,"fromMs":0,"toMs":1000} moves pulse starts.
{"op":"add","channel":1-8,"pulses":[{"startMs":0,"durationMs":500}]}
{"op":"swap","channelA":1-8,"channelB":1-8}
You may pass "channels":[1,2] instead of "channel" for clear, thin, and shift.
Prefer a few operations that match the feedback. Do not rebuild the whole show.`;
}

export function applyTweakOps(program, ops, durationMs) {
  const next = normalizeProgram(program, durationMs);
  for (const op of ops) {
    if (!op || typeof op !== "object") throw new Error("Invalid edit operation.");
    const name = op.op;
    if (name === "swap") {
      const a = channelIndex(op.channelA);
      const b = channelIndex(op.channelB);
      const hold = next.channels[a];
      next.channels[a] = next.channels[b];
      next.channels[b] = hold;
      continue;
    }
    const indexes = channelIndexes(op);
    if (name === "add") {
      const pulses = Array.isArray(op.pulses) ? op.pulses : null;
      if (!pulses || pulses.length > 200) throw new Error("Add operations need a short pulse list.");
      for (const index of indexes) {
        for (const pulse of pulses) {
          next.channels[index].push(readPulse(pulse, durationMs));
        }
      }
      continue;
    }
    const from = op.fromMs === undefined ? 0 : finiteNumber(op.fromMs, "fromMs");
    const to = op.toMs === undefined ? durationMs : finiteNumber(op.toMs, "toMs");
    if (from >= to) throw new Error("Edit range is empty.");
    if (name === "clear") {
      for (const index of indexes) {
        next.channels[index] = next.channels[index].filter((pulse) => !overlaps(pulse, from, to));
      }
      continue;
    }
    if (name === "thin") {
      const keepEvery = Math.round(finiteNumber(op.keepEvery, "keepEvery"));
      if (keepEvery < 2 || keepEvery > 8) throw new Error("keepEvery must be from 2 to 8.");
      for (const index of indexes) {
        let seen = 0;
        next.channels[index] = next.channels[index].filter((pulse) => {
          if (!overlaps(pulse, from, to)) return true;
          seen += 1;
          return (seen - 1) % keepEvery === 0;
        });
      }
      continue;
    }
    if (name === "shift") {
      const delta = Math.round(finiteNumber(op.deltaMs, "deltaMs"));
      if (delta < -OFFSET_LIMIT || delta > OFFSET_LIMIT) {
        throw new Error("Shift must stay within 2000 ms.");
      }
      for (const index of indexes) {
        next.channels[index] = next.channels[index].map((pulse) => {
          if (pulse.startMs < from || pulse.startMs >= to) return pulse;
          return {
            startMs: clamp(pulse.startMs + delta, 0, Math.max(0, durationMs - 40)),
            durationMs: pulse.durationMs,
          };
        });
      }
      continue;
    }
    throw new Error(`Unknown edit: ${String(name)}`);
  }
  return normalizeProgram(next, durationMs);
}

export function normalizeProgram(input, durationMs) {
  if (!input || input.version !== 1 || !Array.isArray(input.channels) || input.channels.length !== 8) {
    throw new Error("Santa's Jukebox show must have 8 channels.");
  }
  let count = 0;
  const channels = input.channels.map((pulses) => {
    if (!Array.isArray(pulses)) throw new Error("Each channel needs a pulse list.");
    const clean = pulses.map((pulse) => readPulse(pulse, durationMs));
    clean.sort((a, b) => a.startMs - b.startMs || a.durationMs - b.durationMs);
    const merged = [];
    for (const pulse of clean) {
      const last = merged[merged.length - 1];
      if (last && pulse.startMs <= last.startMs + last.durationMs) {
        const end = Math.max(last.startMs + last.durationMs, pulse.startMs + pulse.durationMs);
        last.durationMs = Math.min(durationMs - last.startMs, end - last.startMs);
      } else {
        merged.push({ ...pulse });
      }
    }
    count += merged.length;
    return merged;
  });
  if (count > MAX_PULSES) throw new Error("This show has too many light pulses.");
  return {
    version: 1, channels,
    ...(input.analysis == null ? {} : { analysis: normalizeSongAnalysis(input.analysis, durationMs) }),
  };
}

function normalizeSongAnalysis(analysis, durationMs) {
  const invalid = () => { throw new Error("Invalid song tempo analysis. Regenerate the song."); };
  if (!analysis || analysis.version !== 1 || !Array.isArray(analysis.tempoMap) || !Array.isArray(analysis.beatsMs)) invalid();
  if (analysis.tempoMap.length !== Math.ceil(durationMs / 2000) || analysis.beatsMs.length > 10000) invalid();
  if (analysis.mirrorChannels !== undefined && typeof analysis.mirrorChannels !== "boolean") invalid();
  const tempoMap = analysis.tempoMap.map((entry, index) => {
    if (!entry || entry.fromMs !== index * 2000 || entry.toMs !== Math.min(durationMs, (index + 1) * 2000) ||
        !Number.isFinite(entry.confidence) || entry.confidence < 0 || entry.confidence > 1 ||
        (entry.bpm !== null && (!Number.isFinite(entry.bpm) || entry.bpm < 40 || entry.bpm > 240))) invalid();
    return { fromMs: entry.fromMs, toMs: entry.toMs, bpm: entry.bpm, confidence: entry.confidence };
  });
  const beatsMs = analysis.beatsMs.map((time, index) => {
    if (!Number.isInteger(time) || time < 0 || time > durationMs || (index && time <= analysis.beatsMs[index - 1])) invalid();
    return time;
  });
  const unit = (key) => {
    if (analysis[key] === undefined) return undefined;
    if (!Number.isFinite(analysis[key]) || analysis[key] < 0 || analysis[key] > 1) invalid();
    return analysis[key];
  };
  const smoothness = unit("smoothness"), follow = unit("follow");
  const frequencyResponse = unit("frequencyResponse");
  const frequencyFollow = analysis.frequencyFollow;
  const soundGroups = readSoundGroups(analysis.soundGroups, analysis.mirrorChannels !== false);
  const autoSoundGroups = analysis.autoSoundGroups;
  if (autoSoundGroups !== undefined &&
      (!soundGroups || analysis.mirrorChannels !== true || !Array.isArray(autoSoundGroups) || autoSoundGroups.length !== 4 ||
        autoSoundGroups.some((source) => source !== null && !SOUND_GROUP_SOURCES.has(source)))) invalid();
  const frequencyRanges = analysis.frequencyRanges;
  if (frequencyFollow !== undefined && !FREQUENCY_FOLLOW_MODES.includes(frequencyFollow)) invalid();
  if (frequencyResponse !== undefined && !soundGroups) invalid();
  if (frequencyFollow !== undefined && frequencyRanges === undefined) invalid();
  if (frequencyRanges !== undefined) {
    if (!soundGroups || autoSoundGroups !== undefined || typeof analysis.mirrorChannels !== "boolean" ||
        !Array.isArray(frequencyRanges) || frequencyRanges.length !== (analysis.mirrorChannels ? 4 : 8)) invalid();
    const used = frequencyRanges.filter((range) => range !== null);
    validateFrequencyRanges(used);
    if (used.some(({ trigger }) => trigger !== "hits" && trigger !== "sustained")) invalid();
  }
  return {
    version: 1, tempoMap, beatsMs,
    ...(analysis.mirrorChannels === undefined ? {} : { mirrorChannels: analysis.mirrorChannels }),
    ...(smoothness === undefined ? {} : { smoothness }),
    ...(follow === undefined ? {} : { follow }),
    ...(soundGroups === undefined ? {} : { soundGroups }),
    ...(autoSoundGroups === undefined ? {} : { autoSoundGroups }),
    ...(frequencyResponse === undefined ? {} : { frequencyResponse }),
    ...(frequencyFollow === undefined ? {} : { frequencyFollow }),
    ...(frequencyRanges === undefined ? {} : {
      frequencyRanges: frequencyRanges.map((range) => range === null ? null : {
        lowHz: range.lowHz, highHz: range.highHz, trigger: range.trigger,
      }),
    }),
  };
}

function readPulse(pulse, durationMs) {
  if (!pulse || typeof pulse !== "object") throw new Error("A pulse is missing a start time.");
  const startMs = Math.round(finiteNumber(pulse.startMs, "startMs"));
  const duration = Math.round(finiteNumber(pulse.durationMs, "durationMs"));
  if (startMs < 0 || startMs > durationMs - 1) throw new Error("A pulse sits outside the song.");
  if (duration < 1 || duration > durationMs) throw new Error("Pulse length must be at least 1 ms and fit within the song.");
  return {
    startMs,
    durationMs: Math.min(duration, durationMs - startMs),
  };
}

function channelIndex(value) {
  const channel = Math.round(finiteNumber(value, "channel"));
  if (channel < 1 || channel > 8) throw new Error("Channels are numbered 1 through 8.");
  return channel - 1;
}

function channelIndexes(op) {
  if (op.channel !== undefined) return [channelIndex(op.channel)];
  if (Array.isArray(op.channels) && op.channels.length) {
    return [...new Set(op.channels.map((channel) => channelIndex(channel)))];
  }
  throw new Error("Name a channel from 1 to 8.");
}

function overlaps(pulse, from, to) {
  return pulse.startMs < to && pulse.startMs + pulse.durationMs > from;
}

function normalizePeaks(input) {
  if (!Array.isArray(input) || input.length < MIN_PEAKS || input.length > MAX_PEAKS) {
    throw new Error("Waveform peaks are missing.");
  }
  return input.map((value) => {
    const peak = finiteNumber(value, "peak");
    return Math.round(clamp(peak, 0, 1) * 1000) / 1000;
  });
}

function summarizeProgram(program, durationMs) {
  const bucket = 4000;
  const buckets = Math.max(1, Math.ceil(durationMs / bucket));
  return program.channels
    .map((pulses, index) => {
      const counts = new Array(buckets).fill(0);
      for (const pulse of pulses) {
        const slot = Math.min(buckets - 1, Math.floor(pulse.startMs / bucket));
        counts[slot] += 1;
      }
      return `Channel ${index + 1}: ${pulses.length} pulses; counts per 4s: ${counts.join(",")}`;
    })
    .join("\n");
}

function extractJson(text) {
  const source = String(text ?? "").trim();
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1] : source;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return a tweak.");
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    throw new Error("The model did not return a tweak.");
  }
}

function publicShow(row, includeBody = false) {
  const show = {
    id: row.id,
    title: row.title,
    artist: row.artist || "",
    durationMs: row.duration_ms,
    audioBytes: row.audio_bytes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    dwellMs: readDwell(row.dwell_ms),
  };
  if (includeBody) {
    show.program = JSON.parse(row.program_json);
    show.peaks = JSON.parse(row.peaks_json);
  }
  return show;
}

async function loadShow(env, id) {
  return env.DB.prepare("SELECT * FROM shows WHERE id = ?").bind(id).first();
}

function isMp3(file) {
  const type = (file.type || "").toLowerCase();
  const name = (file.name || "").toLowerCase();
  return type === "audio/mpeg" || type === "audio/mp3" || name.endsWith(".mp3");
}

function readTitle(value, fallbackName = "") {
  const fromValue = typeof value === "string" ? value.trim() : "";
  const fromFile = fallbackName.replace(/\.mp3$/i, "").replace(/[_-]+/g, " ").trim();
  const title = (fromValue || fromFile).slice(0, 120).trim();
  if (!title) throw new Error("Give the show a title.");
  return title;
}

function readArtist(value) {
  const artist = (typeof value === "string" ? value.trim() : "").slice(0, 120);
  if (!artist) throw new Error("Give the show an artist.");
  return artist;
}

function readDuration(value) {
  const duration = Math.round(finiteNumber(value, "duration"));
  if (duration < 200 || duration > MAX_DURATION_MS) {
    throw new Error("Song length must be between 0.2 seconds and 20 minutes.");
  }
  return duration;
}

function readOffset(value) {
  if (value === undefined || value === null || value === "") return 0;
  const offset = Math.round(finiteNumber(value, "offset"));
  if (offset < -OFFSET_LIMIT || offset > OFFSET_LIMIT) {
    throw new Error("Offsets stay within 2000 ms.");
  }
  return offset;
}

function readDwell(value) {
  if (value === undefined || value === null || value === "") return 0;
  const dwell = Math.round(finiteNumber(value, "dwell"));
  if (dwell < 0 || dwell > 2000) throw new Error("Dwell must be between 0 and 2000 ms.");
  return dwell;
}

function readTurnOnLags(value) {
  if (value === undefined || value === null || value === "") return [0, 0, 0, 0, 0, 0, 0, 0];
  const parsed = typeof value === "string" ? parseJsonField(value, "turn-on lag") : value;
  if (!Array.isArray(parsed) || parsed.length !== 8) {
    throw new Error("Set a turn-on lag for each of the 8 lights.");
  }
  return parsed.map((lag) => {
    const ms = Math.round(finiteNumber(lag, "turn-on lag"));
    if (ms < 0 || ms > 2000) throw new Error("Turn-on lag stays within 2000 ms.");
    return ms;
  });
}

const IDENTITY_CHANNEL_MAP = [0, 1, 2, 3, 4, 5, 6, 7];

function readChannelMap(value) {
  if (value === undefined || value === null || value === "") return IDENTITY_CHANNEL_MAP.slice();
  const parsed = typeof value === "string" ? parseJsonField(value, "outlet map") : value;
  if (!Array.isArray(parsed) || parsed.length !== 8) {
    throw new Error("Set an outlet for each of the 8 channels.");
  }
  const map = parsed.map((entry) => {
    const index = typeof entry === "number" ? entry : Number(entry);
    if (!Number.isInteger(index) || index < 0 || index > 7) {
      throw new Error("Each channel must use an outlet from 1 through 8.");
    }
    return index;
  });
  if (new Set(map).size !== 8) throw new Error("Each outlet can only be used once.");
  return map;
}

function permuteToPhysical(logical, map, fill) {
  const source = Array.isArray(logical) ? logical : [];
  const fillAt = () => (typeof fill === "function" ? fill() : fill);
  const physical = Array.from({ length: 8 }, fillAt);
  for (let logicalIndex = 0; logicalIndex < 8; logicalIndex += 1) {
    const value = source[logicalIndex];
    physical[map[logicalIndex]] = value === undefined ? fillAt() : value;
  }
  return physical;
}

// Keep this helper in the Worker entry: public assets are not runtime modules in
// Intrastack deploys. Tests check parity with public/dwell.js.
function applyDwell(pulses, dwellMs = 0, durationMs = Infinity) {
  const dwell = Math.max(0, Math.round(Number(dwellMs)) || 0);
  const source = Array.isArray(pulses) ? pulses : [];
  if (dwell < 1) return source.map((pulse) => ({ startMs: pulse.startMs, durationMs: pulse.durationMs }));
  const limit = Number.isFinite(durationMs) ? durationMs : Infinity;
  const merged = [];
  for (const pulse of [...source].sort((a, b) => a.startMs - b.startMs)) {
    const startMs = pulse.startMs;
    const endMs = Math.min(limit, startMs + Math.max(pulse.durationMs, dwell));
    if (endMs <= startMs) continue;
    const previous = merged.at(-1);
    if (previous && startMs < previous.startMs + previous.durationMs + dwell) {
      previous.durationMs = Math.max(previous.startMs + previous.durationMs, endMs) - previous.startMs;
    } else {
      merged.push({ startMs, durationMs: endMs - startMs });
    }
  }
  return merged;
}

function dwellProgram(program, dwellMs, durationMs) {
  const normalized = normalizeProgram(program, durationMs);
  return {
    ...normalized,
    channels: normalized.channels.map((pulses) => applyDwell(pulses, dwellMs, durationMs)),
  };
}

function remapProgram(program, map) {
  if (!program || typeof program !== "object" || !Array.isArray(program.channels)) return program;
  return { ...program, channels: permuteToPhysical(program.channels, map, () => []) };
}

function remapPlaylistItem(item, map) {
  if (!item || typeof item !== "object") return item;
  const next = { ...item };
  delete next.channelMap;
  if (Array.isArray(next.turnOnLagMs)) {
    next.turnOnLagMs = permuteToPhysical(next.turnOnLagMs, map, 0);
  }
  if (next.program) next.program = remapProgram(next.program, map);
  return next;
}

function remapSessionBody(body, map) {
  if (!body || typeof body !== "object") return body;
  const next = { ...body };
  delete next.channelMap;
  if (Array.isArray(next.channels)) next.channels = permuteToPhysical(next.channels, map, false);
  if (Array.isArray(next.turnOnLagMs)) {
    next.turnOnLagMs = permuteToPhysical(next.turnOnLagMs, map, 0);
  }
  if (next.program) next.program = remapProgram(next.program, map);
  if (Array.isArray(next.playlist)) {
    next.playlist = next.playlist.map((item) => remapPlaylistItem(item, map));
  }
  return next;
}

function presentManualChannels(data, map) {
  if (!data || typeof data !== "object" || !Array.isArray(data.manualChannels)) return data;
  const physical = data.manualChannels;
  const logical = map.map((physicalIndex) => Boolean(physical[physicalIndex]));
  return { ...data, manualChannels: logical.slice(0, physical.length) };
}

async function postLocalSession(env, body, timeout = 30_000) {
  const { channelMap } = await loadTiming(env);
  if (["play", "insert_requests"].includes(body.action)) {
    body = { ...body, autoShuffleEnabled: await autoShuffleEnabled(env) };
  }
  const response = await fetchLocalApi(env, "/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(remapSessionBody(body, channelMap)),
    signal: AbortSignal.timeout(timeout),
  });
  const data = presentManualChannels(await response.json().catch(() => ({})), channelMap);
  if (response.ok) await recordPlayEvent(env, data.playEvent);
  return { response, data };
}

function parseJsonField(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Missing ${label}.`);
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid ${label}.`);
  }
}

async function readJson(request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("Expected a JSON object.");
    }
    return body;
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("Expected a JSON object.");
    throw error;
  }
}

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;
  let start;
  let end;
  if (match[1] === "") {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) {
    return null;
  }
  return { start, end: Math.min(end, size - 1) };
}

function finiteNumber(value, label) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) throw new Error(`Invalid ${label}.`);
  return number;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function json(data, status = 200) {
  return Response.json(data, { status });
}

// Player-generated event IDs survive health polling, webhook retries, pauses and seeks.
async function recordPlayEvent(env, event) {
  if (!event || typeof event.id !== "string" || !event.id || event.id.length > 100 ||
      typeof event.showId !== "string" || !event.showId || !Number.isFinite(event.startedAtMs)) return;
  const playedAt = new Date(event.startedAtMs).toISOString();
  if (await env.DB.prepare("SELECT id FROM play_history WHERE id = ?").bind(event.id).first()) return;
  if (event.queueEntryId && await env.DB.prepare(
    "SELECT id FROM play_history WHERE queue_entry_id = ?",
  ).bind(event.queueEntryId).first()) return;
  const show = await env.DB.prepare("SELECT title, artist FROM shows WHERE id = ?").bind(event.showId).first();
  if (!show && !event.title) return;
  const queue = event.queueEntryId ? await env.DB.prepare(
    "SELECT queued_by_user_id, queued_by_email FROM queue_entries WHERE id = ? AND show_id = ?",
  ).bind(event.queueEntryId, event.showId).first() : null;
  const userId = queue ? queue.queued_by_user_id : event.requester?.id || null;
  const email = queue ? queue.queued_by_email : event.requester?.email || null;
  const source = event.queueEntryId ? (userId ? "user" : "guest") : userId ? "user" : event.automatic ? "automatic" : "direct";
  const machine = new Request("https://playback.internal/", { headers: { "X-Intrastack-Webhook-Name": "playback" } });
  await withAudit(env, machine, { action: "playback.started", entity: "play_history", entityId: event.id }, async db => {
    await db.prepare(`INSERT OR IGNORE INTO play_history
      (id, show_id, title, artist, played_at, queue_entry_id, source, user_id, user_email)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      event.id, event.showId, event.title || show?.title || "Song", event.artist || show?.artist || "", playedAt,
      event.queueEntryId || null, source, userId, email,
    ).run();
  });
}

async function listPlayHistory(env, url) {
  const period = url.searchParams.get("period") || "24h";
  const days = { "24h": 1, "week": 7, "month": 30, "all": null };
  if (!Object.hasOwn(days, period)) return json({ error: "Choose 24h, week, month, or all." }, 400);
  const until = url.searchParams.get("until") || new Date().toISOString();
  if (!Number.isFinite(Date.parse(until))) return json({ error: "Invalid end time." }, 400);
  const end = new Date(until).toISOString();
  const start = days[period] ? new Date(Date.parse(end) - days[period] * 86400000).toISOString() : "";
  const showId = url.searchParams.get("song") || "";
  const beforeTime = url.searchParams.get("beforeTime");
  const beforeId = url.searchParams.get("beforeId");
  if (Boolean(beforeTime) !== Boolean(beforeId) || (beforeTime && !Number.isFinite(Date.parse(beforeTime)))) {
    return json({ error: "Invalid history cursor." }, 400);
  }
  const where = "played_at >= ? AND played_at <= ?" + (showId ? " AND show_id = ?" : "");
  const args = [start, end, ...(showId ? [showId] : [])];
  const [total, breakdown, history] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM play_history WHERE ${where}`).bind(...args).first(),
    env.DB.prepare(`SELECT show_id AS showId, MAX(title) AS title, MAX(artist) AS artist,
      COUNT(*) AS plays, SUM(source = 'guest') AS guests, SUM(source = 'user') AS users,
      SUM(source = 'automatic') AS automatic, SUM(source = 'direct') AS direct
      FROM play_history WHERE ${where} GROUP BY show_id ORDER BY plays DESC, title, show_id`).bind(...args).all(),
    env.DB.prepare(`SELECT * FROM play_history WHERE ${where}
      ${beforeTime ? "AND (played_at < ? OR (played_at = ? AND id < ?))" : ""}
      ORDER BY played_at DESC, id DESC LIMIT 51`).bind(...args, ...(beforeTime ? [new Date(beforeTime).toISOString(), new Date(beforeTime).toISOString(), beforeId] : [])).all(),
  ]);
  const rows = history.results || [];
  const entries = rows.slice(0, 50);
  const last = entries.at(-1);
  return json({ period, start, until: end, total: total.total, songs: breakdown.results || [], entries,
    next: rows.length > 50 ? { beforeTime: last.played_at, beforeId: last.id } : null });
}

async function advanceFromLaptopStatus(env, status) {
  if (!status || typeof status !== "object") return;
  await recordPlayEvent(env, status.playEvent);
  await syncQueueFromPlaylist(env, status);
  // Queue natural-end already continued inside sync (has finished ids).
  // Shuffle end leaves finished ids empty — continue here so silence never sticks.
  const finishedIds = Array.isArray(status.playlistFinishedIds)
    ? status.playlistFinishedIds.filter((id) => typeof id === "string" && id)
    : [];
  const idle = !status.playlistActive && !status.running && !status.audioPlaying;
  if (idle && !finishedIds.length) await maybeContinuePlayback(env);
}

async function lightsHealth(env) {
  try {
    const response = await fetchLocalApi(env, "/health", { method: "GET" });
    let data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return json(
        { ok: false, online: false, error: data.error || `Local player returned ${response.status}` },
        response.status,
      );
    }
    const enabled = await autoShuffleEnabled(env);
    if (data.autoShuffleEnabled !== enabled && (data.autoShuffleEnabled !== undefined || !enabled)) {
      const updated = await postLocalSession(env, { action: "playback_mode", autoShuffleEnabled: enabled });
      if (!updated.response.ok) return json({ error: updated.data.error || "Update the laptop player to support auto-shuffle controls." }, 502);
      data = updated.data;
    }
    await advanceFromLaptopStatus(env, data);
    const hardStopped = await isHardStopped(env);
    const { channelMap } = await loadTiming(env);
    const { playEvent, ...publicStatus } = presentManualChannels(data, channelMap);
    return json({ ok: true, online: true, hardStopped, autoShuffleEnabled: enabled, ...publicStatus });
  } catch (error) {
    return localApiErrorResponse(error);
  }
}

async function syncQueueFromPlaylist(env, status) {
  if (!status || typeof status !== "object") return;
  const finishedIds = Array.isArray(status.playlistFinishedIds)
    ? status.playlistFinishedIds.filter((id) => typeof id === "string" && id)
    : [];
  const currentId =
    typeof status.playlistQueueEntryId === "string" && status.playlistQueueEntryId
      ? status.playlistQueueEntryId
      : null;
  const playlistActive = Boolean(status.playlistActive);

  // Only touch the queue when the laptop reports playlist progress.
  if (!playlistActive && !finishedIds.length) return;

  if (finishedIds.length) {
    const placeholders = finishedIds.map(() => "?").join(", ");
    await env.DB.prepare(
      `UPDATE queue_entries SET status = 'done' WHERE id IN (${placeholders}) AND status != 'done'`,
    )
      .bind(...finishedIds)
      .run();
  }

  if (playlistActive && currentId) {
    await env.DB.prepare(
      `UPDATE queue_entries
       SET status = 'done'
       WHERE status = 'playing' AND id != ?`,
    )
      .bind(currentId)
      .run();
    await env.DB.prepare(
      `UPDATE queue_entries SET status = 'playing' WHERE id = ? AND status IN ('queued', 'playing')`,
    )
      .bind(currentId)
      .run();
    return;
  }

  if (!playlistActive && finishedIds.length) {
    await env.DB.prepare(
      `UPDATE queue_entries SET status = 'done' WHERE status = 'playing'`,
    ).run();
    await maybeContinuePlayback(env);
  }
}

async function setAllLights(request, env, action, runId) {
  if (action !== "on" && action !== "off") throw new Error("Choose on or off for all lights.");
  return withAudit(env, request, {
    action: `lights.all_${action}`, entity: "playback_control", entityId: "global",
    details: { ...(runId ? { runId } : {}) },
  }, async (db) => {
    const { response, data } = await postLocalSession(env, {
      action: "manual", channels: Array(8).fill(action === "on"), playAudio: false,
    });
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `Local player returned ${response.status}`);
    }
    // Manual mode cancels the laptop playlist. Keep idle health polling from
    // resuming the queue or library and overwriting this persistent state.
    await ensurePlaybackControl(env);
    await db.prepare("UPDATE playback_control SET hard_stopped = 1, updated_at = datetime('now') WHERE id = 'global'").run();
    await db.prepare("UPDATE queue_entries SET status = 'done' WHERE status = 'playing'").run();
    return { ...data, ok: true, hardStopped: true };
  });
}

async function lightsSession(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Expected JSON body." }, 400);
  }
  if (!body || typeof body !== "object") {
    return json({ error: "Expected a JSON object." }, 400);
  }
  try {
    const action = String(body.action || "").toLowerCase();
    if (action === "sync_test") {
      if (!Number.isInteger(body.channel) || body.channel < 0 || body.channel > 7) {
        return json({ error: "Choose a channel from 1 through 8." }, 400);
      }
      const timing = await loadTiming(env);
      const channels = Array.from({ length: 8 }, (_, index) => index === body.channel);
      const { response, data } = await postLocalSession(env, {
        action: "sync_test", channels, ...timing,
      });
      if (!response.ok || data.ok === false) {
        return json({ error: data.error || "Update the laptop player to support sync tests." }, response.ok ? 502 : response.status);
      }
      // The test replaces playback; health polling must leave it quiet afterward.
      await setHardStopped(env, true);
      await env.DB.prepare("UPDATE queue_entries SET status = 'done' WHERE status = 'playing'").run();
      return json({ ...data, hardStopped: true });
    }
    const showId = typeof body.showId === "string" ? body.showId.trim() : "";
    const playAudio = body.playAudio !== false;
    if (action === "play" || action === "seek") {
      const timing = await loadTiming(env);
      Object.assign(body, timing);
      if (Array.isArray(body.playlist)) {
        body.playlist = body.playlist.map((item) => ({ ...item, ...timing }));
      }
    }
    if (playAudio && showId && (action === "play" || action === "seek")) {
      const pushed = await ensureLocalAudio(env, showId);
      if (!pushed.ok) {
        return json(
          {
            ok: false,
            online: true,
            error: pushed.error || "Could not send the song to the laptop.",
            code: pushed.code || "local_audio_push_failed",
          },
          pushed.status || 502,
        );
      }
    }
    const requester = actor(request, env);
    body.requester = requester ? { id: requester.id, email: requester.email } : null;
    if (Array.isArray(body.playlist)) body.playlist = body.playlist.map(item => ({ ...item, requester: body.requester }));
    const { response, data } = await postLocalSession(env, { ...body, playAudio });
    if (!response.ok) {
      return json(
        { ok: false, error: data.error || `Local player returned ${response.status}` },
        response.status,
      );
    }
    if (action === "stop" && body.clearQueue) {
      await env.DB.prepare(
        `UPDATE queue_entries SET status = 'done' WHERE status = 'playing'`,
      ).run();
      await setHardStopped(env, true);
    }
    return json(data);
  } catch (error) {
    return localApiErrorResponse(error);
  }
}

async function ensureLocalAudio(env, showId) {
  const row = await loadShow(env, showId);
  if (!row?.audio_key) {
    return { ok: false, status: 404, error: "Show audio not found.", code: "show_audio_missing" };
  }
  let meta;
  try {
    const metaResponse = await fetchLocalApi(env, `/audio/${encodeURIComponent(showId)}`, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
    });
    meta = await metaResponse.json().catch(() => ({}));
  } catch (error) {
    if (error instanceof LocalApiError) throw error;
    return { ok: false, status: 502, error: String(error), code: "local_audio_meta_failed" };
  }

  const expectedBytes = Number(row.audio_bytes) || 0;
  if (meta?.ready && Number(meta.bytes) === expectedBytes && expectedBytes > 0) {
    return { ok: true, cached: true };
  }

  const obj = await env.STORAGE.get(row.audio_key);
  if (!obj) {
    return { ok: false, status: 404, error: "Audio file is missing.", code: "show_audio_missing" };
  }
  const bytes = await obj.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > MAX_AUDIO_BYTES) {
    return { ok: false, status: 400, error: "MP3 must be under 32 MB.", code: "show_audio_invalid" };
  }

  try {
    const put = await fetchLocalApi(env, `/audio/${encodeURIComponent(showId)}`, {
      method: "PUT",
      headers: {
        "content-type": obj.httpMetadata?.contentType || "audio/mpeg",
        "content-length": String(bytes.byteLength),
      },
      body: bytes,
      signal: AbortSignal.timeout(120_000),
    });
    const data = await put.json().catch(() => ({}));
    if (!put.ok) {
      return {
        ok: false,
        status: put.status,
        error: data.error || `Local player returned ${put.status}`,
        code: "local_audio_put_failed",
      };
    }
    return { ok: true, cached: false, bytes: bytes.byteLength };
  } catch (error) {
    if (error instanceof LocalApiError) throw error;
    return { ok: false, status: 502, error: String(error), code: "local_audio_put_failed" };
  }
}

function localApiErrorResponse(error) {
  if (error instanceof LocalApiError) {
    const status = error.code === "local_api_not_configured" ? 503 : 502;
    return json({ ok: false, online: false, error: error.message, code: error.code }, status);
  }
  throw error;
}

function errorResponse(error) {
  if (error instanceof LocalApiError) {
    return localApiErrorResponse(error);
  }
  if (
    error instanceof IntrastackObjectError ||
    error instanceof IntrastackAuditError ||
    error instanceof IntrastackAiError
  ) {
    return json({ error: error.message }, error.status || 500);
  }
  if (error instanceof Error && error.message && !(error instanceof TypeError)) {
    return json({ error: error.message }, 400);
  }
  return json({ error: "Something went wrong." }, 500);
}

// Deterministic hosted generation. Arrangement rules ported from
// python-kasa/examples/music_light_show.py. Beat tracking follows the
// autocorrelation + dynamic programming approach used by librosa/Ellis.
// It is an adaptation, not a bit-for-bit replacement for librosa's analysis.
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return n % 2 ? sorted[n >> 1] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
};
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

function validateFeatures(f, soundGroups) {
  if (!f || f.version !== 1 || !Number.isFinite(f.durationMs) || f.durationMs < 40 || f.durationMs > 1200000) {
    throw new Error("Invalid song duration or audio measurements.");
  }
  const hop = 256 / 22050 * 1000;
  if (!Number.isFinite(f.hopMs) || Math.abs(f.hopMs - hop) > 1e-6) throw new Error("Unsupported audio measurement interval.");
  const expected = Math.floor(f.durationMs / hop) + 1;
  if (!Array.isArray(f.onset)) throw new Error("Invalid audio measurements.");
  const keys = ["energy", "bass", "treble", "onset"];
  if (Array.isArray(f.vocal)) keys.push("vocal");
  for (const source of soundGroups ?? []) {
    if (source !== "off") keys.push(SOUND_GROUP_SOURCES.get(source).key);
  }
  for (const key of new Set(keys)) {
    const values = f[key];
    if (!Array.isArray(values) || Math.abs(values.length - expected) > 2 || values.length < 2 || values.length > 103362 ||
        values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
      throw new Error("Invalid audio measurements.");
    }
    if (values.length !== f.onset.length) throw new Error("Audio measurements must have matching lengths.");
  }
}

// Eight-second overlapping observations, reported in two-second regions.
// BPM is an estimate of the underlying pulse; note attacks are kept separate.
export function buildTempoMap(features) {
  const { onset, bass, energy, hopMs, durationMs } = features;
  const evidence = onset.map((value, i) => value * (.4 + .6 * bass[i]));
  const minLag = Math.max(2, Math.round(60000 / (240 * hopMs)));
  const maxLag = Math.round(60000 / (40 * hopMs));
  const map = [];
  let previousBpm = null;
  for (let fromMs = 0; fromMs < durationMs; fromMs += 2000) {
    const toMs = Math.min(durationMs, fromMs + 2000), center = (fromMs + toMs) / 2;
    const from = Math.max(0, Math.floor((center - 4000) / hopMs));
    const to = Math.min(onset.length, Math.ceil((center + 4000) / hopMs));
    const coreFrom = Math.floor(fromMs / hopMs), coreTo = Math.min(onset.length, Math.ceil(toMs / hopMs));
    let coreAttack = 0, coreEnergy = 0, peaks = 0;
    for (let i = coreFrom; i < coreTo; i += 1) {
      coreAttack = Math.max(coreAttack, onset[i]);
      coreEnergy = Math.max(coreEnergy, energy[i]);
    }
    for (let i = from + 1; i < to - 1; i += 1) {
      if (evidence[i] > 0 && evidence[i] > evidence[i - 1] && evidence[i] >= evidence[i + 1]) peaks += 1;
    }
    let best = null;
    if (coreAttack > .01 && coreEnergy >= .035 && peaks >= 4) {
      for (let lag = minLag; lag <= Math.min(maxLag, Math.floor((to - from) / 3)); lag += 1) {
        let cross = 0, left = 0, right = 0;
        // One frame of tolerance handles the analysis grid's 11.6 ms spacing.
        for (let i = from + lag; i < to; i += 1) {
          const a = evidence[i];
          const b = Math.max(evidence[i - lag], evidence[Math.max(from, i - lag - 1)], evidence[Math.min(to - 1, i - lag + 1)]);
          cross += a * b; left += a * a; right += b * b;
        }
        if (left <= 1e-10 || right <= 1e-10) continue;
        const correlation = Math.min(1, cross / Math.sqrt(left * right));
        const bpm = 60000 / (lag * hopMs);
        const prior = Math.exp(-.5 * (Math.log2(bpm / 120) / .9) ** 2);
        // Continuity resolves close half/double-time alternatives. It remains
        // a weak preference so a sustained tempo change can replace it.
        const continuity = previousBpm ? Math.exp(-.5 * (Math.log2(bpm / previousBpm) / .4) ** 2) : 1;
        const score = correlation * prior * (.85 + .15 * continuity);
        if (!best || score > best.score) best = { bpm, correlation, score };
      }
    }
    const confidence = best ? Math.round(best.correlation * Math.min(1, peaks / 8) * 100) / 100 : 0;
    const bpm = confidence >= .35 ? Math.round(best.bpm * 10) / 10 : null;
    map.push({ fromMs, toMs, bpm, confidence });
    previousBpm = bpm;
  }
  return smoothTempoOctaves(map);
}

// A lone region at half or double the tempo of two agreeing neighbours is an
// octave error, not a tempo change.
export function smoothTempoOctaves(map) {
  const original = map.map((entry) => entry.bpm);
  return map.map((entry, i) => {
    const before = original[i - 1], current = original[i], after = original[i + 1];
    if (!before || !current || !after) return entry;
    if (Math.abs(Math.log2(before / after)) > .1) return entry;
    if (Math.abs(Math.abs(Math.log2(current / before)) - 1) > .1) return entry;
    return { ...entry, bpm: Math.round(Math.sqrt(before * after) * 10) / 10 };
  });
}

function tempoAt(tempoMap, timeMs) {
  return tempoMap[Math.min(tempoMap.length - 1, Math.max(0, Math.floor(timeMs / 2000)))];
}

export function detectBeats(onset, hopMs, tempoMap = []) {
  const n = onset.length;
  let max = 0, sum = 0;
  for (const value of onset) { max = Math.max(max, value); sum += value; }
  if (max <= 1e-8 || n < 4) return [];
  const frameRate = 1000 / hopMs;
  const minLag = Math.max(2, Math.floor(frameRate * 60 / 240));
  const maxLag = Math.min(n - 1, Math.ceil(frameRate * 60 / 40));
  let period = 0, bestCorrelation = -Infinity;
  // A broad 120 BPM prior avoids choosing very slow multiples of the pulse.
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let correlation = 0;
    for (let i = lag; i < n; i += 1) correlation += onset[i] * onset[i - lag];
    const bpm = frameRate * 60 / lag;
    const score = correlation / (n - lag) * Math.exp(-.5 * Math.log2(bpm / 120) ** 2);
    if (score > bestCorrelation) { bestCorrelation = score; period = lag; }
  }
  if (!period || bestCorrelation <= 0) return [];
  const periods = new Int32Array(n).fill(period);
  for (const entry of tempoMap) {
    if (entry.bpm && entry.confidence >= .45) {
      periods.fill(Math.round(60000 / (entry.bpm * hopMs)),
        Math.max(0, Math.floor(entry.fromMs / hopMs)), Math.min(n, Math.ceil(entry.toMs / hopMs)));
    }
  }
  const average = sum / n;
  const deviation = Math.sqrt(onset.reduce((s, x) => s + (x - average) ** 2, 0) / Math.max(1, n - 1)) || 1;
  const local = new Float64Array(n), cumulative = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  // Gaussian onset smoothing, followed by a tempo-constrained best path.
  for (let i = 0; i < n; i += 1) {
    const localPeriod = periods[i], radius = Math.ceil(localPeriod / 4);
    for (let d = -radius; d <= radius; d += 1) {
      if (i + d >= 0 && i + d < n) local[i] += onset[i + d] / deviation * Math.exp(-.5 * (d * 32 / localPeriod) ** 2);
    }
  }
  let localMax = 0;
  for (const value of local) localMax = Math.max(localMax, value);
  let first = true;
  const penaltyCache = new Map();
  for (let i = 0; i < n; i += 1) {
    const localPeriod = periods[i];
    if (!penaltyCache.has(localPeriod)) {
      const penalties = new Float64Array(2 * localPeriod + 1);
      for (let gap = Math.round(localPeriod / 2); gap <= 2 * localPeriod; gap += 1) penalties[gap] = 100 * Math.log(gap / localPeriod) ** 2;
      penaltyCache.set(localPeriod, penalties);
    }
    const penalties = penaltyCache.get(localPeriod);
    let best = -Infinity, predecessor = -1;
    for (let gap = Math.round(localPeriod / 2); gap <= 2 * localPeriod && gap <= i; gap += 1) {
      const score = cumulative[i - gap] - penalties[gap];
      if (score > best) { best = score; predecessor = i - gap; }
    }
    cumulative[i] = local[i] + (predecessor >= 0 ? best : 0);
    if (first && local[i] < .01 * localMax) back[i] = -1;
    else { back[i] = predecessor; first = false; }
  }
  const maxima = [];
  for (let i = 1; i < n - 1; i += 1) {
    if (cumulative[i] > cumulative[i - 1] && cumulative[i] >= cumulative[i + 1]) maxima.push(cumulative[i]);
  }
  const threshold = maxima.length ? .5 * median(maxima) : 0;
  let tail = n - 1;
  while (tail > 0 && !(cumulative[tail] > cumulative[tail - 1] &&
         (tail === n - 1 || cumulative[tail] >= cumulative[tail + 1]) && cumulative[tail] >= threshold)) tail -= 1;
  const beats = [];
  for (let i = tail; i >= 0; i = back[i]) if (local[i] > 0) beats.push(i);
  return beats.reverse();
}

function beatFeatures(f, frames) {
  const radius = Math.floor(70 / f.hopMs);
  const sample = (values) => frames.map((frame) => {
    let max = 0;
    for (let i = Math.max(0, frame - radius); i <= Math.min(values.length - 1, frame + radius); i += 1) max = Math.max(max, values[i]);
    return max;
  });
  const normalize = (values) => {
    const sorted = [...values].sort((a, b) => a - b), at = .9 * (sorted.length - 1);
    const percentile = sorted[Math.floor(at)] * (1 - at % 1) + sorted[Math.ceil(at)] * (at % 1);
    return values.map((v) => Math.min(1, v / Math.max(percentile, 1e-8)));
  };
  const vocalSeries = Array.isArray(f.vocal) ? f.vocal : f.onset.map(() => 0);
  const [energy, bass, treble, strength, vocal] = [f.energy, f.bass, f.treble, f.onset, vocalSeries].map((v) => normalize(sample(v)));
  return frames.map((frame, i) => ({ time: frame * f.hopMs, energy: energy[i], bass: bass[i], treble: treble[i], strength: strength[i], vocal: vocal[i] }));
}

export function arrangeBeats(beats, durationMs, stepMs = 250, { mirror = true } = {}) {
  beats = beats.filter((b) => Number.isFinite(b.time) && b.time >= 0 && b.time < durationMs).sort((a, b) => a.time - b.time);
  if (beats.length < 2) return [];
  const scores = Array.from({ length: 4 }, (_, phase) => {
    const accents = beats.filter((b, i) => i % 4 === phase && b.energy > .05).map((b) => b.bass + .35 * b.strength);
    return accents.length ? mean(accents) : 0;
  });
  const phase = scores.indexOf(Math.max(...scores));
  const intervals = beats.slice(1).map((b, i) => b.time - beats[i].time).filter((x) => x > 0);
  if (!intervals.length) return [];
  const period = median(intervals);
  let stride = 1;
  while (period * stride < stepMs) stride *= 2;
  const phraseIds = beats.map((_, i) => Math.floor((i - phase) / 16));
  const phrases = new Map();
  beats.forEach((b, i) => {
    const id = phraseIds[i];
    if (!phrases.has(id)) phrases.set(id, []);
    phrases.get(id).push(b.energy);
  });
  const levels = new Map([...phrases].map(([id, values]) => [id, mean(values)]));
  const energies = [...levels.values()].sort((a, b) => a - b);
  const quiet = Math.min(energies[Math.floor(energies.length / 3)], .65 * energies.at(-1));
  const loud = energies[Math.floor(2 * energies.length / 3)];
  const mod = (x, n) => (x % n + n) % n;
  const channelCount = mirror ? 4 : 8;
  let states = Array(channelCount).fill(false);
  const last = Array(channelCount).fill(-Infinity), cues = [];
  beats.forEach((beat, index) => {
    let localStride = stride;
    if (beat.periodMs) {
      localStride = 1;
      while (beat.periodMs * localStride < stepMs) localStride *= 2;
    }
    if (mod(index - phase, localStride) || beat.time > durationMs - stepMs) return;
    const position = mod(index - phase, 16), count = position % 4;
    const phrase = phraseIds[index], level = levels.get(phrase);
    let desired, label;
    if (beat.energy < .035) { desired = Array(4).fill(false); label = "rest"; }
    else if (level <= quiet && loud - quiet > .08) {
      const channel = beat.treble > beat.bass + .15 ? [1, 2, 3, 0][count] : [0, 3, 2, 1][count];
      desired = Array.from({ length: 4 }, (_, i) => i === channel); label = "quiet / response";
    } else if (position >= 12) {
      const fill = [0b1000, 0b1010, 0b1110, 0b1111][count];
      desired = Array.from({ length: 4 }, (_, i) => Boolean(fill & (1 << (3 - i)))); label = "fill / build";
    } else if (level >= loud && count === 0) { desired = Array(4).fill(true); label = "lift / bar accent"; }
    else if (beat.bass >= .75 && beat.strength >= .65) {
      desired = [true, count % 2 === 1, true, count % 2 === 0]; label = "bass accent";
    } else if (beat.treble >= .75 && beat.treble > beat.bass) {
      desired = [count % 2 === 0, true, count % 2 === 1, true]; label = "bright accent";
    } else {
      const patterns = [[[true, false, false, true], [false, true, true, false]],
        [[true, true, false, false], [false, false, true, true]],
        [[true, false, true, false], [false, true, false, true]]];
      desired = patterns[mod(phrase, 3)][count % 2]; label = ["cross", "call / response", "woven"][mod(phrase, 3)];
    }
    if (!mirror) {
      // The upper bank answers upper-frequency attacks and phrase builds on
      // its own clock rather than copying the lower bank's rhythm patterns.
      let response = Array(4).fill(false);
      if (beat.energy >= .035) {
        if (label === "fill / build") response = response.map((_, i) => i < count);
        else if (beat.treble >= .6 && beat.treble >= beat.bass * .8) {
          const channel = mod(Math.floor((index - phase) / localStride) + phrase, 4);
          response[channel] = true;
        } else if (beat.strength >= .5 && count % 2 === 1) {
          response[mod(Math.floor(position / 2) + phrase, 4)] = true;
        }
      }
      desired = [...desired, ...response];
    }
    const next = desired.map((target, i) => beat.time - last[i] >= stepMs ? target : states[i]);
    if (next.some((v, i) => v !== states[i])) {
      next.forEach((v, i) => { if (v !== states[i]) last[i] = beat.time; });
      states = next; cues.push({ time: beat.time, outlets: states, label, beat: index - phase });
    }
  });
  if (cues.length && states.some(Boolean)) {
    const ending = Math.max(beats.at(-1).time, Math.max(...last) + stepMs);
    if (ending < durationMs) cues.push({ time: ending, outlets: Array(channelCount).fill(false), label: "ending / blackout", beat: beats.length - 1 - phase });
  }
  return cues;
}

// Drop backbone changes on beats with no new attack while the previous note is
// still sounding. Phrase starts, rests and the ending always survive.
export function holdSustainedNotes(cues, beats, tuning = generationTuning(.5)) {
  const byTime = new Map(beats.map((beat) => [beat.time, beat]));
  const kept = [];
  let heldEnergy = 0;
  for (const cue of cues) {
    const beat = byTime.get(cue.time);
    const structural = !beat || cue.label === "rest" || cue.label === "ending / blackout" || ((cue.beat % 16) + 16) % 16 === 0;
    if (!structural && kept.length && beat.strength < tuning.holdWeak && beat.energy >= tuning.holdSustain * heldEnergy) continue;
    kept.push(cue);
    if (beat) heldEnergy = beat.energy;
  }
  return kept;
}

export function cuesToProgram(cues, durationMs, { mirror = true } = {}) {
  const channels = Array.from({ length: 8 }, () => []), starts = Array(8).fill(null);
  for (const cue of [...cues, { time: durationMs, outlets: Array(mirror ? 4 : 8).fill(false) }]) {
    const time = Math.min(durationMs, Math.max(0, Math.round(cue.time)));
    const states = mirror ? [...cue.outlets, ...[...cue.outlets].reverse()] : cue.outlets;
    states.forEach((on, i) => {
      if (on && starts[i] === null) starts[i] = time;
      else if (!on && starts[i] !== null) {
        if (time - starts[i] >= 40) channels[i].push({ startMs: starts[i], durationMs: time - starts[i] });
        starts[i] = null;
      }
    });
  }
  return { version: 1, channels };
}

function generationTuning(smoothness) {
  const mix = (twitchy, smooth) => twitchy + (smooth - twitchy) * smoothness;
  return {
    localRatio: mix(.2, .5),
    songRatio: mix(.08, .22),
    holdWeak: mix(.15, .45),
    holdSustain: mix(.85, .55),
    release: mix(.7, .3),
  };
}

function readGenerationSetting(value, fallback, label) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${label} must be between 0 and 1.`);
  return value;
}

function onsetReference(onset, energy) {
  const peaks = [];
  for (let i = 1; i < onset.length - 1; i += 1) {
    if (energy[i] >= .035 && onset[i] > 0 && onset[i] > onset[i - 1] && onset[i] >= onset[i + 1]) peaks.push(onset[i]);
  }
  if (!peaks.length) return 0;
  peaks.sort((a, b) => a - b);
  return peaks[Math.floor(.95 * (peaks.length - 1))];
}

function accentReleaseMs({ energy, hopMs }, time, maxHoldMs, releaseRatio) {
  const start = Math.round(time / hopMs);
  const last = Math.min(energy.length - 1, start + Math.ceil(maxHoldMs / hopMs) + 4);
  let peak = 0;
  for (let i = start; i <= Math.min(last, start + 4); i += 1) peak = Math.max(peak, energy[i]);
  let i = start + 4;
  while (i < last && energy[i] >= releaseRatio * peak) i += 1;
  return i * hopMs;
}

// Keep the musical beat/phrase backbone, but look for real attacks between
// tracked beats. A beat tracker can choose half-time for a fast passage.
function detectFastAccentRuns(features, stepMs, tempoMap, tuning = generationTuning(.5)) {
  const { onset, energy, hopMs, durationMs } = features;
  const radius = Math.max(1, Math.round(500 / hopMs));
  const sums = new Float64Array(onset.length + 1);
  const squares = new Float64Array(onset.length + 1);
  for (let i = 0; i < onset.length; i += 1) {
    sums[i + 1] = sums[i] + onset[i];
    squares[i + 1] = squares[i] + onset[i] ** 2;
  }
  const wide = Math.round(1000 / hopMs);
  const reference = onsetReference(onset, energy);
  const candidates = [];
  const separation = stepMs / 2;
  for (let i = 1; i < onset.length - 1; i += 1) {
    if (energy[i] < .035 || onset[i] <= 0 || onset[i] <= onset[i - 1] || onset[i] < onset[i + 1]) continue;
    const from = Math.max(0, i - radius), to = Math.min(onset.length, i + radius + 1);
    const average = (sums[to] - sums[from]) / (to - from);
    const deviation = Math.sqrt(Math.max(0, (squares[to] - squares[from]) / (to - from) - average ** 2));
    if (onset[i] < average + .5 * deviation) continue;
    let localMax = 0;
    for (let j = Math.max(0, i - wide); j < Math.min(onset.length, i + wide + 1); j += 1) localMax = Math.max(localMax, onset[j]);
    if (onset[i] < tuning.localRatio * localMax || onset[i] < tuning.songRatio * reference) continue;
    const time = i * hopMs;
    if (time > durationMs - stepMs) continue;
    const previous = candidates.at(-1);
    // Allow one analysis frame of timing jitter, without creating faster relay
    // edges. The arrangement below enforces exact millisecond dwell times.
    if (previous && time - previous.time < separation - hopMs) {
      if (onset[i] > previous.strength) candidates[candidates.length - 1] = { time, strength: onset[i] };
    } else candidates.push({ time, strength: onset[i] });
  }
  const runs = [];
  let run = [];
  for (const accent of candidates) {
    if (run.length && accent.time - run.at(-1) >= stepMs - hopMs) {
      if (run.length >= 4) runs.push(run);
      run = [];
    }
    run.push(accent.time);
  }
  if (run.length >= 4) runs.push(run);
  // A fast run needs a consistent subdivision of a confident local beat.
  // Unrelated clustered attacks should not take over the phrase arrangement.
  return runs.filter((times) => {
    const ratios = [];
    for (let i = 1; i < times.length; i += 1) {
      const tempo = tempoAt(tempoMap, times[i]);
      if (tempo?.bpm && tempo.confidence >= .45) ratios.push((times[i] - times[i - 1]) * tempo.bpm / 60000);
    }
    if (ratios.length < 3 || ratios.length < .8 * (times.length - 1)) return false;
    const ratio = median(ratios);
    const subdivision = [2, 3, 4, 6, 8].find((division) => Math.abs(ratio - 1 / division) <= .12 / division);
    if (!subdivision) return false;
    return ratios.filter((value) => Math.abs(value - 1 / subdivision) <= .2 / subdivision).length >= .8 * ratios.length;
  });
}

export function interleaveFastAccents(cues, runs, durationMs, stepMs = 250, { mirror = true, features, tuning } = {}) {
  const combined = [];
  const channelCount = mirror ? 4 : 8, copies = mirror ? 2 : 1;
  let cursor = 0, baseline = Array(channelCount).fill(false), previousEnd = 0;
  // Mirroring doubles the pulse count. Reserve room for the backbone and for
  // held backbone pulses that may be split at each fast passage's boundaries.
  let budget = Math.max(0, MAX_PULSES - cuesToProgram(cues, durationMs, { mirror }).channels.reduce((n, channel) => n + channel.length, 0));
  let accentCount = 0;
  for (const run of runs) {
    const times = [];
    for (const time of run) {
      const start = Math.max(Math.round(time), times.length ? times.at(-1) + Math.ceil(stepMs / 2) : previousEnd);
      if (start > durationMs - stepMs || copies * (times.length + 1) + 8 > budget) break;
      times.push(start);
    }
    if (times.length < 4) continue;
    budget -= copies * times.length + 8;
    accentCount += times.length;
    const offTimes = times.map((time, index) => {
      const off = time + stepMs;
      if (!features) return off;
      const next = times[index + channelCount];
      const limit = Math.min(durationMs, time + 2 * stepMs, next === undefined ? Infinity : next - stepMs);
      return Math.max(off, Math.min(limit, accentReleaseMs(features, time, 2 * stepMs, tuning?.release ?? .5)));
    });
    const from = times[0], to = Math.max(...offTimes);
    while (cursor < cues.length && cues[cursor].time < from) {
      baseline = cues[cursor].outlets;
      combined.push(cues[cursor++]);
    }
    while (cursor < cues.length && cues[cursor].time <= to) baseline = cues[cursor++].outlets;
    const events = new Map();
    const add = (time, channel, on) => {
      if (!events.has(time)) events.set(time, []);
      events.get(time).push({ channel, on });
    };
    times.forEach((time, index) => {
      const channel = index % channelCount;
      add(time, channel, true);
      add(offTimes[index], channel, false);
    });
    const active = Array(channelCount).fill(false);
    for (const [time, changes] of [...events].sort(([a], [b]) => a - b)) {
      for (const { channel, on } of changes) active[channel] = on;
      combined.push({ time, outlets: [...active], label: "fast accent / rotating channels" });
    }
    combined.push({ time: to, outlets: [...baseline], label: "return to phrase" });
    previousEnd = to;
  }
  combined.push(...cues.slice(cursor));
  return { cues: enforceCueDwell(combined, durationMs, stepMs, channelCount), accentCount };
}

// Enforce ON and OFF dwell after rounding and at transitions between phrase
// patterns and fast passages. A newer target cancels a stale deferred change.
function enforceCueDwell(cues, durationMs, stepMs, channelCount = 4) {
  const targets = cues.map((cue) => ({ ...cue, time: Math.round(cue.time) }));
  targets.push({ time: durationMs, outlets: Array(channelCount).fill(false), label: "ending / blackout" });
  const current = Array(channelCount).fill(false), last = Array(channelCount).fill(-Infinity);
  const pending = Array(channelCount).fill(Infinity), result = [];
  let wanted = [...current], index = 0, label = "phrase";
  while (index < targets.length || pending.some(Number.isFinite)) {
    const time = Math.min(index < targets.length ? targets[index].time : Infinity, ...pending);
    while (index < targets.length && targets[index].time === time) {
      wanted = targets[index].outlets;
      label = targets[index++].label;
    }
    let changed = false;
    for (let channel = 0; channel < channelCount; channel += 1) {
      pending[channel] = Infinity;
      const target = wanted[channel] && time <= durationMs - stepMs;
      if (target === current[channel]) continue;
      const earliest = last[channel] + stepMs;
      if (time < earliest) pending[channel] = earliest;
      else {
        current[channel] = target;
        last[channel] = time;
        changed = true;
      }
    }
    if (changed) result.push({ time, outlets: [...current], label });
  }
  return result;
}

function vocalOnsetTimes(features, stepMs, follow) {
  const { vocal, hopMs, durationMs } = features;
  if (!Array.isArray(vocal) || follow <= 0) return [];
  const wide = Math.round(800 / hopMs);
  const peaks = [];
  for (let i = 1; i < vocal.length - 1; i += 1) {
    if (vocal[i] > 0 && vocal[i] > vocal[i - 1] && vocal[i] >= vocal[i + 1]) peaks.push(vocal[i]);
  }
  if (!peaks.length) return [];
  peaks.sort((a, b) => a - b);
  const reference = peaks[Math.floor(.9 * (peaks.length - 1))];
  const localRatio = .62 - follow * .2;
  const songRatio = .36 - follow * .12;
  const separation = stepMs;
  const times = [];
  for (let i = 1; i < vocal.length - 1; i += 1) {
    if (vocal[i] <= 0 || vocal[i] <= vocal[i - 1] || vocal[i] < vocal[i + 1]) continue;
    let localMax = 0;
    for (let j = Math.max(0, i - wide); j < Math.min(vocal.length, i + wide + 1); j += 1) localMax = Math.max(localMax, vocal[j]);
    if (vocal[i] < localRatio * localMax || vocal[i] < songRatio * reference) continue;
    const time = i * hopMs;
    if (time > durationMs - stepMs) continue;
    const previous = times.at(-1);
    if (previous !== undefined && time - previous < separation - hopMs) {
      if (vocal[i] > vocal[Math.round(previous / hopMs)]) times[times.length - 1] = time;
    } else times.push(time);
  }
  return times;
}

// Follow blends the drum backbone toward the vocal line. At 0 the backbone is
// unchanged. At 1, light changes stay at phrase boundaries and one light per syllable.
export function applyVocalFollow(cues, features, stepMs, follow, { mirror = true } = {}) {
  if (!(follow > 0) || !Array.isArray(features?.vocal)) return { cues, vocalCueCount: 0 };
  const channelCount = mirror ? 4 : 8;
  const lead = follow >= .85;
  const times = vocalOnsetTimes(features, stepMs, follow);
  const near = (time) => times.some((vocalTime) => Math.abs(vocalTime - time) <= stepMs * .6);
  const base = lead ? cues.filter((cue) => {
    const structural = cue.label === "rest" || cue.label === "ending / blackout" || ((cue.beat % 16) + 16) % 16 === 0;
    return structural || cue.beat === undefined || near(cue.time);
  }) : cues;
  let outlets = Array(channelCount).fill(false);
  const vocalCues = [];
  for (const time of times) {
    if (base.some((cue) => Math.abs(cue.time - time) < stepMs / 2)) continue;
    const previous = [...base, ...vocalCues].reduce((best, cue) => (cue.time <= time && (!best || cue.time >= best.time) ? cue : best), null);
    if (previous) outlets = previous.outlets;
    const channel = vocalCues.length % channelCount;
    const next = lead ? Array(channelCount).fill(false) : outlets.slice(0, channelCount);
    while (next.length < channelCount) next.push(false);
    next[channel] = lead ? true : !next[channel];
    if (!next.some(Boolean)) next[channel] = true;
    outlets = next;
    vocalCues.push({ time, outlets: [...outlets], label: "vocal phrase", beat: channel + 1 });
  }
  const merged = [...base, ...vocalCues].sort((a, b) => a.time - b.time || (a.label === "vocal phrase" ? 1 : -1));
  return { cues: merged, vocalCueCount: vocalCues.length };
}

const SOUND_GROUP_SOURCES = new Map([
  ["drums", { key: "bass" }],
  ["bass", { key: "bassBody", sustainThreshold: .18 }],
  ["voice", { key: "midBody", sustainThreshold: .16 }],
  ["bright", { key: "treble" }],
  ["snare", { key: "snareHit" }],
  ["pluck", { key: "pluckHit" }],
  ["warm", { key: "warmBody", sustainThreshold: .16 }],
  ["high", { key: "highBody", sustainThreshold: .16 }],
  ["piano", { key: "pianoNotes", notes: true }],
  ["celesta", { key: "celestaNotes", notes: true }],
  ["violin", { key: "violinNotes", notes: true }],
  ["melody", { key: "melodyNotes", notes: true }],
]);
const LEGACY_AUTO_SOURCES = [...SOUND_GROUP_SOURCES].filter(([, source]) => !source.notes).map(([id]) => id);
const MIRRORED_INSTRUMENT_SOURCES = ["drums", "bass", "voice", "bright", "piano", "celesta", "violin", "melody"];
const FREQUENCY_FOLLOW_MODES = ["automatic", "swells", "lead", "rhythm"];

function readSoundGroups(value, mirrorChannels) {
  if (value === undefined) return undefined;
  const validLength = Array.isArray(value) && (value.length === 4 || (!mirrorChannels && value.length === 8));
  if (!validLength || value.some((source) => source !== "off" && !SOUND_GROUP_SOURCES.has(source))) {
    throw new Error(mirrorChannels ? "Choose a sound for each light pair." : "Choose a sound for each channel.");
  }
  return value;
}

function cueHoldMs(stepMs, smoothness, attackLean, holdScale) {
  return Math.round(stepMs * (1 + .5 * smoothness * (1 - attackLean)) * holdScale);
}

function soundGroupPulses(features, values, stepMs, smoothness, {
  sustainThreshold, thresholdScale = 1, attackReference, attackLean = 0, sustainLean = 0, envelopeScale = 1,
  holdScale = 1, maxSustainMs = Infinity,
} = {}) {
  const { energy, hopMs, durationMs } = features;
  const sustained = sustainThreshold !== undefined;
  const reference = sustained ? 0 : attackReference ?? onsetReference(values, energy);
  if (!sustained && !reference) return [];
  const pulses = [];
  const minRestMs = Math.max(stepMs, Math.ceil(durationMs / Math.floor(MAX_PULSES / 8)) - stepMs);
  const smoothing = 1 - Math.exp(-hopMs / ((70 + 140 * smoothness) * envelopeScale));
  const attackHoldMs = cueHoldMs(stepMs, smoothness, attackLean, holdScale);
  const releaseRatio = .65 - .2 * sustainLean;
  const releaseThreshold = sustainThreshold * thresholdScale * releaseRatio;
  let envelope = 0, startMs = null, nextStartMs = 0, waitingForRelease = false;
  for (let i = 0; i < values.length; i += 1) {
    const time = Math.round(i * hopMs);
    if (time >= durationMs) break;
    if (sustained) {
      envelope += smoothing * ((energy[i] >= .025 ? values[i] : 0) - envelope);
      if (envelope < releaseThreshold) waitingForRelease = false;
      if (startMs !== null) {
        const cutoffMs = startMs + maxSustainMs;
        if (time >= cutoffMs || (time >= startMs + stepMs && envelope < releaseThreshold)) {
          const endMs = Math.min(time, cutoffMs);
          pulses.push({ startMs, durationMs: endMs - startMs });
          startMs = null;
          nextStartMs = endMs + minRestMs;
          waitingForRelease = envelope >= releaseThreshold;
        }
      } else if (!waitingForRelease && time >= nextStartMs && time + stepMs <= durationMs && envelope >= sustainThreshold * thresholdScale) {
        startMs = time;
      }
    } else if (time >= nextStartMs && time + stepMs <= durationMs && energy[i] >= .035 &&
        values[i] >= reference * .28 * thresholdScale && values[i] > (values[i - 1] ?? 0) && values[i] >= (values[i + 1] ?? 0)) {
      const holdMs = Math.min(attackHoldMs, durationMs - time);
      pulses.push({ startMs: time, durationMs: holdMs });
      nextStartMs = time + holdMs + minRestMs;
    }
  }
  if (startMs !== null) pulses.push({ startMs, durationMs: Math.min(durationMs - startMs, maxSustainMs) });
  return pulses;
}

function pulseOverlap(left, right) {
  let i = 0, j = 0, overlapMs = 0;
  while (i < left.length && j < right.length) {
    const a = left[i], b = right[j];
    const endA = a.startMs + a.durationMs, endB = b.startMs + b.durationMs;
    overlapMs += Math.max(0, Math.min(endA, endB) - Math.max(a.startMs, b.startMs));
    if (endA <= endB) i += 1;
    if (endB <= endA) j += 1;
  }
  return overlapMs;
}

function soundCandidates(features, source, values, stepMs, smoothness, sustainThreshold, response = .5, envelopeScale = 1) {
  const { durationMs, energy } = features;
  const sustained = sustainThreshold !== undefined;
  const attackLean = sustained ? 0 : Math.max(0, 1 - 2 * response);
  const sustainLean = sustained ? Math.max(0, 2 * response - 1) : 0;
  const usualMinPulses = Math.max(2, Math.ceil(durationMs / 25000));
  const minPulses = Math.ceil(usualMinPulses * (1 - .5 * sustainLean));
  const attackReference = sustained ? undefined : onsetReference(values, energy);
  const preference = .45 * (sustained ? 2 * response - 1 : 1 - 2 * response);
  const candidates = [];
  for (const thresholdScale of [.65, 1, 1.5, 2.25, 3.5, 5]) {
    const pulses = soundGroupPulses(features, values, stepMs, smoothness, {
      sustainThreshold, thresholdScale, attackReference, attackLean, sustainLean, envelopeScale,
    });
    if (pulses.length < minPulses ||
        pulses.some((pulse) => pulse.durationMs > Math.max(2 * stepMs, durationMs * (.35 + .5 * sustainLean)))) continue;
    const activeMs = pulses.reduce((sum, pulse) => sum + pulse.durationMs, 0);
    const duty = activeMs / durationMs;
    if (duty < .035 || duty > .60 + .30 * sustainLean) continue;
    candidates.push({
      source, pulses, activeMs, score: 1 - Math.abs(duty - (.24 + .24 * sustainLean)) + preference,
      trigger: sustained ? "sustained" : "hits",
    });
  }
  return candidates;
}

function similarCueStarts(left, right) {
  let i = 0, j = 0, matches = 0;
  while (i < left.length && j < right.length) {
    const difference = left[i].startMs - right[j].startMs;
    if (Math.abs(difference) <= 135) { matches += 1; i += 1; j += 1; }
    else if (difference < 0) i += 1;
    else j += 1;
  }
  return matches >= .86 * Math.min(left.length, right.length);
}

function chooseDistinctCues(candidates, count, lead = null, compareStarts = false) {
  const chosen = lead ? [lead] : [];
  while (chosen.length < count) {
    let best = null, bestScore = -Infinity;
    for (const candidate of candidates) {
      let penalty = 0;
      for (const previous of chosen) {
        if (candidate.source === previous.source || (compareStarts && similarCueStarts(candidate.pulses, previous.pulses))) {
          penalty = Infinity;
          break;
        }
        const overlap = pulseOverlap(candidate.pulses, previous.pulses);
        const similarity = overlap / (candidate.activeMs + previous.activeMs - overlap);
        const containment = overlap / Math.min(candidate.activeMs, previous.activeMs);
        if (similarity >= .65 || containment >= .86) {
          penalty = Infinity;
          break;
        }
        const leadPenalty = previous === lead ? .25 * overlap / candidate.activeMs : 0;
        penalty = Math.max(penalty, similarity / 2 + leadPenalty);
      }
      const score = candidate.score - penalty;
      if (score > bestScore) { best = candidate; bestScore = score; }
    }
    if (!best) break;
    chosen.push(best);
  }
  if (!chosen.length) throw new Error("Auto-pick found no distinct cues. Turn it off to choose sounds manually.");
  return chosen;
}

function channelsForCues(chosen, mirrored) {
  return Array.from({ length: 8 }, (_, index) =>
    chosen[mirrored ? Math.min(index, 7 - index) : index]?.pulses.map((pulse) => ({ ...pulse })) ?? [],
  );
}

function pickSoundGroups(features, stepMs, smoothness) {
  const candidates = LEGACY_AUTO_SOURCES.flatMap((source) => {
    const { key, sustainThreshold } = SOUND_GROUP_SOURCES.get(source);
    return soundCandidates(features, source, features[key], stepMs, smoothness, sustainThreshold);
  });
  const chosen = chooseDistinctCues(candidates, 4);
  const picks = Array.from({ length: 4 }, (_, index) => chosen[index]?.source ?? null);
  return { channels: channelsForCues(chosen, true), picks };
}

function validateFrequencyRanges(ranges) {
  let previousHigh = 0;
  for (const range of ranges) {
    if (!range || !Number.isInteger(range.lowHz) || !Number.isInteger(range.highHz) ||
        range.lowHz < 40 || range.highHz > 10100 || range.lowHz >= range.highHz || range.lowHz < previousHigh) {
      throw new Error("Invalid frequency range.");
    }
    previousHigh = range.highHz;
  }
}

function beatAlignment(pulses, beatsMs) {
  let beat = 0, aligned = 0;
  for (const { startMs } of pulses) {
    while (beat < beatsMs.length && beatsMs[beat] < startMs - 110) beat += 1;
    if (beat < beatsMs.length && beatsMs[beat] <= startMs + 110) aligned += 1;
  }
  return aligned / pulses.length;
}

function pickFrequencyRanges(features, count, stepMs, smoothness, response, profile, beatsMs) {
  const { frequencyBands, durationMs, energy, hopMs } = features;
  const stride = 4;
  if (!Array.isArray(frequencyBands) || frequencyBands.length > count) throw new Error("Invalid frequency analysis.");
  validateFrequencyRanges(frequencyBands);
  const frames = Math.ceil(energy.length / stride);
  const downsample = (values) => Array.from({ length: frames }, (_, i) => Math.max(...values.slice(i * stride, (i + 1) * stride)));
  const grid = { durationMs, energy: downsample(energy), hopMs: hopMs * stride };
  const validateValues = (values, length) => {
    if (!Array.isArray(values) || values.length !== length ||
        values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error("Invalid frequency analysis.");
  };
  let leadPulses = [];
  if (profile === "lead") {
    validateValues(features.leadPresence, energy.length);
    leadPulses = soundGroupPulses(grid, downsample(features.leadPresence), stepMs, smoothness, {
      sustainThreshold: .25, envelopeScale: 2,
    });
  }
  const leadMs = leadPulses.reduce((sum, pulse) => sum + pulse.durationMs, 0);
  const centerWeight = 1 - Math.abs(2 * response - 1);
  const cueResponse = profile === "swells" ? response + .22 * centerWeight
    : profile === "rhythm" ? response - .16 * centerWeight : response;
  const envelopeScale = profile === "swells" ? 2 + 2 * response : 1;
  const candidates = frequencyBands.flatMap(({ lowHz, highHz, level, hits }, source) => {
    for (const values of [level, hits]) {
      validateValues(values, frames);
    }
    const bandCandidates = [
      ...soundCandidates(grid, source, hits, stepMs, smoothness, undefined, cueResponse),
      ...soundCandidates(grid, source, level, stepMs, smoothness, .18, cueResponse, envelopeScale),
    ];
    const midLow = Math.max(lowHz, 350), midHigh = Math.min(highHz, 2800);
    const midShare = midHigh > midLow ? Math.log(midHigh / midLow) / Math.log(highHz / lowHz) : 0;
    for (const candidate of bandCandidates) {
      if (profile === "lead" && leadMs) {
        const agreement = 2 * pulseOverlap(candidate.pulses, leadPulses) / (candidate.activeMs + leadMs);
        candidate.leadScore = midShare * agreement * (candidate.trigger === "sustained" ? 1 : .7);
      }
      if (profile === "rhythm" && candidate.trigger === "hits") {
        candidate.score += .32 * beatAlignment(candidate.pulses, beatsMs) + (lowHz < 220 ? .14 : 0);
      }
    }
    return bandCandidates;
  });
  const lead = candidates.reduce((best, cue) => cue.leadScore > .22 &&
    (!best || cue.leadScore + .4 * cue.score > best.leadScore + .4 * best.score) ? cue : best, null);
  const chosen = chooseDistinctCues(candidates, count, lead).sort((a, b) => a.source - b.source);
  const frequencyRanges = Array.from({ length: count }, (_, index) => {
    const cue = chosen[index];
    if (!cue) return null;
    const { lowHz, highHz } = frequencyBands[cue.source];
    return { lowHz, highHz, trigger: cue.trigger };
  });
  return { channels: channelsForCues(chosen, count === 4), frequencyRanges };
}

function selectPitchedPulses(features, values, stepMs, holdMs, groups) {
  const { durationMs, hopMs } = features;
  const restMs = Math.max(stepMs, Math.ceil(durationMs / Math.floor(MAX_PULSES / 8)) - holdMs);
  const separationMs = Math.max(85, Math.ceil((holdMs + restMs) / groups));
  const notes = [];
  for (let frame = 0; frame < values.length; frame += 1) {
    const startMs = Math.round(frame * hopMs);
    if (startMs + stepMs > durationMs) break;
    if (values[frame] >= .022) notes.push({ startMs, weight: Math.sqrt(values[frame]) });
  }
  // Keep the strongest sequence that fits the rate limit for these groups.
  const scores = new Float64Array(notes.length + 1);
  const preceding = new Int32Array(notes.length);
  let previous = 0;
  for (const [index, note] of notes.entries()) {
    while (previous < index && notes[previous].startMs <= note.startMs - separationMs) previous += 1;
    preceding[index] = previous;
    scores[index + 1] = Math.max(scores[index], scores[previous] + note.weight);
  }
  const pulses = [];
  for (let index = notes.length - 1; index >= 0;) {
    if (scores[index + 1] > scores[index]) {
      const { startMs } = notes[index];
      pulses.push({ startMs, durationMs: Math.min(holdMs, durationMs - startMs) });
      index = preceding[index] - 1;
    } else {
      index -= 1;
    }
  }
  return pulses.reverse();
}

function manualGroupPulses(features, source, stepMs, smoothness, response, groupCount) {
  const attackLean = Math.max(0, 1 - 2 * response);
  const sustainLean = Math.max(0, 2 * response - 1);
  const holdScale = 1 + 1.2 * sustainLean;
  const { key, sustainThreshold, notes } = SOUND_GROUP_SOURCES.get(source);
  if (notes) {
    const holdMs = cueHoldMs(stepMs, smoothness, attackLean, holdScale);
    return selectPitchedPulses(features, features[key], stepMs, holdMs, groupCount);
  }
  return soundGroupPulses(features, features[key], stepMs, smoothness, {
    sustainThreshold, attackLean, sustainLean, holdScale,
    maxSustainMs: attackLean ? Math.round(stepMs / attackLean) : Infinity,
    envelopeScale: 1 - .65 * attackLean,
  });
}

function suggestInstrumentGroups(features, sources, stepMs, smoothness, response, count) {
  const candidates = [];
  const { durationMs, instrumentEvidence } = features;
  const minPulses = Math.max(2, Math.ceil(durationMs / 30000));
  for (const source of sources) {
    const namedInstrument = source === "piano" || source === "celesta" || source === "violin";
    const confidence = namedInstrument ? readGenerationSetting(instrumentEvidence?.[source], 0, "Instrument evidence") : 0;
    if (namedInstrument && confidence < .23) continue;
    const pulses = manualGroupPulses(features, source, stepMs, smoothness, response, 1);
    if (pulses.length < minPulses) continue;
    const activeMs = pulses.reduce((sum, pulse) => sum + pulse.durationMs, 0);
    const duty = activeMs / durationMs;
    if (duty < .025 || duty > .72) continue;
    candidates.push({ source, pulses, activeMs, score: 1 - Math.abs(duty - .24) + .48 * confidence });
  }
  if (!candidates.length) throw new Error("No distinct instrument cues found. Choose assignments manually.");
  const chosen = chooseDistinctCues(candidates, count, null, true);
  return Array.from({ length: count }, (_, index) => chosen[index]?.source ?? "off");
}

function arrangeSoundGroups(features, soundGroups, stepMs, mirrorChannels, smoothness, response) {
  const channels = Array.from({ length: 8 }, () => []);
  for (const source of new Set(soundGroups)) {
    if (source === "off") continue;
    const assigned = soundGroups.flatMap((sound, index) => sound === source ? [index] : []);
    const pulses = manualGroupPulses(features, source, stepMs, smoothness, response, assigned.length);
    if (SOUND_GROUP_SOURCES.get(source).notes) {
      for (const [index, pulse] of pulses.entries()) {
        const channel = assigned[index % assigned.length];
        channels[channel].push(pulse);
        if (mirrorChannels) channels[7 - channel].push({ ...pulse });
      }
      continue;
    }
    if (mirrorChannels) {
      for (const index of assigned) {
        channels[index] = pulses.map((pulse) => ({ ...pulse }));
        channels[7 - index] = pulses.map((pulse) => ({ ...pulse }));
      }
    } else {
      for (const [index, pulse] of pulses.entries()) channels[assigned[index % assigned.length]].push(pulse);
    }
  }
  if (soundGroups.some((source) => source !== "off") && !channels.some((pulses) => pulses.length)) {
    throw new Error("No usable sounds detected for these groups.");
  }
  return channels;
}

export function generateFromFeatures(features, stepMs = 250, mirrorChannels = true, settings = {}) {
  if (typeof mirrorChannels !== "boolean") throw new Error("Mirror channels must be true or false.");
  const sources = readSoundGroups(settings.soundGroups, mirrorChannels);
  // Earlier versions assigned one sound to each adjacent pair even with mirroring off.
  let soundGroups = !mirrorChannels && sources?.length === 4
    ? sources.flatMap((source) => [source, source]) : sources;
  const autoSoundGroups = settings.autoSoundGroups === true;
  const autoAssignInstruments = settings.autoAssignInstruments === true;
  if (autoAssignInstruments && (!soundGroups || autoSoundGroups)) {
    throw new Error("Auto-assign instruments is available with manual Sound groups.");
  }
  const instrumentSources = mirrorChannels ? MIRRORED_INSTRUMENT_SOURCES : [...SOUND_GROUP_SOURCES.keys()];
  const dynamicRanges = autoSoundGroups && features?.frequencyBands !== undefined;
  if (autoSoundGroups && (!soundGroups || (!dynamicRanges && !mirrorChannels))) throw new Error("Auto-pick needs sound groups and frequency analysis.");
  validateFeatures(features, dynamicRanges ? null : autoSoundGroups ? LEGACY_AUTO_SOURCES
    : autoAssignInstruments ? instrumentSources : soundGroups);
  if (![250, 500, 1000].includes(stepMs)) throw new Error("Choose a valid switching interval.");
  const smoothness = readGenerationSetting(settings.smoothness, .5, "Smoothness");
  const follow = readGenerationSetting(settings.follow, 0, "Follow");
  const frequencyResponse = readGenerationSetting(settings.frequencyResponse, .5, "Attack to sustain");
  const frequencyFollow = settings.frequencyFollow ?? "automatic";
  if (!FREQUENCY_FOLLOW_MODES.includes(frequencyFollow) || (frequencyFollow !== "automatic" && !dynamicRanges)) {
    throw new Error("Choose a valid Follow setting for fitted frequency ranges.");
  }
  const tempoMap = buildTempoMap(features);
  const frames = detectBeats(features.onset, features.hopMs, tempoMap);
  const analysis = {
    version: 1, mirrorChannels, smoothness, follow, tempoMap,
    beatsMs: frames.map((frame) => Math.round(frame * features.hopMs)).filter((time) => time <= features.durationMs),
  };
  if (soundGroups) {
    if (autoAssignInstruments) {
      soundGroups = suggestInstrumentGroups(features, instrumentSources, stepMs, smoothness, frequencyResponse, mirrorChannels ? 4 : 8);
    }
    const automatic = dynamicRanges ? pickFrequencyRanges(features, mirrorChannels ? 4 : 8, stepMs, smoothness, frequencyResponse, frequencyFollow, analysis.beatsMs)
      : autoSoundGroups ? pickSoundGroups(features, stepMs, smoothness) : null;
    const channels = automatic?.channels ?? arrangeSoundGroups(features, soundGroups, stepMs, mirrorChannels, smoothness, frequencyResponse);
    return {
      durationMs: features.durationMs,
      program: { version: 1, channels, analysis: {
        ...analysis, soundGroups,
        ...(automatic?.picks ? { autoSoundGroups: automatic.picks } : {}),
        ...(automatic?.frequencyRanges ? { frequencyRanges: automatic.frequencyRanges, frequencyFollow } : {}),
        ...(dynamicRanges || settings.frequencyResponse !== undefined ? { frequencyResponse } : {}),
      } },
      generation: { algorithm: dynamicRanges ? "adaptive-frequency-v1" : "sound-groups-v3", mirrorChannels, smoothness, minDwellMs: stepMs },
    };
  }
  const tuning = generationTuning(smoothness);
  // A voice-led show should not let hat runs take the phrase away from the lyric.
  if (follow > 0) {
    tuning.localRatio = Math.min(.8, tuning.localRatio + follow * .25);
    tuning.songRatio = Math.min(.5, tuning.songRatio + follow * .12);
  }
  const beats = beatFeatures(features, frames).map((beat) => {
    const tempo = tempoAt(tempoMap, beat.time);
    return { ...beat, periodMs: tempo?.bpm && tempo.confidence >= .45 ? 60000 / tempo.bpm : undefined };
  });
  const backbone = holdSustainedNotes(arrangeBeats(beats, features.durationMs, stepMs, { mirror: mirrorChannels }), beats, tuning);
  const followed = applyVocalFollow(backbone, features, stepMs, follow, { mirror: mirrorChannels });
  const { cues, accentCount } = interleaveFastAccents(followed.cues, detectFastAccentRuns(features, stepMs, tempoMap, tuning), features.durationMs, stepMs, { mirror: mirrorChannels, features, tuning });
  if (!cues.length) throw new Error("No usable beats detected. Try a longer or more rhythmic song.");
  const program = cuesToProgram(cues, features.durationMs, { mirror: mirrorChannels });
  program.analysis = analysis;
  return { durationMs: features.durationMs, program,
    generation: { algorithm: "beat-phrase-v6", mirrorChannels, smoothness, follow, minDwellMs: stepMs, beatCount: beats.length, cueCount: cues.length, interleavedAccentCount: accentCount, vocalCueCount: followed.vocalCueCount } };
}

/**
 * Local player → cloud: POST /__intrastack/webhooks/playback
 * Body HMAC-SHA256 hex in X-Lightshow-Signature (secret: LAPTOP_WEBHOOK_SECRET).
 */
export const intrastackWebhooks = defineWebhooks([
  {
    name: "playback",
    description: "Local lightshow player reports track/playlist progress so the house can continue without an open browser tab",
    secret: "LAPTOP_WEBHOOK_SECRET",
    methods: ["POST"],
    async handler({ request, env }) {
      const secret = env.LAPTOP_WEBHOOK_SECRET;
      if (!secret) {
        return json({ error: "LAPTOP_WEBHOOK_SECRET is not set." }, 503);
      }
      const payload = await request.text();
      const signature = request.headers.get("X-Lightshow-Signature") || "";
      const expected = await hmacSha256Hex(secret, payload);
      if (!signature || !timingSafeEqual(signature, expected)) {
        return new Response("Invalid signature", { status: 401 });
      }
      let body;
      try {
        body = JSON.parse(payload);
      } catch {
        return json({ error: "Expected JSON body." }, 400);
      }
      const status =
        body && typeof body === "object" && body.status && typeof body.status === "object"
          ? body.status
          : body && typeof body === "object"
            ? body
            : null;
      if (!status) return json({ error: "Expected a status object." }, 400);
      try {
        // A durable start notification may arrive after the player has moved on.
        // Record it without applying its stale queue state.
        if (body?.reason === "track_started") await recordPlayEvent(env, status.playEvent);
        else await advanceFromLaptopStatus(env, status);
      } catch (error) {
        console.warn("playback webhook:", error?.message || error);
        return json({ ok: false, error: error?.message || "Could not advance playback." }, 502);
      }
      const hardStopped = await isHardStopped(env);
      return json({
        ok: true,
        hardStopped,
        reason: typeof body?.reason === "string" ? body.reason : null,
      });
    },
  },
]);

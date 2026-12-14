import { loadPlayHistory } from "./play-history.js";
import { PerformanceTake, PerformanceMonitor, PERFORMANCE_KEYS, replacePerformanceRange } from "./performance-recorder.js";
import { analyzeAudio } from "./audio-analysis.js";
import { applyDwell } from "./dwell.js";
import { HousePreview } from "./house-preview.js";
let housePreview;
const CHANNEL_COLORS = ["#c41e3a", "#1f6b45", "#f0b429", "#f6f1e6", "#7ec8e3", "#9b1b30", "#0d5c3d", "#e8a317"];
const PULSE_MS = Array(8).fill(500);
const QUEUE_POLL_MS = 10000;
const LIGHTS_POLL_MS = 8000;
const LISTEN_LEAD_MS = 0;
const LISTEN_SYNC_INTERVAL_MS = 1000;
const LISTEN_DRIFT_MS = 250;
const LISTEN_SEEK_DRIFT_MS = 4000;
const LISTEN_SEEK_COOLDOWN_MS = 15000;
const LISTEN_BUFFER_SEC = 1.5;

const audio = document.querySelector("#audio");
const listenAudio = document.querySelector("#listen-audio");
const els = {
  autoShuffleControls: document.querySelector("#auto-shuffle-controls"),
  autoShuffleToggle: document.querySelector("#auto-shuffle-toggle"),
  autoShuffleHint: document.querySelector("#auto-shuffle-hint"),
  menuToggle: document.querySelector("#menu-toggle"),
  menu: document.querySelector("#main-menu"),
  libraryView: document.querySelector("#library-view"),
  viewLibrary: document.querySelector("#view-library"),
  expandQueue: document.querySelector("#expand-queue"),
  queueCount: document.querySelector("#queue-count"),
  liveBanner: document.querySelector("#live-banner"),
  listenLive: document.querySelector("#listen-live"),
  liveBannerLabel: document.querySelector("#live-banner-label"),
  bottomPlayer: document.querySelector("#bottom-player"),
  playerTitle: document.querySelector("#player-title"),
  playerArtist: document.querySelector("#player-artist"),
  playerListen: document.querySelector("#player-listen"),
  playerElapsed: document.querySelector("#player-elapsed"),
  playerDuration: document.querySelector("#player-duration"),
  playerProgress: document.querySelector("#player-progress"),
  jukeboxView: document.querySelector("#jukebox-view"),
  designView: document.querySelector("#design-view"),
  mapView: document.querySelector("#map-view"),
  viewJukebox: document.querySelector("#view-jukebox"),
  viewDesign: document.querySelector("#view-design"),
  viewMap: document.querySelector("#view-map"),
  viewHistory: document.querySelector("#view-history"),
  historyView: document.querySelector("#history-view"),
  signIn: document.querySelector("#sign-in"),
  sessionLabel: document.querySelector("#session-label"),
  localStatus: document.querySelector("#local-status"),
  localStatusLabel: document.querySelector("#local-status-label"),
  lightsBootModal: document.querySelector("#lights-boot-modal"),
  catalogSearch: document.querySelector("#catalog-search"),
  catalogList: document.querySelector("#catalog-list"),
  queueList: document.querySelector("#queue-list"),
  nowPlaying: document.querySelector("#now-playing"),
  soundtrackHead: document.querySelector("#soundtrack-head"),
  browseLibrary: document.querySelector("#browse-library"),
  refreshQueue: document.querySelector("#refresh-queue"),
  jukeboxStatus: document.querySelector("#jukebox-status"),
  mapToggles: document.querySelector("#map-toggles"),
  mapAllOff: document.querySelector("#map-all-off"),
  mapAllOn: document.querySelector("#map-all-on"),
  mapStatus: document.querySelector("#map-status"),
  dropzone: document.querySelector("#dropzone"),
  editor: document.querySelector("#editor"),
  file: document.querySelector("#file-input"),
  browse: document.querySelector("#browse"),
  title: document.querySelector("#title"),
  artist: document.querySelector("#artist"),
  play: document.querySelector("#play"),
  playSplit: document.querySelector("#play-split"),
  playWhere: document.querySelector("#play-where"),
  playWhereLabel: document.querySelector("#play-where-label"),
  playWhereMenu: document.querySelector("#play-where-menu"),
  playOptions: [...document.querySelectorAll("#play-where-menu [data-output]")],
  selectionReadout: document.querySelector('#selection-readout'),
  selectionClear: document.querySelector('#selection-clear'),
  selectionRecord: document.querySelector('#selection-record'),
  performanceMirror: document.querySelector('#performance-mirror'),
  performanceMirrorHint: document.querySelector('#performance-mirror-hint'),
  performancePanel: document.querySelector('#performance-panel'),
  performanceRecord: document.querySelector('#performance-record'),
  performanceStop: document.querySelector('#performance-stop'),
  performanceUndo: document.querySelector('#performance-undo'),
  performanceHouse: document.querySelector('#performance-house'),
  performanceStatus: document.querySelector('#performance-status'),
  performanceKeys: [...document.querySelectorAll('[data-performance-key]')],
  clock: document.querySelector("#clock"),
  tempoReadout: document.querySelector("#tempo-readout"),
  unsaved: document.querySelector("#unsaved"),
  save: document.querySelector("#save"),
  regenerate: document.querySelector("#regenerate"),
  undoRegenerate: document.querySelector("#undo-regenerate"),
  generationMode: document.querySelector("#generation-mode"),
  arrangedGenerationHint: document.querySelector("#arranged-generation-hint"),
  arrangedAccentHint: document.querySelector("#arranged-accent-hint"),
  generationFollowControl: document.querySelector("#generation-follow-control"),
  soundGroupPanel: document.querySelector("#sound-groups"),
  soundChannelControls: document.querySelector("#sound-channel-controls"),
  soundPairControls: document.querySelector("#sound-pair-controls"),
  soundChannelHint: document.querySelector("#sound-channel-hint"),
  soundPairHint: document.querySelector("#sound-pair-hint"),
  pitchedSoundHint: document.querySelector("#pitched-sound-hint"),
  autoAssignInstrumentsControl: document.querySelector("#auto-assign-instruments-control"),
  autoAssignInstruments: document.querySelector("#auto-assign-instruments"),
  autoSoundGroupsControl: document.querySelector("#auto-sound-groups-control"),
  autoSoundGroups: document.querySelector("#auto-sound-groups"),
  autoSoundGroupsHint: document.querySelector("#auto-sound-groups-hint"),
  autoSoundGroupPicks: document.querySelector("#auto-sound-group-picks"),
  frequencyFollowControl: document.querySelector("#frequency-follow-control"),
  frequencyFollow: document.querySelector("#frequency-follow"),
  frequencyFollowHint: document.querySelector("#frequency-follow-hint"),
  frequencyResponseControl: document.querySelector("#frequency-response-control"),
  frequencyResponse: document.querySelector("#frequency-response"),
  frequencyResponseReadout: document.querySelector("#frequency-response-readout"),
  frequencyResponseHint: document.querySelector("#frequency-response-hint"),
  generationStep: document.querySelector("#generation-step"),
  generationSmoothness: document.querySelector("#generation-smoothness"),
  generationSmoothnessReadout: document.querySelector("#generation-smoothness-readout"),
  generationFollow: document.querySelector("#generation-follow"),
  generationFollowReadout: document.querySelector("#generation-follow-readout"),
  preview: [...document.querySelectorAll(".section")],
  housePreview: document.querySelector('#house-preview'),
  bulbPreview: document.querySelector('#preview'),
  waveform: document.querySelector("#waveform"),
  lanes: document.querySelector("#lanes"),
  timingForm: document.querySelector("#timing-form"),
  timingControls: document.querySelector("#timing-controls"),
  saveTiming: document.querySelector("#save-timing"),
  reloadTiming: document.querySelector("#reload-timing"),
  timingStatus: document.querySelector("#timing-status"),
  audioDelay: document.querySelector("#audio-delay"),
  audioDelayReadout: document.querySelector("#audio-delay-readout"),
  dwell: document.querySelector("#dwell"),
  dwellReadout: document.querySelector("#dwell-readout"),
  undoDwell: document.querySelector("#undo-dwell"),
  channelOffsets: [...document.querySelectorAll("[data-channel-offset]")],
  channelReadouts: [...document.querySelectorAll("[data-channel-readout]")],
  feedback: document.querySelector("#feedback"),
  tweakForm: document.querySelector("#tweak-form"),
  tweak: document.querySelector("#tweak"),
  status: document.querySelector("#status"),
  library: document.querySelector("#library-list"),
  newShow: document.querySelector("#new-show"),
};

const state = {
  id: null,
  title: "",
  artist: "",
  durationMs: 0,
  peaks: [],
  program: emptyProgram(),
  dwellMs: 0,
  dwellBackup: null,
  dwellBase: null,
  audioDelayMs: 0,
  turnOnLagMs: zeroTurnOnLags(),
  timingLoaded: false,
  timingDirty: false,
  timingBusy: false,
  file: null,
  objectUrl: null,
  dirty: false,
  busy: false,
  regenerationBackup: null,
  recordingSelection: null,
  performanceRange: null,
  performanceBase: null,
  performanceMirrored: storedPerformanceMirroring(),
  soundGroupsMirrored: false,
  performanceMode: 'idle',
  performanceToken: 0,
  performanceTake: null,
  performanceBackup: null,
  performanceMonitor: null,
  performanceHeartbeat: 0,
  shows: [],
  token: 0,
  raf: 0,
  signedIn: false,
  admin: false,
  view: "jukebox",
  catalog: [],
  queue: [],
  searchTimer: 0,
  jukeboxStatusTimer: 0,
  queueTimer: 0,
  queueRequest: 0,
  queueBusy: false,
  queueAction: null,
  queueExpanded: false,
  playingQueueId: null,
  playlistActive: false,
  audioPlaying: false,
  hardStopped: false,
  autoShuffleEnabled: true,
  autoShuffleBusy: false,
  endsAtMs: null,
  trackDurationMs: null,
  playlistShowId: null,
  listening: false,
  listenShowId: null,
  listenEndsAtMs: null,
  listenDurationMs: 0,
  listenSyncTimer: 0,
  listenLastSeekMs: 0,
  listenBuffering: false,
  listenBusy: false,
  pendingQueue: null,
  lightsOnline: null,
  lightsSync: 0,
  lightsTimer: 0,
  channelCount: 8,
  channelMap: identityChannelMap(),
  mapChannels: Array(8).fill(false),
  mapBusy: false,
  output: storedPlayOutput(),
  housePlaying: false,
  houseSession: false,
  housePositionMs: 0,
  houseStartedAt: 0,
};

function closeNavigation() {
  els.menu.hidden = true;
  els.menuToggle.setAttribute("aria-expanded", "false");
  els.menuToggle.setAttribute("aria-label", "Open navigation");
}
els.menuToggle.addEventListener("click", () => {
  const open = els.menu.hidden;
  els.menu.hidden = !open;
  els.menuToggle.setAttribute("aria-expanded", String(open));
  els.menuToggle.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
});
document.addEventListener("click", (event) => {
  if (!els.menu.contains(event.target) && !els.menuToggle.contains(event.target)) closeNavigation();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !els.menu.hidden) {
    closeNavigation();
    els.menuToggle.focus();
  }
});
els.viewLibrary.addEventListener("click", () => showView("library"));
els.browseLibrary.addEventListener("click", () => showView("library"));
els.expandQueue.addEventListener("click", () => {
  state.queueExpanded = !state.queueExpanded;
  renderQueue();
});
function toggleLiveListening() {
  const playing = resolveNowPlaying();
  if (state.listening) stopListening();
  else if (playing) startListening(playing);
}
els.listenLive.addEventListener("click", toggleLiveListening);
els.playerListen.addEventListener("click", toggleLiveListening);
setInterval(updatePlayerProgress, 500);

els.viewHistory.addEventListener("click", () => showView("history"));
els.viewJukebox.addEventListener("click", () => showView("jukebox"));
els.viewDesign.addEventListener("click", () => {
  if (!state.admin) return;
  showView("design");
});
els.viewMap.addEventListener("click", () => {
  if (!state.admin) return;
  showView("map");
});
els.mapAllOn.addEventListener("click", () => setMapChannels(Array(state.channelCount).fill(true), "All lights on.", "on"));
els.mapAllOff.addEventListener("click", () => setMapChannels(Array(state.channelCount).fill(false), "All lights off.", "off"));
els.autoShuffleToggle.addEventListener("click", toggleAutoShuffle);
els.refreshQueue.addEventListener("click", () => refreshQueue());
els.catalogSearch.addEventListener("input", () => {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => refreshCatalog(), 250);
});
window.addEventListener("intrastack:access-changed", () => {
  loadSession().then(() => {
    if (state.pendingQueue) {
      const pending = state.pendingQueue;
      state.pendingQueue = null;
      queueSong(pending.showId, pending.next);
    }
  });
});

els.browse.addEventListener("click", () => els.file.click());
els.file.addEventListener("change", () => {
  const file = els.file.files?.[0];
  if (file) openFile(file);
  els.file.value = "";
});
els.dropzone.addEventListener("click", (event) => {
  if (event.target === els.browse) return;
  els.file.click();
});
els.dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") els.file.click();
});
window.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (state.view !== "design" || !state.admin) return;
  els.dropzone.classList.add("hot");
});
window.addEventListener("dragleave", () => els.dropzone.classList.remove("hot"));
window.addEventListener("drop", (event) => {
  event.preventDefault();
  els.dropzone.classList.remove("hot");
  if (state.view !== "design" || !state.admin) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) openFile(file);
});

els.play.addEventListener("click", togglePlay);
els.playWhere.addEventListener("click", () => {
  setPlayMenuOpen(els.playWhere.getAttribute("aria-expanded") !== "true");
});
for (const option of els.playOptions) {
  option.addEventListener("click", () => setOutput(option.dataset.output));
}
document.addEventListener("click", (event) => {
  if (els.playSplit.contains(event.target)) return;
  setPlayMenuOpen(false);
});
els.save.addEventListener("click", saveShow);
els.regenerate.addEventListener("click", () => regenerateShow());
els.autoAssignInstruments.addEventListener("click", () => regenerateShow(true));
els.undoRegenerate.addEventListener("click", undoRegeneration);
els.generationSmoothness.addEventListener("input", renderGenerationReadouts);
els.generationFollow.addEventListener("input", renderGenerationReadouts);
const pitchedSoundSources = [
  ["piano", "Piano"],
  ["celesta", "Celesta"],
  ["violin", "Violin"],
  ["melody", "Melody"],
];
const soundSources = [
  ["drums", "Kick-like hits"],
  ["bass", "Bass · sustained lows"],
  ["voice", "Voice · midrange"],
  ["bright", "Cymbal-like hits"],
  ["snare", "Snare-like hits"],
  ["pluck", "Plucked-note attacks"],
  ["warm", "Sustained low mids"],
  ["high", "Sustained high mids"],
  ...pitchedSoundSources,
  ["off", "Off"],
];
const mirroredSoundSources = [
  ["drums", "Drums · low hits"],
  soundSources[1],
  soundSources[2],
  ["bright", "Bright sounds · high hits"],
  ...pitchedSoundSources,
  ["off", "Off"],
];
function createSoundAssignments(container, mirrored) {
  const sources = mirrored ? mirroredSoundSources : soundSources;
  return sources.slice(0, mirrored ? 4 : 8).map(([defaultSource], index) => {
    const label = document.createElement("label");
    label.textContent = mirrored ? `Lights ${index + 1} + ${8 - index}` : `Light ${index + 1}`;
    const select = document.createElement("select");
    for (const [value, name] of sources) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = name;
      select.append(option);
    }
    select.value = defaultSource;
    label.append(select);
    container.append(label);
    return select;
  });
}
const soundChannelAssignments = createSoundAssignments(els.soundChannelControls, false);
const soundPairAssignments = createSoundAssignments(els.soundPairControls, true);
els.autoSoundGroups.addEventListener("change", syncControls);
els.frequencyFollow.addEventListener("change", renderFrequencyFollow);
els.frequencyResponse.addEventListener("input", renderFrequencyResponse);
els.generationMode.addEventListener("change", () => {
  state.performanceMirrored = els.generationMode.value === "sound-groups"
    ? state.soundGroupsMirrored : storedPerformanceMirroring();
  syncControls();
});
els.newShow.addEventListener("click", resetEditor);
els.title.addEventListener("input", () => {
  state.title = els.title.value;
  markDirty();
});
els.artist.addEventListener("input", () => {
  state.artist = els.artist.value;
  markDirty();
});
els.audioDelay.addEventListener("input", () => {
  state.audioDelayMs = Number(els.audioDelay.value);
  markTimingDirty();
  renderOffsets();
});
els.dwell.addEventListener("focus", beginDwellGesture);
els.dwell.addEventListener("pointerdown", beginDwellGesture);
els.dwell.addEventListener("input", previewDwell);
els.dwell.addEventListener("change", endDwellGesture);
els.dwell.addEventListener("blur", endDwellGesture);
els.undoDwell.addEventListener("click", undoDwell);
for (const input of els.channelOffsets) {
  input.addEventListener("input", () => {
    const index = Number(input.dataset.channelOffset);
    state.turnOnLagMs[index] = Number(input.value);
    markTimingDirty();
    renderOffsets();
  });
}
els.timingForm.addEventListener("submit", (event) => {
  event.preventDefault();
  saveTiming();
});
els.reloadTiming.addEventListener("click", loadTiming);
els.tweakForm.addEventListener("submit", (event) => {
  event.preventDefault();
  tweakShow();
});
els.waveform.addEventListener("pointerdown", selectWaveformRange);
els.lanes.addEventListener("pointerdown", onLanePointerDown);
audio.addEventListener("play", () => {
  renderPlayLabel();
  if (state.output !== "house") startLoop();
});
audio.addEventListener("pause", () => {
  renderPlayLabel();
  if (!state.housePlaying) stopLoop();
  paint();
});
audio.addEventListener("ended", () => {
  renderPlayLabel();
  if (!state.housePlaying) stopLoop();
  paint();
});
audio.addEventListener("error", () => setStatus("The song could not be played."));
if (listenAudio) {
  listenAudio.addEventListener("waiting", () => {
    state.listenBuffering = true;
    listenAudio.playbackRate = 1;
  });
  listenAudio.addEventListener("playing", () => { state.listenBuffering = false; });
  listenAudio.addEventListener("ended", () => {
    if (state.listening) stopListening("Song finished.");
  });
}
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setPlayMenuOpen(false);
  if (event.code !== "Space") return;
  if (performanceActive()) { event.preventDefault(); stopPerformance(); return; }
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "BUTTON") return;
  if (state.view !== "design" || els.editor.hidden) return;
  event.preventDefault();
  togglePlay();
});
window.addEventListener("resize", () => {
  if (state.view === "design") paint();
});

function renderRecordingSelection() {
  const range = state.recordingSelection;
  const time = ms => `${formatTime(ms)}.${Math.floor((ms % 1000) / 100)}`;
  els.selectionReadout.textContent = range ? `Selected: ${time(range.fromMs)} – ${time(range.toMs)}` : 'Click to seek. Drag across the waveform to select a section to re-record.';
  els.selectionClear.hidden = !range;
  els.selectionRecord.hidden = !range;
  els.selectionClear.disabled = performanceActive();
  els.selectionRecord.disabled = performanceActive() || state.busy;
  els.performanceRecord.textContent = range ? 'Record selected section' : 'Record take';
}

function selectWaveformRange(event) {
  if (performanceActive() || state.busy || !state.durationMs || (event.button !== undefined && event.button !== 0)) return;
  event.preventDefault();
  const rect = els.waveform.getBoundingClientRect();
  const timeAt = x => Math.round(clamp((x - rect.left) / rect.width, 0, 1) * state.durationMs);
  const start = timeAt(event.clientX);
  const previous = state.recordingSelection;
  let dragged = false;
  els.waveform.setPointerCapture(event.pointerId);
  const move = point => {
    if (point.pointerId !== event.pointerId) return;
    if (Math.abs(point.clientX - event.clientX) >= 5) dragged = true;
    if (!dragged) return;
    const end = timeAt(point.clientX);
    state.recordingSelection = end === start ? null : { fromMs: Math.min(start,end), toMs: Math.max(start,end) };
    renderRecordingSelection();
    paint();
  };
  const finish = point => {
    if (point.pointerId !== event.pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', cancel);
    if (point.type === 'pointercancel') state.recordingSelection = previous;
    else {
      move(point);
      if (!dragged) state.recordingSelection = null;
      seekPlayback(state.recordingSelection?.fromMs ?? start);
      if (state.output === 'house' && (state.housePlaying || state.houseSession)) syncLights('seek');
    }
    renderRecordingSelection();
    paint();
  };
  const cancel = point => finish(point);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', cancel);
}

els.selectionClear.addEventListener('click', () => {
  state.recordingSelection = null;
  renderRecordingSelection();
  paint();
});
els.selectionRecord.addEventListener('click', () => {
  els.performancePanel.open = true;
  startPerformance();
});


function performanceActive() {
  return state.performanceMode === 'starting' || state.performanceMode === 'recording';
}

function storedPerformanceMirroring() {
  try { return localStorage.getItem('lightshow-mirror-channels') !== 'false'; }
  catch { return true; }
}

function performanceChannels() {
  return state.performanceTake?.outputStates || Array(8).fill(false);
}

function renderPerformanceKeys() {
  const mirror = state.performanceTake?.mirror ?? (state.performanceMirrored !== false);
  const active = state.performanceTake?.active || Array(8).fill(false);
  els.performanceMirror.checked = mirror;
  els.performanceMirror.disabled = performanceActive() || state.busy;
  els.performanceMirrorHint.textContent = mirror
    ? 'Q W E R control pairs 1 + 8, 2 + 7, 3 + 6, 4 + 5.'
    : 'Q W E R T Y U I control lights 1–8 individually.';
  els.performanceKeys.forEach((key, i) => {
    key.hidden = mirror && i >= 4;
    key.querySelector('span').textContent = mirror ? `Lights ${i + 1} + ${8 - i}` : `Light ${i + 1}`;
    key.classList.toggle('is-held', Boolean(active[i]));
    key.setAttribute('aria-pressed', String(Boolean(active[i])));
    key.disabled = state.performanceMode !== 'recording' || (mirror && i >= 4);
  });
}

async function startPerformance() {
  if (state.busy || performanceActive() || !state.durationMs || !audio.src) return;
  stopAudio();
  if (state.output !== 'photo') setOutput('browser');
  if (state.listening) stopListening();
  const token = ++state.performanceToken;
  state.performanceRange = state.recordingSelection ? { ...state.recordingSelection, partial: true } : { fromMs: 0, toMs: state.durationMs, partial: false };
  state.performanceMode = 'starting';
  syncControls();
  els.performanceStatus.textContent = 'Starting the song…';
  try {
    await state.performanceDrain;
    if (token !== state.performanceToken) return;
    if (els.performanceHouse.checked) {
      const response = await fetch('/api/lights/session', {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ action: 'stop', clearQueue: true }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'House lights are unavailable. Uncheck house monitoring to record in the browser.');
      if (token !== state.performanceToken) return;
      state.performanceMonitor = new PerformanceMonitor(async (channels) => {
        const reply = await fetch('/api/lights/session', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'manual', channels, playAudio: false, leaseMs: 1500 }),
          signal: AbortSignal.timeout(5000),
        });
        if (!reply.ok) throw new Error('House monitoring disconnected. The browser recording continues.');
      }, (error) => { els.performanceStatus.textContent = error.message; });
      state.performanceHeartbeat = setInterval(() => state.performanceMonitor?.refresh(), 500);
    }
    audio.currentTime = state.performanceRange.fromMs / 1000;
    await audio.play();
    if (token !== state.performanceToken) { audio.pause(); return; }
    state.performanceBackup = { program: structuredClone(state.program), dirty: state.dirty,
      title: state.title, artist: state.artist };
    state.performanceBase = structuredClone(state.program);
    state.regenerationBackup = null;
    state.performanceTake = new PerformanceTake(state.durationMs, { mirror: state.performanceMirrored !== false });
    state.performanceMode = 'recording';
    state.program = state.performanceTake.snapshot(state.performanceRange.fromMs, state.performanceBase.analysis);
    state.program = replacePerformanceRange(state.performanceBase, state.program, state.performanceRange.fromMs, state.performanceRange.toMs);
    state.dirty = true;
    els.performanceStatus.textContent = `Recording — hold ${state.performanceTake.mirror ? 'Q W E R' : 'Q W E R T Y U I'}, or hold the keys below. Space or Stop ends the take.`;
    syncControls();
    renderPerformanceKeys();
    startLoop();
    paint();
  } catch (error) {
    if (token !== state.performanceToken) return;
    state.performanceMode = 'idle';
    state.performanceDrain = state.performanceMonitor?.close() || state.performanceDrain;
    clearInterval(state.performanceHeartbeat);
    audio.pause();
    els.performanceStatus.textContent = error.message || 'Could not start recording. The previous pattern is unchanged.';
    syncControls();
  }
}

function stopPerformance(message = 'Take recorded. Preview it, then Save to keep it, or Undo take.', stopAtMs) {
  if (!performanceActive()) return;
  state.performanceToken += 1;
  if (state.performanceTake && state.performanceMode === 'recording') {
    const end = Math.max(state.performanceRange.fromMs, Math.min(stopAtMs ?? playbackMs(), state.performanceRange.toMs));
    state.performanceTake.releaseAll(end);
    const take = state.performanceTake.snapshot(end, state.performanceBase.analysis);
    state.program = replacePerformanceRange(state.performanceBase, take, state.performanceRange.fromMs, state.performanceRange.partial ? end : state.performanceRange.toMs);
    if (stopAtMs !== undefined) audio.currentTime = end / 1000;
    state.dirty = true;
  }
  state.performanceMode = 'idle';
  state.performanceDrain = state.performanceMonitor?.close() || state.performanceDrain;
  clearInterval(state.performanceHeartbeat);
  state.performanceMonitor = null;
  state.performanceTake = null;
  state.performanceBase = null;
  audio.pause();
  stopLoop();
  syncControls();
  renderPerformanceKeys();
  paint();
  els.performanceStatus.textContent = message;
}

function undoPerformance() {
  if (performanceActive() || !state.performanceBackup) return;
  stopAudio();
  const backup = state.performanceBackup;
  state.program = backup.program;
  state.dirty = backup.dirty || state.title !== backup.title || state.artist !== backup.artist;
  state.performanceBackup = null;
  seekPlayback(state.recordingSelection?.fromMs || 0);
  syncControls();
  paint();
  els.performanceStatus.textContent = 'Restored the pattern from before recording.';
}

function performanceKey(channel, on, source = 'keyboard') {
  if (state.performanceMode !== 'recording') return;
  if (playbackMs() >= state.performanceRange.toMs) { stopPerformance(undefined, state.performanceRange.toMs); return; }
  if (on && (audio.paused || audio.seeking || audio.readyState < 3)) return;
  const changed = on ? state.performanceTake.press(channel, playbackMs(), source)
    : state.performanceTake.release(channel, playbackMs(), source);
  if (!changed) {
    if (on && !state.performanceTake.active[channel] && state.performanceTake.pulses >= state.performanceTake.maxPulses) {
      stopPerformance('Recording limit reached. Your partial take is ready to preview or undo.');
    }
    return;
  }
  const take = state.performanceTake.snapshot(playbackMs(), state.performanceBase.analysis);
  state.program = replacePerformanceRange(state.performanceBase, take, state.performanceRange.fromMs, playbackMs());
  renderPerformanceKeys();
  state.performanceMonitor?.set(performanceChannels());
  paint();
}

els.performanceMirror.addEventListener('change', () => {
  if (performanceActive() || state.busy) return;
  state.performanceMirrored = els.performanceMirror.checked;
  if (els.generationMode.value === "sound-groups") {
    state.soundGroupsMirrored = state.performanceMirrored;
  } else {
    try { localStorage.setItem('lightshow-mirror-channels', String(state.performanceMirrored)); } catch { /* private mode */ }
  }
  syncControls();
});
els.performanceRecord.addEventListener('click', startPerformance);
els.performancePanel.addEventListener('toggle', () => {
  if (!els.performancePanel.open) stopPerformance('Recording stopped when the controls were collapsed. Your take is kept for preview.');
});
els.performanceStop.addEventListener('click', () => stopPerformance());
els.performanceUndo.addEventListener('click', undoPerformance);
for (const [index, key] of els.performanceKeys.entries()) {
  key.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    key.setPointerCapture(event.pointerId);
    performanceKey(index, true, `pointer-${event.pointerId}`);
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    key.addEventListener(name, (event) => performanceKey(index, false, `pointer-${event.pointerId}`));
  }
}
document.addEventListener('keydown', (event) => {
  if (state.view !== 'design' || state.performanceMode !== 'recording') return;
  if (event.ctrlKey || event.metaKey || event.altKey || event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  const index = PERFORMANCE_KEYS.indexOf(event.code);
  if (index < 0) return;
  event.preventDefault();
  if (!event.repeat) performanceKey(index, true);
});
document.addEventListener('keyup', (event) => {
  const index = PERFORMANCE_KEYS.indexOf(event.code);
  if (index >= 0 && state.performanceMode === 'recording') {
    event.preventDefault(); performanceKey(index, false);
  }
});
window.addEventListener('blur', () => stopPerformance('Recording stopped when focus left the page. Your take is kept for preview.'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPerformance('Recording stopped when the page was hidden. Your take is kept for preview.');
});
window.addEventListener('pagehide', () => stopPerformance());
audio.addEventListener('waiting', () => { if (state.performanceMode === 'recording') stopPerformance('Recording stopped because audio is buffering. Preview the partial take or Undo take.'); });
audio.addEventListener('pause', () => { if (state.performanceMode === 'recording') stopPerformance(); });
audio.addEventListener('ended', () => stopPerformance());


boot();

async function boot() {
  setLightsBootModal(true);
  renderLightsStatus();
  renderPlayLabel();
  await loadSession();
  showView("jukebox");
  try {
    await Promise.all([refreshCatalog(), refreshQueue(), checkLightsHealth()]);
  } finally {
    setLightsBootModal(false);
  }
  startQueuePolling();
  startLightsPolling();
}

function setLightsBootModal(open) {
  if (!els.lightsBootModal) return;
  els.lightsBootModal.hidden = !open;
  els.lightsBootModal.setAttribute("aria-busy", String(Boolean(open)));
  document.body.classList.toggle("is-checking-lights", Boolean(open));
}

async function loadSession() {
  try {
    const response = await fetch("/api/session");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load session.");
    state.signedIn = Boolean(data.signedIn);
    state.admin = Boolean(data.admin);
  } catch {
    state.signedIn = false;
    state.admin = false;
  }
  renderSession();
  if (state.admin && !state.timingDirty) await loadTiming();
}

function renderSession() {
  renderAutoShuffle();
  els.viewDesign.hidden = !state.admin;
  els.viewMap.hidden = !state.admin;
  els.viewHistory.hidden = !state.admin;
  els.signIn.hidden = state.signedIn;
  els.sessionLabel.hidden = !state.signedIn;
  els.sessionLabel.textContent = state.admin ? "Admin" : "Signed in";
  if (!state.admin && (state.view === "design" || state.view === "map" || state.view === "history")) showView("jukebox");
  renderCatalog();
  renderQueue();
}

function showView(view) {
  if (["history", "design", "map"].includes(view) && !state.admin) view = "jukebox";
  els.historyView.hidden = view !== "history";
  els.viewHistory.classList.toggle("active", view === "history");
  els.viewHistory.setAttribute("aria-pressed", String(view === "history"));
  if (view === "history") loadPlayHistory();
  if (view !== "design") stopPerformance();
  const leavingMap = state.view === "map" && view !== "map";
  const anyMapOn = state.mapChannels.some(Boolean);
  state.view = view;
  closeNavigation();
  const jukebox = view === "jukebox";
  const design = view === "design";
  const map = view === "map";
  els.jukeboxView.hidden = !jukebox;
  els.libraryView.hidden = view !== "library";
  els.viewLibrary.classList.toggle("active", view === "library");
  els.viewLibrary.setAttribute("aria-pressed", String(view === "library"));
  els.designView.hidden = !design;
  els.mapView.hidden = !map;
  els.viewJukebox.classList.toggle("active", jukebox);
  els.viewDesign.classList.toggle("active", design);
  els.viewMap.classList.toggle("active", map);
  els.viewJukebox.setAttribute("aria-pressed", String(jukebox));
  els.viewDesign.setAttribute("aria-pressed", String(design));
  els.viewMap.setAttribute("aria-pressed", String(map));
  if (leavingMap && anyMapOn && state.lightsOnline) {
    setMapChannels(Array(state.channelCount).fill(false));
  }
  startQueuePolling();
  refreshQueue();
  if (design) {
    refreshLibrary();
    paint();
  }
  if (map) {
    renderMapToggles();
    setMapStatus(state.lightsOnline ? "Toggle a channel to identify that light." : "Laptop light player is offline.");
  }
}

function startQueuePolling() {
  stopQueuePolling();
  state.queueTimer = setInterval(() => {
    refreshQueue();
  }, QUEUE_POLL_MS);
}

function stopQueuePolling() {
  if (state.queueTimer) clearInterval(state.queueTimer);
  state.queueTimer = 0;
}

function startLightsPolling() {
  stopLightsPolling();
  state.lightsTimer = setInterval(() => {
    checkLightsHealth();
  }, LIGHTS_POLL_MS);
}

function stopLightsPolling() {
  if (state.lightsTimer) clearInterval(state.lightsTimer);
  state.lightsTimer = 0;
}

function renderLightsStatus() {
  if (!els.localStatus || !els.localStatusLabel) return;
  els.localStatus.classList.remove("is-online", "is-offline", "is-checking");
  if (state.lightsOnline === true) {
    els.localStatus.classList.add("is-online");
    els.localStatusLabel.textContent = "Lights connected";
  } else if (state.lightsOnline === false) {
    els.localStatus.classList.add("is-offline");
    els.localStatusLabel.textContent = "Lights offline";
  } else {
    els.localStatus.classList.add("is-checking");
    els.localStatusLabel.textContent = "Checking lights…";
  }
  if (state.view === "map") {
    syncMapControls();
    if (state.lightsOnline === false) {
      setMapStatus("Laptop light player is offline.");
    }
  }
}

async function refreshCatalog() {
  const query = els.catalogSearch.value.trim();
  const url = query ? `/api/catalog?q=${encodeURIComponent(query)}` : "/api/catalog";
  try {
    const response = await fetch(url);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load songs.");
    state.catalog = data.songs || [];
    renderCatalog();
  } catch (error) {
    state.catalog = [];
    renderCatalog(error.message || "Could not load songs.");
  }
}

function renderCatalog(errorMessage) {
  els.catalogList.replaceChildren();
  if (errorMessage) {
    els.catalogList.append(emptyItem(errorMessage));
    return;
  }
  if (!state.catalog.length) {
    els.catalogList.append(emptyItem("No carols in the library yet."));
    return;
  }
  for (const song of state.catalog) {
    const item = document.createElement("li");
    item.className = "catalog-item";

    const meta = document.createElement("div");
    meta.className = "song-meta";
    const title = document.createElement("span");
    title.className = "show-title";
    title.textContent = song.title;
    if (song.artist) {
      const artist = document.createElement("span");
      artist.className = "show-artist";
      artist.textContent = song.artist;
      meta.append(title, artist);
    } else {
      meta.append(title);
    }
    const duration = document.createElement("span");
    duration.className = "show-meta";
    duration.textContent = formatTime(song.durationMs);
    meta.append(duration);
    const queuedCount = state.queue.filter((entry) => entry.showId === song.id && entry.status === "queued").length;
    if (queuedCount) {
      const badge = document.createElement("span");
      badge.className = "queued-badge";
      badge.textContent = queuedCount > 1 ? `In queue · ${queuedCount}` : "In queue";
      meta.append(badge);
    }

    const actions = document.createElement("div");
    actions.className = "song-actions";

    const queueEmpty = state.queue.length === 0;
    const queue = document.createElement("button");
    queue.type = "button";
    queue.className = "primary";
    queue.textContent = queueEmpty ? "Play song" : "Add to queue";
    queue.disabled = state.queueBusy;
    setButtonLoading(queue, state.queueAction?.showId === song.id && !state.queueAction.next, queueEmpty ? "Playing…" : "Adding…");
    queue.addEventListener("click", () => queueSong(song.id, false));
    actions.append(queue);

    if (state.admin) {
      const next = document.createElement("button");
      next.type = "button";
      next.textContent = "Play next";
      next.disabled = state.queueBusy;
      setButtonLoading(next, state.queueAction?.showId === song.id && state.queueAction.next, "Adding next…");
      next.addEventListener("click", () => queueSong(song.id, true));
      actions.append(next);
    }
    item.append(meta, actions);
    els.catalogList.append(item);
  }
}

function renderAutoShuffle() {
  els.autoShuffleControls.hidden = !state.admin;
  els.autoShuffleToggle.disabled = state.autoShuffleBusy;
  els.autoShuffleToggle.setAttribute("aria-pressed", String(state.autoShuffleEnabled));
  els.autoShuffleToggle.setAttribute("aria-busy", String(state.autoShuffleBusy));
  els.autoShuffleToggle.textContent = state.autoShuffleBusy ? "Saving…" : `Auto-shuffle: ${state.autoShuffleEnabled ? "On" : "Off"}`;
  els.autoShuffleHint.textContent = state.autoShuffleEnabled
    ? "Plays library songs when the queue is empty."
    : "Plays requested songs, then keeps all lights on.";
}

async function toggleAutoShuffle() {
  if (!state.admin || state.autoShuffleBusy) return;
  state.autoShuffleBusy = true;
  renderAutoShuffle();
  try {
    const response = await fetch("/api/playback/auto-shuffle", {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: !state.autoShuffleEnabled }),
    });
    const data = await response.json();
    if (typeof data.autoShuffleEnabled === "boolean") state.autoShuffleEnabled = data.autoShuffleEnabled;
    if (!response.ok) throw new Error(data.error || "Could not save auto-shuffle.");
    setJukeboxStatus(state.autoShuffleEnabled ? "Auto-shuffle on." : "Auto-shuffle off. Lights stay on when the queue is empty.");
    await Promise.all([refreshQueue(), checkLightsHealth()]);
  } catch (error) {
    setJukeboxStatus(error.message || "Could not save auto-shuffle.");
  } finally {
    state.autoShuffleBusy = false;
    renderAutoShuffle();
  }
}

async function refreshQueue({ throwOnError = false } = {}) {
  const request = ++state.queueRequest;
  try {
    const response = await fetch("/api/queue");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load the queue.");
    if (request !== state.queueRequest) return;
    if (!state.autoShuffleBusy && typeof data.autoShuffleEnabled === "boolean") state.autoShuffleEnabled = data.autoShuffleEnabled;
    renderAutoShuffle();
    const entries = data.entries || [];
    const changed = JSON.stringify(state.queue) !== JSON.stringify(entries);
    state.queue = entries;
    renderQueue();
    if (changed) renderCatalog();
  } catch (error) {
    if (request === state.queueRequest) setJukeboxStatus(error.message || "Could not load the queue.");
    if (throwOnError) throw error;
  }
}

function resolveShufflePlaying() {
  if (!state.playlistActive || !state.playlistShowId) return null;
  if (state.queue.some((entry) => entry.status === "playing")) return null;
  const song =
    state.catalog.find((entry) => entry.id === state.playlistShowId) ||
    state.shows.find((entry) => entry.id === state.playlistShowId);
  return {
    id: null,
    showId: state.playlistShowId,
    title: song?.title || "Playing on the porch",
    artist: song?.artist || "Library shuffle",
    durationMs: song?.durationMs || state.trackDurationMs || 0,
    status: "playing",
    shuffle: true,
  };
}

function resolveNowPlaying() {
  return state.queue.find((entry) => entry.status === "playing") || resolveShufflePlaying();
}

function placeBrowseButton(inEmptyPorch) {
  const target = inEmptyPorch ? els.nowPlaying : els.soundtrackHead;
  target.append(els.browseLibrary);
}

function renderQueue(errorMessage) {
  const playing = state.queue.find((entry) => entry.status === "playing");
  const shufflePlaying = resolveShufflePlaying();
  const nowPlaying = playing || shufflePlaying;
  const waiting = state.queue.filter((entry) => entry.status === "queued");
  const showRunning = state.playlistActive || Boolean(playing && state.playingQueueId === playing.id);
  renderLivePlayer(nowPlaying);
  els.queueCount.textContent = String(waiting.length);
  els.expandQueue.hidden = waiting.length <= 2;
  els.expandQueue.textContent = state.queueExpanded ? "Show less" : `Show all ${waiting.length} songs`;
  els.expandQueue.setAttribute("aria-expanded", String(state.queueExpanded));

  let browseInEmptyPorch = false;
  els.nowPlaying.replaceChildren();
  if (errorMessage) {
    els.nowPlaying.className = "now-playing empty";
    els.nowPlaying.textContent = errorMessage;
  } else if (playing) {
    els.nowPlaying.className = "now-playing";
    const title = document.createElement("strong");
    title.textContent = playing.title;
    els.nowPlaying.append(title);
    if (playing.artist) {
      const artist = document.createElement("span");
      artist.className = "show-artist";
      artist.textContent = playing.artist;
      els.nowPlaying.append(artist);
    }
    const meta = document.createElement("span");
    meta.className = "show-meta";
    meta.textContent = formatTime(playing.durationMs);
    els.nowPlaying.append(meta);
    const actions = document.createElement("div");
    actions.className = "listen-actions";
    if (state.admin) {
      if (showRunning) {
        const skip = document.createElement("button");
        skip.type = "button";
        skip.textContent = "Skip";
        skip.disabled = state.queueBusy;
        setButtonLoading(skip, state.queueAction?.type === "skip" && state.queueAction.entryId === playing.id, "Skipping…");
        skip.addEventListener("click", () => skipQueueEntry(playing));
        const stop = document.createElement("button");
        stop.type = "button";
        stop.className = "danger";
        stop.textContent = "Stop";
        stop.disabled = state.queueBusy;
        setButtonLoading(stop, state.queueAction?.type === "stop", "Stopping…");
        stop.addEventListener("click", () => stopQueueShow());
        const badge = document.createElement("span");
        badge.className = "show-meta";
        badge.textContent = "Live on the lights";
        actions.append(badge, skip, stop);
      } else {
        const run = document.createElement("button");
        run.type = "button";
        run.className = "primary";
        run.textContent = "Run show";
        run.disabled = state.queueBusy;
        setButtonLoading(run, state.queueAction?.type === "run" && state.queueAction.entryId === playing.id, "Starting…");
        run.addEventListener("click", () => runQueueEntry(playing));
        actions.append(run);
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "Remove";
      remove.disabled = state.queueBusy;
      setButtonLoading(remove, state.queueAction?.type === "remove" && state.queueAction.entryId === playing.id, "Removing…");
      remove.addEventListener("click", () => removeQueueEntry(playing));
      actions.append(remove);
    }
    if (actions.childNodes.length) els.nowPlaying.append(actions);
  } else if (shufflePlaying) {
    els.nowPlaying.className = "now-playing";
    const title = document.createElement("strong");
    title.textContent = shufflePlaying.title;
    els.nowPlaying.append(title);
    if (shufflePlaying.artist) {
      const artist = document.createElement("span");
      artist.className = "show-artist";
      artist.textContent = shufflePlaying.artist;
      els.nowPlaying.append(artist);
    }
    const meta = document.createElement("span");
    meta.className = "show-meta";
    meta.textContent = formatTime(shufflePlaying.durationMs);
    els.nowPlaying.append(meta);
    const actions = document.createElement("div");
    actions.className = "listen-actions";
    const badge = document.createElement("span");
    badge.className = "show-meta";
    badge.textContent = "Library shuffle";
    actions.append(badge);
    if (state.admin) {
      const skip = document.createElement("button");
      skip.type = "button";
      skip.textContent = "Skip";
      skip.disabled = state.queueBusy;
      setButtonLoading(skip, state.queueAction?.type === "skip-shuffle", "Skipping…");
      skip.addEventListener("click", () => skipShuffleTrack());
      const stop = document.createElement("button");
      stop.type = "button";
      stop.className = "danger";
      stop.textContent = "Stop";
      stop.disabled = state.queueBusy;
      setButtonLoading(stop, state.queueAction?.type === "stop", "Stopping…");
      stop.addEventListener("click", () => stopQueueShow());
      actions.append(skip, stop);
    }
    els.nowPlaying.append(actions);
  } else if (waiting.length && state.admin) {
    if (state.listening) stopListening(undefined, { render: false });
    els.nowPlaying.className = "now-playing";
    const label = document.createElement("span");
    label.textContent = state.hardStopped
      ? "Show stopped — start when you’re ready."
      : "Up next — starting automatically.";
    const run = document.createElement("button");
    run.type = "button";
    run.className = "primary";
    run.textContent = "Start next";
    run.disabled = state.queueBusy || state.playlistActive;
    setButtonLoading(run, state.queueAction?.type === "run" && state.queueAction.entryId === waiting[0].id, "Starting…");
    run.addEventListener("click", () => runQueueEntry(waiting[0]));
    els.nowPlaying.append(label, run);
  } else {
    if (state.listening) stopListening(undefined, { render: false });
    els.nowPlaying.className = "now-playing empty";
    els.nowPlaying.textContent = waiting.length
      ? "Songs are queued."
      : "Nothing on the porch yet.";
    browseInEmptyPorch = waiting.length === 0;
  }
  placeBrowseButton(browseInEmptyPorch);

  els.queueList.replaceChildren();
  if (!waiting.length) {
    els.queueList.append(emptyItem("The naughty-or-nice list is empty."));
    return;
  }
  for (const [index, entry] of (state.queueExpanded ? waiting : waiting.slice(0, 2)).entries()) {
    const item = document.createElement("li");
    item.className = "queue-item";
    const position = document.createElement("span");
    position.className = "queue-position";
    position.textContent = String(index + 1).padStart(2, "0");
    item.append(position);
    const meta = document.createElement("div");
    meta.className = "song-meta";
    const title = document.createElement("span");
    title.className = "show-title";
    title.textContent = entry.title;
    meta.append(title);
    if (entry.artist) {
      const artist = document.createElement("span");
      artist.className = "show-artist";
      artist.textContent = entry.artist;
      meta.append(artist);
    }
    const duration = document.createElement("span");
    duration.className = "show-meta";
    duration.textContent = formatTime(entry.durationMs);
    meta.append(duration);
    item.append(meta);
    if (state.admin) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "danger";
      remove.textContent = "Remove";
      remove.disabled = state.queueBusy;
      setButtonLoading(remove, state.queueAction?.type === "remove" && state.queueAction.entryId === entry.id, "Removing…");
      remove.addEventListener("click", () => removeQueueEntry(entry));
      item.append(remove);
    }
    els.queueList.append(item);
  }
}

function setButtonLoading(button, loading, label) {
  button.classList.toggle("is-loading", Boolean(loading));
  button.setAttribute("aria-busy", String(Boolean(loading)));
  if (loading) {
    button.textContent = label;
    button.disabled = true;
  }
}

function renderLivePlayer(playing) {
  const entry = playing || resolveNowPlaying();
  els.liveBanner.hidden = !entry;
  els.bottomPlayer.hidden = !entry;
  document.body.classList.toggle("has-player", Boolean(entry));
  if (!entry) return;
  els.playerTitle.textContent = entry.title;
  els.playerArtist.textContent = entry.artist || (entry.shuffle ? "Library shuffle" : "Live at the house");
  els.liveBannerLabel.textContent = state.listening ? "You’re listening live · Tap to mute" : "Click to listen live";
  els.playerListen.textContent = state.listening ? "Mute" : "Listen live";
  for (const button of [els.listenLive, els.playerListen]) {
    button.disabled = state.lightsOnline === false || state.listenBusy;
    button.setAttribute("aria-pressed", String(state.listening));
    setButtonLoading(button, state.listenBusy, "Connecting…");
  }
  if (state.lightsOnline === false) els.liveBannerLabel.textContent = "Reconnecting to the lights…";
  updatePlayerProgress();
}

function updatePlayerProgress() {
  const playing = resolveNowPlaying();
  if (!playing) return;
  const matches =
    state.playlistShowId === playing.showId ||
    (playing.id && state.playingQueueId === playing.id);
  const duration = (matches && state.trackDurationMs) || playing.durationMs || 0;
  const endsAt = matches && Number.isFinite(state.endsAtMs) ? state.endsAtMs : null;
  const elapsed = endsAt === null ? null : clamp(duration - (endsAt - Date.now()), 0, duration);
  els.playerElapsed.textContent = elapsed === null ? "LIVE" : formatTime(elapsed);
  els.playerDuration.textContent = formatTime(duration);
  if (elapsed === null) els.playerProgress.removeAttribute("value");
  else els.playerProgress.value = duration > 0 ? elapsed / duration * 100 : 0;
  els.playerProgress.setAttribute("aria-valuetext", elapsed === null ? "Waiting for live timing" : `${formatTime(elapsed)} of ${formatTime(duration)}`);
}

async function queueSong(showId, next) {
  if (state.queueBusy) return;
  state.queueBusy = true;
  state.queueAction = { showId, next };
  renderCatalog();
  renderQueue();
  setJukeboxStatus(next ? "Moving that song up…" : state.queue.length === 0 ? "Starting that song…" : "Adding to the queue…");
  try {
    const headers = { "content-type": "application/json" };
    if (!state.admin) headers["Idempotency-Key"] = crypto.randomUUID();
    const response = await fetch("/api/queue", {
      method: "POST",
      headers,
      body: JSON.stringify({ showId, next }),
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      state.pendingQueue = { showId, next };
      els.signIn.click();
      setJukeboxStatus("Sign in to keep queueing songs.");
      return;
    }
    if (!response.ok) {
      if (response.headers.get("x-intrastack-paywall")) {
        state.pendingQueue = { showId, next };
      }
      throw new Error(data.error || "Could not queue that song.");
    }
    setJukeboxStatus(next ? "Queued to play next on the porch." : "Added to Santa's queue.");
    await refreshQueue({ throwOnError: true });
    await checkLightsHealth();
  } catch (error) {
    setJukeboxStatus(error.message || "Could not queue that song.");
  } finally {
    state.queueBusy = false;
    state.queueAction = null;
    renderCatalog();
    renderQueue();
  }
}

async function removeQueueEntry(entry) {
  if (!state.admin || state.queueBusy) return;
  state.queueBusy = true;
  state.queueAction = { type: "remove", entryId: entry.id };
  renderCatalog();
  renderQueue();
  try {
    const response = await fetch(`/api/queue/${entry.id}`, { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not remove that song.");
    setJukeboxStatus("Removed from the queue.");
    await refreshQueue({ throwOnError: true });
  } catch (error) {
    setJukeboxStatus(error.message || "Could not remove that song.");
  } finally {
    state.queueBusy = false;
    state.queueAction = null;
    renderCatalog();
    renderQueue();
  }
}

async function runQueueEntry(entry) {
  if (!state.admin || state.queueBusy) return;
  state.queueBusy = true;
  state.queueAction = { type: "run", entryId: entry.id };
  renderCatalog();
  renderQueue();
  setJukeboxStatus(`Starting “${entry.title}”…`);
  try {
    const response = await fetch(`/api/queue/${entry.id}/play`, { method: "POST" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not start that song.");
    state.playingQueueId = entry.id;
    state.playlistActive = true;
    setJukeboxStatus(`Playing “${entry.title}” on the lights.`);
    await refreshQueue();
    await checkLightsHealth();
  } catch (error) {
    state.playingQueueId = null;
    state.playlistActive = false;
    setJukeboxStatus(error.message || "Could not start that song.");
  } finally {
    state.queueBusy = false;
    state.queueAction = null;
    renderCatalog();
    renderQueue();
  }
}

function resolveEndsAtMs(data, durationMs, nowMs = Date.now()) {
  if (Number.isFinite(data?.endsAtMs)) return data.endsAtMs;
  const positionMs = Number(data?.positionMs);
  const duration = Number(durationMs) || 0;
  if (Number.isFinite(positionMs) && duration > 0 && data?.running !== false) {
    return Math.round(nowMs + Math.max(0, duration - positionMs));
  }
  return null;
}

function listenPositionMs(durationMs, endsAtMs, nowMs = Date.now(), leadMs = LISTEN_LEAD_MS) {
  const duration = Number(durationMs) || 0;
  const endsAt = Number(endsAtMs);
  if (!(duration > 0) || !Number.isFinite(endsAt)) return null;
  return clamp(duration - (endsAt - nowMs) + leadMs, 0, duration);
}

function seekListenAudio(durationMs, endsAtMs, { force = true } = {}) {
  const positionMs = listenPositionMs(durationMs, endsAtMs);
  if (positionMs == null || !listenAudio) return false;
  const limit = Number.isFinite(listenAudio.duration) && listenAudio.duration > 0
    ? listenAudio.duration
    : durationMs / 1000;
  const targetSec = clamp(positionMs / 1000, 0, Math.max(0, limit));
  if (!force) {
    // Let a pending seek or network stall finish before correcting the clock.
    if (listenAudio.paused || listenAudio.seeking || state.listenBuffering || listenAudio.readyState < 3) {
      listenAudio.playbackRate = 1;
      return true;
    }
    const driftMs = positionMs - listenAudio.currentTime * 1000;
    if (Math.abs(driftMs) < LISTEN_DRIFT_MS) {
      listenAudio.playbackRate = 1;
      return true;
    }
    const buffered = listenAudio.buffered;
    const hasHeadroom = (time) => {
      for (let i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= time && buffered.end(i) >= Math.min(limit, time + LISTEN_BUFFER_SEC)) return true;
      }
      return false;
    };
    const canSeek = Math.abs(driftMs) >= LISTEN_SEEK_DRIFT_MS
      && Date.now() - state.listenLastSeekMs >= LISTEN_SEEK_COOLDOWN_MS
      && targetSec < limit && hasHeadroom(targetSec);
    if (!canSeek) {
      // Small, pitch-preserving rate changes avoid flushing the mobile buffer.
      listenAudio.playbackRate = hasHeadroom(listenAudio.currentTime)
        ? clamp(1 + driftMs / 20000, 0.97, 1.03)
        : 1;
      return true;
    }
  }
  listenAudio.playbackRate = 1;
  listenAudio.currentTime = targetSec;
  state.listenLastSeekMs = Date.now();
  return true;
}

function stopListenSyncLoop() {
  if (state.listenSyncTimer) {
    clearInterval(state.listenSyncTimer);
    state.listenSyncTimer = 0;
  }
}

function startListenSyncLoop(durationMs, endsAtMs) {
  stopListenSyncLoop();
  state.listenDurationMs = durationMs;
  state.listenEndsAtMs = endsAtMs;
  // Keep playback smooth while gradually correcting drift against house timing.
  state.listenSyncTimer = setInterval(() => {
    if (!state.listening || !listenAudio || listenAudio.paused) return;
    const endsAt = state.listenEndsAtMs;
    const duration = state.listenDurationMs;
    if (!Number.isFinite(endsAt) || !(duration > 0)) return;
    seekListenAudio(duration, endsAt, { force: false });
  }, LISTEN_SYNC_INTERVAL_MS);
}

function stopListening(message, { render = true } = {}) {
  stopListenSyncLoop();
  if (listenAudio) {
    listenAudio.pause();
    listenAudio.playbackRate = 1;
    listenAudio.removeAttribute("src");
    listenAudio.load();
  }
  const wasListening = state.listening;
  state.listening = false;
  state.listenShowId = null;
  state.listenEndsAtMs = null;
  state.listenDurationMs = 0;
  state.listenLastSeekMs = 0;
  state.listenBuffering = false;
  state.listenBusy = false;
  if (render && wasListening) renderQueue();
  if (message) setJukeboxStatus(message);
}

async function startListening(entry) {
  if (!entry?.showId || state.listenBusy) return;
  if (state.listening && state.listenShowId === entry.showId) {
    stopListening();
    return;
  }
  state.listenBusy = true;
  renderQueue();
  setJukeboxStatus("Syncing to the song…");
  try {
    const response = await fetch("/api/lights/health");
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.online === false) {
      throw new Error("Laptop light player is offline.");
    }
    applyLightsHealth(data);
    const showId =
      (typeof data.playlistShowId === "string" && data.playlistShowId) ||
      (typeof data.audioShowId === "string" && data.audioShowId) ||
      entry.showId;
    const durationMs =
      (Number.isFinite(data.trackDurationMs) && data.trackDurationMs > 0
        ? data.trackDurationMs
        : null) ||
      entry.durationMs ||
      0;
    const endsAtMs = resolveEndsAtMs(data, durationMs);
    if (!showId || !endsAtMs || !(durationMs > 0)) {
      throw new Error("That song is not playing right now.");
    }
    if (listenPositionMs(durationMs, endsAtMs) == null) {
      throw new Error("Could not sync to the current timestamp.");
    }

    await new Promise((resolve, reject) => {
      let settled = false;
      const onReady = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };
      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("The song could not be streamed."));
      };
      const cleanup = () => {
        listenAudio.removeEventListener("loadedmetadata", onReady);
        listenAudio.removeEventListener("error", onError);
      };
      listenAudio.addEventListener("loadedmetadata", onReady);
      listenAudio.addEventListener("error", onError);
      listenAudio.src = `/api/shows/${encodeURIComponent(showId)}/audio`;
      listenAudio.load();
      if (listenAudio.readyState >= 1) onReady();
    });

    if (!seekListenAudio(durationMs, endsAtMs)) {
      throw new Error("Could not sync to the current timestamp.");
    }
    await listenAudio.play();
    state.listening = true;
    state.listenShowId = showId;
    state.listenEndsAtMs = endsAtMs;
    state.listenDurationMs = durationMs;
    startListenSyncLoop(durationMs, endsAtMs);
    setJukeboxStatus(`Listening to “${entry.title}”.`);
  } catch (error) {
    stopListening();
    setJukeboxStatus(error.message || "Could not start listening.");
  } finally {
    state.listenBusy = false;
    renderQueue();
  }
}

async function skipShuffleTrack() {
  if (!state.admin || state.queueBusy || !state.playlistActive) return;
  state.queueBusy = true;
  state.queueAction = { type: "skip-shuffle" };
  renderCatalog();
  renderQueue();
  setJukeboxStatus("Skipping…");
  try {
    const response = await fetch("/api/lights/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "skip" }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not skip that song.");
    applyLightsHealth(data);
    if (state.listening) stopListening();
    state.lightsOnline = true;
    renderLightsStatus();
    setJukeboxStatus("Skipped.");
    await refreshQueue();
    await checkLightsHealth();
  } catch (error) {
    setJukeboxStatus(error.message || "Could not skip that song.");
  } finally {
    state.queueBusy = false;
    state.queueAction = null;
    renderCatalog();
    renderQueue();
  }
}

async function skipQueueEntry(entry) {
  if (!state.admin || state.queueBusy || !entry) return;
  state.queueBusy = true;
  state.queueAction = { type: "skip", entryId: entry.id };
  renderCatalog();
  renderQueue();
  setJukeboxStatus(`Skipping “${entry.title}”…`);
  try {
    const response = await fetch(`/api/queue/${entry.id}/skip`, { method: "POST" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not skip that song.");
    applyLightsHealth(data);
    if (state.listening) stopListening();
    state.lightsOnline = true;
    renderLightsStatus();
    if (data.next) {
      setJukeboxStatus(`Playing “${data.next.title}” on the lights.`);
    } else {
      setJukeboxStatus("Skipped — queue finished.");
    }
    await refreshQueue();
    await checkLightsHealth();
  } catch (error) {
    setJukeboxStatus(error.message || "Could not skip that song.");
  } finally {
    state.queueBusy = false;
    state.queueAction = null;
    renderCatalog();
    renderQueue();
  }
}

async function stopQueueShow() {
  if (!state.admin || state.queueBusy) return;
  state.queueBusy = true;
  state.queueAction = { type: "stop" };
  renderCatalog();
  renderQueue();
  setJukeboxStatus("Stopping the show…");
  try {
    const response = await fetch("/api/lights/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "stop", clearQueue: true }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not stop the show.");
    state.playingQueueId = null;
    state.playlistActive = false;
    state.playlistShowId = null;
    state.endsAtMs = null;
    state.audioPlaying = false;
    state.hardStopped = true;
    if (state.listening) stopListening();
    state.lightsOnline = true;
    renderLightsStatus();
    setJukeboxStatus("Show stopped.");
    await refreshQueue({ throwOnError: true });
  } catch (error) {
    setJukeboxStatus(error.message || "Could not stop the show.");
  } finally {
    state.queueBusy = false;
    state.queueAction = null;
    renderCatalog();
    renderQueue();
  }
}

function emptyItem(text) {
  const item = document.createElement("li");
  item.className = "empty";
  item.textContent = text;
  return item;
}

function setJukeboxStatus(message) {
  if (state.jukeboxStatusTimer) clearTimeout(state.jukeboxStatusTimer);
  state.jukeboxStatusTimer = 0;
  els.jukeboxStatus.textContent = message;
  if (!message) return;
  state.jukeboxStatusTimer = setTimeout(() => {
    els.jukeboxStatus.textContent = "";
    state.jukeboxStatusTimer = 0;
  }, 3500);
}

async function openFile(file) {
  stopPerformance();
  const name = file.name || "";
  const type = (file.type || "").toLowerCase();
  if (!(type === "audio/mpeg" || type === "audio/mp3" || name.toLowerCase().endsWith(".mp3"))) {
    setStatus("Use an MP3 file.");
    return;
  }
  if (file.size > 32 * 1024 * 1024) {
    setStatus("MP3 must be under 32 MB.");
    return;
  }
  const token = ++state.token;
  setStatus("Reading the song…");
  state.busy = true;
  syncControls();
  try {
    const built = await generateAudioProgram(await file.arrayBuffer(), token, els.generationStep.value, state.performanceMirrored !== false, generationSmoothness(), generationFollow(), els.generationMode.value);
    if (!built || token !== state.token) return;
    stopAudio();
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    audio.src = state.objectUrl;
    state.id = null;
    state.recordingSelection = null;
    state.regenerationBackup = null;
    state.performanceBackup = null;
    state.file = file;
    state.title = titleFromFile(name);
    state.artist = "";
    state.durationMs = built.durationMs;
    state.peaks = built.peaks;
    state.program = built.program;
    state.dirty = true;
    els.title.value = state.title;
    els.artist.value = "";
    writeOffsetInputs();
    els.editor.hidden = false;
    els.dropzone.hidden = true;
    const pulses = built.program.channels.reduce((sum, channel) => sum + channel.length, 0);
    setStatus(`Built ${pulses} light pulses. Press play or save.`);
  } catch (error) {
    if (token === state.token) setStatus(error.message || "Could not read that MP3.");
  } finally {
    if (token === state.token) {
      state.busy = false;
      syncControls();
      renderOffsets();
      paint();
      renderLibrary();
    }
  }
}

function generationUnit(input, fallback) {
  const value = Number(input?.value);
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value / 100)) : fallback;
}

function generationSmoothness() {
  return generationUnit(els.generationSmoothness, .5);
}

function generationFollow() {
  return generationUnit(els.generationFollow, 0);
}

function smoothnessLabel(value) {
  if (value <= .2) return "Twitchy";
  if (value >= .8) return "Smooth";
  return "Balanced";
}

function followLabel(value) {
  if (value <= .15) return "Drums";
  if (value >= .85) return "Voice";
  return "Mixed";
}

function writeGenerationInputs(analysis = {}) {
  const smoothness = Number.isFinite(analysis.smoothness) ? analysis.smoothness : .5;
  const follow = Number.isFinite(analysis.follow) ? analysis.follow : 0;
  if (els.generationSmoothness) els.generationSmoothness.value = String(Math.round(smoothness * 100));
  if (els.generationFollow) els.generationFollow.value = String(Math.round(follow * 100));
  els.generationMode.value = analysis.soundGroups ? "sound-groups" : "arranged";
  state.soundGroupsMirrored = Boolean(analysis.soundGroups && analysis.mirrorChannels);
  els.autoSoundGroups.checked = Boolean(analysis.frequencyRanges || analysis.autoSoundGroups);
  els.frequencyFollow.value = analysis.frequencyFollow ?? "automatic";
  renderFrequencyFollow();
  els.frequencyResponse.value = String(Math.round((analysis.frequencyResponse ?? .5) * 100));
  renderFrequencyResponse();
  state.performanceMirrored = analysis.soundGroups ? state.soundGroupsMirrored : storedPerformanceMirroring();
  const pairSources = state.soundGroupsMirrored ? analysis.soundGroups : null;
  let channelSources = analysis.soundGroups;
  if (pairSources) channelSources = [...pairSources, ...pairSources.toReversed()];
  else if (channelSources?.length === 4) channelSources = channelSources.flatMap((source) => [source, source]);
  for (const [assignments, sources] of [[soundChannelAssignments, channelSources], [soundPairAssignments, pairSources]]) {
    for (const [index, select] of assignments.entries()) {
      const choices = assignments === soundPairAssignments ? mirroredSoundSources : soundSources;
      const savedSource = sources?.[index];
      select.value = choices.some(([source]) => source === savedSource) ? savedSource : choices[index][0];
    }
  }
  renderGenerationReadouts();
}

function renderGenerationReadouts() {
  if (els.generationSmoothnessReadout) els.generationSmoothnessReadout.textContent = smoothnessLabel(generationSmoothness());
  if (els.generationFollowReadout) els.generationFollowReadout.textContent = followLabel(generationFollow());
}

function renderFrequencyResponse() {
  const position = Math.round(generationUnit(els.frequencyResponse, .5) * 100);
  const label = position < 50 ? `${100 - 2 * position}% toward Attack`
    : position > 50 ? `${2 * position - 100}% toward Sustain` : "Balanced";
  els.frequencyResponseReadout.textContent = label;
  els.frequencyResponse.setAttribute("aria-valuetext", label);
}

function renderFrequencyFollow() {
  els.frequencyFollowHint.textContent = {
    automatic: "Choose cues from the mix without prioritizing a musical part.",
    swells: "Follow gradual changes in volume and longer notes.",
    lead: "Follow the strongest voice-like sound and favor accents in its gaps.",
    rhythm: "Follow low hits and accents near the beat.",
  }[els.frequencyFollow.value];
}

async function generateAudioProgram(bytes, token, stepMs, mirrorChannels = state.performanceMirrored !== false, smoothness = .5, follow = 0, mode = "arranged", autoAssign = false) {
  setStatus("Measuring the song…");
  const context = new AudioContext();
  let decoded;
  try {
    decoded = await context.decodeAudioData(bytes);
  } finally {
    await context.close();
  }
  if (token !== state.token) return null;
  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (token !== state.token) return null;
  const useSoundGroups = mode === "sound-groups";
  const autoPick = useSoundGroups && els.autoSoundGroups.checked;
  const frequencyFollow = autoPick ? els.frequencyFollow.value : "automatic";
  const assignments = useSoundGroups ? (mirrorChannels ? soundPairAssignments : soundChannelAssignments) : [];
  const sources = assignments.map((group) => group.value);
  const features = analyzeAudio(decoded, {
    soundGroups: useSoundGroups && !autoPick,
    frequencyBandCount: autoPick ? (mirrorChannels ? 4 : 8) : 0,
    measureLead: frequencyFollow === "lead",
    pitchedSources: useSoundGroups && !autoPick
      ? pitchedSoundSources.map(([id]) => id).filter((id) => autoAssign || sources.includes(id)) : [],
    estimateInstruments: autoAssign,
  });
  const groups = useSoundGroups ? `&soundGroups=${sources.join(",")}` : "";
  const auto = autoPick
    ? `&autoSoundGroups=true&frequencyFollow=${encodeURIComponent(frequencyFollow)}`
    : "";
  const responseSetting = useSoundGroups ? `&frequencyResponse=${generationUnit(els.frequencyResponse, .5)}` : "";
  const guess = autoAssign ? "&autoAssignInstruments=true" : "";
  setStatus(autoAssign ? "Finding instrument and melody cues…" : autoPick ? "Finding distinct frequency ranges…"
    : useSoundGroups ? "Assigning sounds to light groups…" : "Arranging beats, phrases, and fast accents…");
  const response = await fetch(`/api/generate?stepMs=${stepMs}&mirrorChannels=${mirrorChannels}&smoothness=${smoothness}&follow=${follow}${groups}${auto}${responseSetting}${guess}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(features),
  });
  const built = await response.json();
  if (!response.ok) throw new Error(built.error || "Could not generate the show.");
  return built;
}

async function regenerateShow(autoAssign = false) {
  if (state.busy || !state.durationMs || (!state.id && !state.file)) return;
  const token = ++state.token;
  const stepMs = els.generationStep.value;
  const mirrorChannels = state.performanceMirrored !== false;
  state.busy = true;
  syncControls();
  stopAudio();
  setStatus("Reading this song’s audio…");
  try {
    let bytes;
    if (state.file) bytes = await state.file.arrayBuffer();
    else {
      const response = await fetch(`/api/shows/${encodeURIComponent(state.id)}/audio`);
      if (!response.ok) throw new Error("Could not load this song’s audio. The existing pattern is still here.");
      bytes = await response.arrayBuffer();
    }
    if (token !== state.token) return;
    const smoothness = Math.min(1, Math.max(0, Number(els.generationSmoothness?.value ?? 50) / 100));
    const follow = Math.min(1, Math.max(0, Number(els.generationFollow?.value ?? 0) / 100));
    const built = await generateAudioProgram(bytes, token, stepMs, mirrorChannels, smoothness, follow, els.generationMode?.value, autoAssign);
    if (!built || token !== state.token) return;
    state.regenerationBackup ||= {
      program: structuredClone(state.program), peaks: [...state.peaks], durationMs: state.durationMs,
      dirty: state.dirty, title: state.title, artist: state.artist,
    };
    state.performanceBackup = null;
    state.program = built.program;
    state.peaks = built.peaks;
    state.durationMs = built.durationMs;
    state.dwellBackup = null;
    state.dwellBase = null;
    state.dirty = true;
    seekPlayback(0);
    const pulses = built.program.channels.reduce((sum, channel) => sum + channel.length, 0);
    if (autoAssign) {
      const assignments = mirrorChannels ? soundPairAssignments : soundChannelAssignments;
      assignments.forEach((select, index) => { select.value = built.program.analysis.soundGroups[index]; });
      setStatus("Instrument assignments drafted. Press Play to preview, or edit a choice and Regenerate.");
    } else {
      setStatus(`Regenerated ${pulses} light pulses. Preview the pattern, then Save to keep it, or Undo regeneration.`);
    }
  } catch (error) {
    if (token === state.token) setStatus(error.message || "Could not regenerate. The existing pattern is still here.");
  } finally {
    if (token === state.token) {
      state.busy = false;
      syncControls();
      paint();
    }
  }
}

function undoRegeneration() {
  if (state.busy || !state.regenerationBackup) return;
  stopAudio();
  const backup = state.regenerationBackup;
  state.program = backup.program;
  state.peaks = backup.peaks;
  state.durationMs = backup.durationMs;
  state.dirty = backup.dirty || state.title !== backup.title || state.artist !== backup.artist;
  state.regenerationBackup = null;
  if (els.generationMode) writeGenerationInputs(state.program.analysis);
  seekPlayback(0);
  syncControls();
  paint();
  setStatus("Restored the pattern from before regeneration.");
}

function emptyProgram() {
  return { version: 1, channels: Array.from({ length: 8 }, () => []) };
}

function normalizeProgram(input, durationMs) {
  const channels = input.channels.map((pulses) => {
    const clean = pulses
      .map((pulse) => ({
        startMs: Math.round(pulse.startMs),
        durationMs: Math.round(pulse.durationMs),
      }))
      .filter((pulse) => pulse.startMs >= 0 && pulse.durationMs >= 1)
      .sort((a, b) => a.startMs - b.startMs || a.durationMs - b.durationMs);
    const merged = [];
    for (const pulse of clean) {
      const last = merged[merged.length - 1];
      if (last && pulse.startMs <= last.startMs + last.durationMs) {
        const end = Math.max(last.startMs + last.durationMs, pulse.startMs + pulse.durationMs);
        last.durationMs = Math.min(durationMs - last.startMs, end - last.startMs);
      } else {
        merged.push({ ...pulse, durationMs: Math.min(pulse.durationMs, durationMs - pulse.startMs) });
      }
    }
    return merged;
  });
  return { version: 1, channels, ...(input.analysis ? { analysis: input.analysis } : {}) };
}

async function togglePlay() {
  setPlayMenuOpen(false);
  if (state.output === "house") {
    if (state.housePlaying) pauseHouse();
    else playHouse();
    return;
  }
  if (!audio.src) return;
  if (audio.paused) {
    try {
      await audio.play();
      setStatus(state.output === 'photo' ? "Playing with the house photo preview on this computer." : "Playing in the browser.");
    } catch {
      setStatus("The song could not be played.");
    }
  } else {
    audio.pause();
    setStatus(state.output === 'photo' ? "Paused the house photo preview." : "Paused in the browser.");
  }
}

function storedPlayOutput() {
  try {
    const saved = localStorage.getItem("lightshow-play-output");
    return ['house', 'photo'].includes(saved) ? saved : 'browser';
  } catch {
    return "browser";
  }
}

function setOutput(next) {
  if (!["browser", "house", "photo"].includes(next)) return;
  setPlayMenuOpen(false);
  if (next === state.output) return;
  if (state.housePlaying || state.houseSession) {
    state.housePlaying = false;
    state.houseSession = false;
    stopLoop();
    syncLights("stop");
  }
  if (audio.src && !audio.paused) audio.pause();
  state.output = next;
  housePreview?.followSong();
  try {
    localStorage.setItem("lightshow-play-output", next);
  } catch {
    /* ignore private-mode storage failures */
  }
  renderPlayLabel();
  paint();
}

function setPlayMenuOpen(open) {
  els.playWhere.setAttribute("aria-expanded", open ? "true" : "false");
  els.playWhereMenu.hidden = !open;
}

function renderPlayLabel() {
  const playing = designIsPlaying();
  const house = state.output === "house";
  els.play.textContent = playing ? "Pause" : "Play";
  els.play.setAttribute(
    "aria-label",
    playing
      ? house
        ? "Pause the house lights"
        : "Pause the browser test"
      : house
        ? "Play on the house lights"
        : "Play a browser test",
  );
  const photo = state.output === 'photo';
  els.playWhereLabel.textContent = house ? "House" : photo ? "Preview" : "Browser";
  if (photo) els.play.setAttribute('aria-label', playing ? 'Pause the house preview' : 'Play the house preview');
  els.housePreview.hidden = !photo;
  els.bulbPreview.hidden = photo;
  if (photo && !housePreview) housePreview = new HousePreview(els.housePreview);
  for (const option of els.playOptions) {
    option.setAttribute("aria-checked", option.dataset.output === state.output ? "true" : "false");
  }
  const houseHint = els.playOptions.find((option) => option.dataset.output === "house")?.querySelector("small");
  if (houseHint) {
    houseHint.textContent = state.id
      ? "Send the song and the plugs to the laptop on the network."
      : "Saves the show, then the laptop plays the song and the plugs.";
  }
}

function designIsPlaying() {
  if (state.output === "house") return state.housePlaying;
  return Boolean(audio.src) && !audio.paused;
}

async function playHouse() {
  if (!state.durationMs) return;
  if (state.houseStarting) return;
  state.houseStarting = true;
  try {
    await state.performanceDrain;
    if ((!state.id || state.dirty) && !(await saveShow())) return;
    if (audio.src && !audio.paused) audio.pause();
    setStatus("Sending the show to the house…");
    const ok = await syncLights("play");
    if (!ok || state.output !== "house") {
      if (state.output === "house") {
        state.housePlaying = false;
        state.houseSession = false;
        stopLoop();
        renderPlayLabel();
        paint();
      }
      return;
    }
    state.housePlaying = true;
    state.houseStartedAt = performance.now();
    state.houseSession = true;
    renderPlayLabel();
    startLoop();
    setStatus("Playing on the house lights.");
  } finally {
    state.houseStarting = false;
  }
}

async function pauseHouse() {
  state.housePositionMs = playbackMs();
  state.housePlaying = false;
  stopLoop();
  renderPlayLabel();
  paint();
  const ok = await syncLights("pause");
  if (ok) setStatus("Paused on the house lights.");
}

function scrub(event, canvas, editLanes) {
  if (performanceActive()) return;
  event.preventDefault();
  const update = (point) => {
    const rect = canvas.getBoundingClientRect();
    const fraction = clamp((point.clientX - rect.left) / rect.width, 0, 1);
    const ms = fraction * state.durationMs;
    if (!state.durationMs) return;
    seekPlayback(ms);
    if (editLanes) paint();
  };
  update(event);
  const move = (point) => update(point);
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (state.output === "house" && (state.housePlaying || state.houseSession)) {
      syncLights("seek");
    }
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function onLanePointerDown(event) {
  if (!state.durationMs || state.busy || performanceActive()) return;
  const rect = els.lanes.getBoundingClientRect();
  const x = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  const y = clamp((event.clientY - rect.top) / rect.height, 0, 0.999);
  const channel = Math.floor(y * 8);
  const startMs = Math.round(x * state.durationMs);
  const pulses = state.program.channels[channel];
  const hit = pulses.findIndex(
    (pulse) => startMs >= pulse.startMs && startMs < pulse.startMs + pulse.durationMs,
  );
  if (hit >= 0) pulses.splice(hit, 1);
  else {
    const durationMs = Math.min(PULSE_MS[channel], state.durationMs - startMs);
    if (durationMs >= 40) pulses.push({ startMs, durationMs });
    pulses.sort((a, b) => a.startMs - b.startMs);
  }
  state.program = normalizeProgram(state.program, state.durationMs);
  markDirty();
  paint();
}

async function saveShow() {
  if (state.busy) return;
  const title = els.title.value.trim() || state.title;
  const artist = els.artist.value.trim() || state.artist;
  if (!title) {
    setStatus("Add a song title before saving.");
    els.title.focus();
    return;
  }
  if (!artist) {
    setStatus("Add an artist before saving.");
    els.artist.focus();
    return;
  }
  state.title = title;
  state.artist = artist;
  state.busy = true;
  syncControls();
  setStatus("Saving…");
  try {
    const payload = {
      title,
      artist,
      durationMs: state.durationMs,
      program: state.program,
      peaks: state.peaks,
      dwellMs: state.dwellMs,
    };
    let response;
    if (state.id) {
      response = await fetch(`/api/shows/${state.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    } else {
      const body = new FormData();
      body.set("file", state.file, state.file.name || "song.mp3");
      body.set("title", title);
      body.set("artist", artist);
      body.set("durationMs", String(state.durationMs));
      body.set("program", JSON.stringify(state.program));
      body.set("peaks", JSON.stringify(state.peaks));
      body.set("dwellMs", String(state.dwellMs || 0));
      response = await fetch("/api/shows", { method: "POST", body });
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Save failed.");
    const wasNew = !state.id;
    state.id = data.show.id;
    state.program = data.show.program;
    state.peaks = data.show.peaks;
    state.dwellMs = data.show.dwellMs || 0;
    state.dwellBackup = null;
    state.dwellBase = null;
    state.dirty = false;
    state.regenerationBackup = null;
    if (state.performanceBackup) els.performanceStatus.textContent = 'Take saved with this song.';
    state.performanceBackup = null;
    state.title = data.show.title;
    state.artist = data.show.artist || "";
    els.title.value = state.title;
    els.artist.value = state.artist;
    writeOffsetInputs();
    if (wasNew) await useStoredAudio(data.show.id);
    setStatus("Saved.");
    await refreshLibrary();
    await refreshCatalog();
    return true;
  } catch (error) {
    setStatus(error.message || "Save failed.");
    return false;
  } finally {
    state.busy = false;
    syncControls();
    paint();
  }
}

async function tweakShow() {
  const feedback = els.feedback.value.trim();
  if (!feedback) {
    setStatus("Describe what to change.");
    return;
  }
  state.busy = true;
  syncControls();
  setStatus("Updating Santa's light show…");
  try {
    const response = await fetch("/api/tweak", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        feedback,
        durationMs: state.durationMs,
        program: state.program,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The tweak could not be applied.");
    state.program = data.program;
    markDirty();
    els.feedback.value = "";
    setStatus(data.summary || "Updated Santa's light show.");
  } catch (error) {
    setStatus(error.message || "The tweak could not be applied.");
  } finally {
    state.busy = false;
    syncControls();
    paint();
  }
}

async function refreshLibrary() {
  if (!state.admin) return;
  try {
    const response = await fetch("/api/shows");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load saved shows.");
    state.shows = data.shows || [];
    renderLibrary();
  } catch (error) {
    els.library.replaceChildren();
    els.library.append(emptyItem(error.message || "Could not load saved shows."));
  }
}

function renderLibrary() {
  els.library.replaceChildren();
  if (!state.shows.length) {
    els.library.append(emptyItem("No saved carols yet."));
    return;
  }
  for (const show of state.shows) {
    const item = document.createElement("li");
    item.className = "library-item";
    if (show.id === state.id) item.classList.add("active");
    const open = document.createElement("button");
    open.type = "button";
    open.className = "show";
    const title = document.createElement("span");
    title.className = "show-title";
    title.textContent = show.title;
    open.append(title);
    if (show.artist) {
      const artist = document.createElement("span");
      artist.className = "show-artist";
      artist.textContent = show.artist;
      open.append(artist);
    }
    const meta = document.createElement("span");
    meta.className = "show-meta";
    meta.textContent = formatTime(show.durationMs);
    open.append(meta);
    open.addEventListener("click", () => loadShow(show.id));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "danger";
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", `Delete ${show.title}`);
    remove.addEventListener("click", () => deleteShow(show));
    item.append(open, remove);
    els.library.append(item);
  }
}

async function loadShow(id) {
  stopPerformance();
  const token = ++state.token;
  state.busy = true;
  syncControls();
  setStatus("Opening show…");
  try {
    const response = await fetch(`/api/shows/${id}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Show not found.");
    if (token !== state.token) return;
    stopAudio();
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
    state.file = null;
    const show = data.show;
    state.id = show.id;
    state.title = show.title;
    state.artist = show.artist || "";
    state.durationMs = show.durationMs;
    state.peaks = show.peaks;
    state.recordingSelection = null;
    state.program = show.program;
    state.dwellMs = show.dwellMs || 0;
    state.dwellBackup = null;
    state.dwellBase = null;
    writeGenerationInputs(show.program?.analysis);
    state.regenerationBackup = null;
    state.performanceBackup = null;
    state.dirty = false;
    els.title.value = show.title;
    els.artist.value = state.artist;
    writeOffsetInputs();
    els.editor.hidden = false;
    els.dropzone.hidden = true;
    await useStoredAudio(show.id);
    setStatus("Ready to play.");
  } catch (error) {
    if (token === state.token) setStatus(error.message || "Show not found.");
  } finally {
    if (token === state.token) {
      state.busy = false;
      syncControls();
      renderOffsets();
      paint();
      renderLibrary();
    }
  }
}

function useStoredAudio(id) {
  return new Promise((resolve) => {
    const onReady = () => {
      audio.removeEventListener("loadedmetadata", onReady);
      audio.removeEventListener("error", onError);
      resolve();
    };
    const onError = () => {
      audio.removeEventListener("loadedmetadata", onReady);
      audio.removeEventListener("error", onError);
      setStatus("The saved song could not be loaded.");
      resolve();
    };
    audio.addEventListener("loadedmetadata", onReady);
    audio.addEventListener("error", onError);
    audio.src = `/api/shows/${id}/audio`;
  });
}

async function deleteShow(show) {
  if (!confirm(`Delete “${show.title}”?`)) return;
  const response = await fetch(`/api/shows/${show.id}`, { method: "DELETE" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    setStatus(data.error || "Could not delete that show.");
    return;
  }
  if (state.id === show.id) resetEditor();
  setStatus("Deleted.");
  await refreshLibrary();
  await refreshCatalog();
}

function resetEditor() {
  stopPerformance();
  state.token += 1;
  state.busy = false;
  stopAudio();
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.id = null;
  state.title = "";
  state.artist = "";
  state.durationMs = 0;
  state.peaks = [];
  state.recordingSelection = null;
  state.program = emptyProgram();
  state.dwellMs = 0;
  state.dwellBackup = null;
  state.dwellBase = null;
  state.regenerationBackup = null;
  state.performanceBackup = null;
  state.file = null;
  state.objectUrl = null;
  state.dirty = false;
  audio.removeAttribute("src");
  audio.load();
  els.title.value = "";
  els.artist.value = "";
  writeOffsetInputs();
  els.feedback.value = "";
  writeGenerationInputs();
  els.editor.hidden = true;
  els.dropzone.hidden = false;
  syncControls();
  setStatus("");
  renderOffsets();
  renderLibrary();
  paint();
}

function paint() {
  drawWaveform();
  drawLanes();
  paintLights();
  updateClock();
}

function drawWaveform() {
  const canvas = els.waveform;
  const ctx = prepareCanvas(canvas);
  if (!ctx) return;
  const { width, height } = canvasSize(canvas);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#18241e";
  ctx.fillRect(0, 0, width, height);
  if (!state.peaks.length || !state.durationMs) return;
  ctx.beginPath();
  const mid = height / 2;
  state.peaks.forEach((peak, index) => {
    const x = (index / (state.peaks.length - 1)) * width;
    const y = mid - peak * (height * 0.42);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  for (let index = state.peaks.length - 1; index >= 0; index -= 1) {
    const x = (index / (state.peaks.length - 1)) * width;
    const y = mid + state.peaks[index] * (height * 0.42);
    ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = "rgba(240, 180, 41, 0.85)";
  ctx.fill();
  if (state.recordingSelection) {
    const x = state.recordingSelection.fromMs / state.durationMs * width;
    const w = (state.recordingSelection.toMs - state.recordingSelection.fromMs) / state.durationMs * width;
    ctx.fillStyle = 'rgba(126, 200, 227, 0.24)';
    ctx.fillRect(x, 0, w, height);
    ctx.strokeStyle = '#7ec8e3'; ctx.lineWidth = 2;
    ctx.strokeRect(x, 1, w, height - 2);
  }
  drawPlayhead(ctx, width, height, audioFraction());
}

function drawLanes() {
  const canvas = els.lanes;
  const ctx = prepareCanvas(canvas);
  if (!ctx) return;
  const { width, height } = canvasSize(canvas);
  ctx.clearRect(0, 0, width, height);
  const row = height / 8;
  for (let channel = 0; channel < 8; channel += 1) {
    const cue = cueMs(channel);
    ctx.fillStyle = channel % 2 === 0 ? "#1b2922" : "#16231d";
    ctx.fillRect(0, channel * row, width, row);
    ctx.fillStyle = CHANNEL_COLORS[channel];
    ctx.font = "12px Avenir Next, Segoe UI, sans-serif";
    ctx.fillText(String(channel + 1), 8, channel * row + row * 0.64);
    if (!state.durationMs) continue;
    for (const pulse of state.program.channels[channel] || []) {
      const start = Math.max(0, pulse.startMs);
      const end = Math.min(state.durationMs, pulse.startMs + pulse.durationMs);
      if (end <= start) continue;
      const x = (start / state.durationMs) * width;
      const w = Math.max(2, ((end - start) / state.durationMs) * width);
      const active = cue >= pulse.startMs && cue < pulse.startMs + pulse.durationMs;
      ctx.globalAlpha = active ? 1 : 0.78;
      ctx.fillStyle = CHANNEL_COLORS[channel];
      ctx.fillRect(x, channel * row + 6, w, row - 12);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = "#f6f1e6";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const marker = clamp(cue / state.durationMs, 0, 1) * width;
    ctx.moveTo(marker, channel * row + 4);
    ctx.lineTo(marker, channel * row + row - 4);
    ctx.stroke();
  }
}

function paintLights() {
  const channels = Array.from({ length: 8 }, (_, index) => state.performanceMode === 'recording' ? performanceChannels()[index] : channelOn(index, cueMs(index)));
  els.preview.forEach((section, index) => {
    section.classList.toggle("on", channels[index]);
  });
  if (state.output === 'photo') housePreview?.update(channels, designIsPlaying());
}

function channelOn(index, time) {
  const pulses = state.program.channels[index] || [];
  let low = 0;
  let high = pulses.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const pulse = pulses[mid];
    if (time < pulse.startMs) high = mid - 1;
    else if (time >= pulse.startMs + pulse.durationMs) low = mid + 1;
    else return true;
  }
  return false;
}

function prepareCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const { width, height } = canvasSize(canvas);
  const nextWidth = Math.max(1, Math.floor(width * dpr));
  const nextHeight = Math.max(1, Math.floor(height * dpr));
  if (canvas.width !== nextWidth || canvas.height !== nextHeight) {
    canvas.width = nextWidth;
    canvas.height = nextHeight;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function canvasSize(canvas) {
  const rect = canvas.getBoundingClientRect();
  return { width: rect.width || canvas.clientWidth || 300, height: rect.height || canvas.clientHeight || 100 };
}

function drawPlayhead(ctx, width, height, fraction) {
  const x = clamp(fraction, 0, 1) * width;
  ctx.strokeStyle = "#f6f1e6";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, 0);
  ctx.lineTo(x, height);
  ctx.stroke();
}

function startLoop() {
  stopLoop();
  const step = () => {
    if (state.performanceMode === 'recording' && playbackMs() >= state.performanceRange.toMs) {
      stopPerformance('Selected section recorded. Preview it, then Save to keep it, or Undo take.', state.performanceRange.toMs);
      return;
    }
    if (state.output === "house" && state.housePlaying && state.durationMs && playbackMs() >= state.durationMs) {
      state.housePositionMs = state.durationMs;
      state.housePlaying = false;
      state.houseSession = false;
      stopLoop();
      renderPlayLabel();
      paint();
      setStatus("House show finished.");
      return;
    }
    paint();
    state.raf = requestAnimationFrame(step);
  };
  state.raf = requestAnimationFrame(step);
}

function stopLoop() {
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = 0;
}

function stopAudio() {
  housePreview?.followSong();
  stopPerformance();
  const stopHouse = state.houseSession || state.housePlaying;
  audio.pause();
  state.housePlaying = false;
  state.houseSession = false;
  state.housePositionMs = 0;
  stopLoop();
  renderPlayLabel();
  if (stopHouse) syncLights("stop");
}

function seekPlayback(ms) {
  const clamped = clamp(ms, 0, state.durationMs || 0);
  if (state.output === "house") {
    state.housePositionMs = clamped;
    state.houseStartedAt = performance.now();
    paint();
    return;
  }
  const seconds = clamped / 1000;
  housePreview?.followSong();
  const limit = Number.isFinite(audio.duration) ? audio.duration : seconds;
  if (audio.src) audio.currentTime = clamp(seconds, 0, Math.max(0, limit));
  paint();
}

function updateClock() {
  const timeMs = playbackMs();
  els.clock.textContent = `${formatTime(timeMs)} / ${formatTime(state.durationMs)}`;
  const map = state.program.analysis?.tempoMap;
  els.tempoReadout.hidden = !map?.length;
  if (map?.length) {
    const entry = map[Math.min(map.length - 1, Math.max(0, Math.floor(timeMs / 2000)))];
    els.tempoReadout.textContent = entry.bpm && entry.confidence >= .45 ? `≈${Math.round(entry.bpm)} BPM` : "Tempo uncertain";
    els.tempoReadout.title = "Estimated local tempo from overlapping eight-second windows. Faster note subdivisions may occur between beats.";
  }
}

function markTimingDirty() {
  state.timingDirty = true;
  els.timingStatus.textContent = "Unsaved timing changes.";
  syncTimingControls();
}

function syncTimingControls() {
  els.timingControls.disabled = !state.timingLoaded || state.timingBusy;
  els.saveTiming.disabled = !state.timingLoaded || !state.timingDirty || state.timingBusy;
  els.saveTiming.textContent = state.timingBusy ? "Saving…" : "Save timing";
  syncMapControls();
}

async function loadTiming() {
  try {
    const response = await fetch("/api/lights/timing");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not load timing.");
    if (state.timingDirty) return;
    state.audioDelayMs = data.timing.audioDelayMs;
    state.turnOnLagMs = turnOnLagsFrom(data.timing.turnOnLagMs);
    state.channelMap = channelMapFrom(data.timing.channelMap);
    state.timingLoaded = true;
    writeOffsetInputs();
    renderOffsets();
    if (state.view === "map") renderMapToggles();
    paint();
    els.reloadTiming.hidden = true;
    els.timingStatus.textContent = "Saved timing applies to every song.";
  } catch (error) {
    els.timingStatus.textContent = error.message || "Could not load timing.";
    els.reloadTiming.hidden = false;
  }
  syncTimingControls();
}

async function saveTiming() {
  if (!state.timingLoaded || !state.timingDirty || state.timingBusy) return;
  state.timingBusy = true;
  syncTimingControls();
  try {
    const response = await fetch("/api/lights/timing", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        audioDelayMs: state.audioDelayMs,
        turnOnLagMs: state.turnOnLagMs,
        channelMap: state.channelMap,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not save timing.");
    state.timingDirty = false;
    els.timingStatus.textContent = "Timing saved for all songs. Applies when playback starts again.";
  } catch (error) {
    els.timingStatus.textContent = error.message || "Could not save timing. Try again.";
  } finally {
    state.timingBusy = false;
    syncTimingControls();
  }
}

function renderOffsets() {
  els.audioDelayReadout.textContent = offsetLabel(state.audioDelayMs, "earlier", "later");
  els.channelReadouts.forEach((readout, index) => {
    const lag = state.turnOnLagMs[index] || 0;
    readout.textContent = lag ? `${lag} ms` : "instant";
  });
  renderDwell();
}

function renderDwell() {
  if (!els.dwellReadout) return;
  els.dwellReadout.textContent = state.dwellMs ? `${state.dwellMs} ms` : "Off";
}

function writeOffsetInputs() {
  els.audioDelay.value = String(state.audioDelayMs);
  els.channelOffsets.forEach((input, index) => {
    input.value = String(state.turnOnLagMs[index] || 0);
  });
  if (els.dwell) els.dwell.value = String(state.dwellMs || 0);
  renderDwell();
}

function zeroTurnOnLags() {
  return [0, 0, 0, 0, 0, 0, 0, 0];
}

function beginDwellGesture() {
  if (!state.durationMs || state.dwellBase) return;
  state.dwellBase = structuredClone(state.program);
  if (!state.dwellBackup) {
    state.dwellBackup = {
      program: structuredClone(state.dwellBase),
      dwellMs: state.dwellMs,
      dirty: state.dirty,
    };
  }
}

function previewDwell() {
  if (!state.durationMs) return;
  beginDwellGesture();
  const dwellMs = Number(els.dwell.value);
  const source = state.dwellBase || state.program;
  state.dwellMs = dwellMs;
  state.program = {
    ...state.program,
    channels: source.channels.map((pulses) => applyDwell(pulses, dwellMs, state.durationMs)),
  };
  renderDwell();
  markDirty();
  paint();
}

function endDwellGesture() {
  state.dwellBase = null;
}

function undoDwell() {
  if (state.busy || !state.dwellBackup) return;
  const backup = state.dwellBackup;
  state.program = backup.program;
  state.dwellMs = backup.dwellMs;
  state.dirty = backup.dirty;
  state.dwellBackup = null;
  state.dwellBase = null;
  writeOffsetInputs();
  syncControls();
  paint();
  setStatus("Restored the pulses from before dwell.");
}

function identityChannelMap() {
  return [0, 1, 2, 3, 4, 5, 6, 7];
}

function channelMapFrom(value) {
  const identity = identityChannelMap();
  if (!Array.isArray(value) || value.length !== 8) return identity;
  const map = value.map((entry) => Number(entry));
  if (map.some((entry) => !Number.isInteger(entry) || entry < 0 || entry > 7)) return identity;
  if (new Set(map).size !== 8) return identity;
  return map;
}

function turnOnLagsFrom(value) {
  if (!Array.isArray(value) || value.length !== 8) return zeroTurnOnLags();
  return value.map((lag) => clamp(Math.round(Number(lag) || 0), 0, 2000));
}

function offsetLabel(value, negative, positive) {
  if (!value) return "on the beat";
  return `${Math.abs(value)} ms ${value < 0 ? negative : positive}`;
}

function playbackMs() {
  if (state.output === "house") {
    const elapsed = state.housePlaying ? performance.now() - state.houseStartedAt : 0;
    return clamp(state.housePositionMs + elapsed, 0, state.durationMs || 0);
  }
  return audio.src ? audio.currentTime * 1000 : 0;
}

function cueMs() {
  return playbackMs();
}

function audioFraction() {
  if (!state.durationMs) return 0;
  return playbackMs() / state.durationMs;
}

function syncControls() {
  const recording = performanceActive();
  const ready = !els.editor.hidden && state.durationMs > 0 && !state.busy && !recording;
  els.performanceRecord.disabled = !ready;
  els.performanceStop.disabled = !recording;
  els.performanceUndo.hidden = !state.performanceBackup;
  els.performanceUndo.disabled = !ready;
  els.performanceHouse.disabled = recording;
  renderPerformanceKeys();
  renderRecordingSelection();
  els.play.disabled = !ready;
  els.playWhere.disabled = !ready;
  els.save.disabled = !ready || (!state.file && !state.id);
  els.tweak.disabled = !ready;
  els.regenerate.disabled = !ready || (!state.file && !state.id);
  els.regenerate.textContent = state.busy ? "Working…" : "Regenerate";
  els.undoRegenerate.hidden = !state.regenerationBackup;
  els.undoRegenerate.disabled = !ready;
  if (els.undoDwell) {
    els.undoDwell.hidden = !state.dwellBackup;
    els.undoDwell.disabled = !ready;
  }
  if (els.dwell) els.dwell.disabled = !state.durationMs || state.busy || recording;
  els.generationStep.disabled = state.busy || recording;
  if (els.generationSmoothness) els.generationSmoothness.disabled = state.busy || recording;
  if (els.generationFollow) els.generationFollow.disabled = state.busy || recording;
  if (els.generationMode) {
    const useSoundGroups = els.generationMode.value === "sound-groups";
    els.generationMode.disabled = state.busy || recording;
    els.generationFollowControl.hidden = useSoundGroups;
    els.arrangedGenerationHint.hidden = useSoundGroups;
    els.arrangedAccentHint.hidden = useSoundGroups;
    els.soundGroupPanel.hidden = !useSoundGroups;
    els.soundGroupPanel.disabled = state.busy || recording;
    const autoPick = els.autoSoundGroups.checked;
    els.autoSoundGroupsControl.hidden = !useSoundGroups;
    els.autoAssignInstrumentsControl.hidden = autoPick;
    els.autoAssignInstruments.disabled = !ready || (!state.file && !state.id);
    els.soundChannelControls.hidden = state.soundGroupsMirrored || autoPick;
    els.soundPairControls.hidden = !state.soundGroupsMirrored || autoPick;
    els.soundChannelHint.hidden = state.soundGroupsMirrored || autoPick;
    els.soundPairHint.hidden = !state.soundGroupsMirrored || autoPick;
    els.pitchedSoundHint.hidden = autoPick;
    els.autoSoundGroupsHint.hidden = !autoPick;
    els.frequencyFollowControl.hidden = !autoPick;
    els.frequencyFollowHint.hidden = !autoPick;
    if (autoPick) renderFrequencyFollow();
    els.frequencyResponseControl.hidden = !useSoundGroups;
    els.frequencyResponseHint.hidden = !useSoundGroups;
    const analysis = state.program.analysis;
    const currentLayout = analysis?.mirrorChannels === state.soundGroupsMirrored;
    const picks = useSoundGroups && autoPick && currentLayout
      ? analysis.frequencyRanges ?? analysis.autoSoundGroups : null;
    els.autoSoundGroupPicks.hidden = !picks;
    if (picks) {
      const items = picks.map((pick, index) => {
        const name = analysis.frequencyRanges && pick
          ? `${pick.lowHz.toLocaleString()}–${pick.highHz.toLocaleString()} Hz · ${pick.trigger === "hits" ? "attacks" : "sustained sounds"}`
          : soundSources.find(([id]) => id === pick)?.[1] ?? "Unused";
        const item = document.createElement("li");
        const label = state.soundGroupsMirrored ? `Lights ${index + 1} + ${8 - index}` : `Light ${index + 1}`;
        item.textContent = `${label} · ${name}`;
        return item;
      });
      els.autoSoundGroupPicks.replaceChildren(...items);
    }
  }
  syncTimingControls();
  els.title.disabled = state.busy || recording;
  els.artist.disabled = state.busy || recording;
  els.unsaved.hidden = !state.dirty || els.editor.hidden;
  renderPlayLabel();
}

function markDirty() {
  state.dirty = true;
  syncControls();
}

function setStatus(message) {
  els.status.textContent = message;
}

function setMapStatus(message) {
  els.mapStatus.textContent = message;
}

function renderMapToggles() {
  const count = state.channelCount || 8;
  if (state.mapChannels.length !== count) {
    state.mapChannels = Array.from({ length: count }, (_, index) => Boolean(state.mapChannels[index]));
  }
  els.mapToggles.innerHTML = "";
  for (let index = 0; index < count; index += 1) {
    const on = Boolean(state.mapChannels[index]);
    const item = document.createElement("li");
    item.classList.toggle("is-on", on);
    const outlet = state.channelMap[index] ?? index;
    const options = identityChannelMap().map((physical) => {
      const selected = physical === outlet ? " selected" : "";
      return `<option value="${physical}"${selected}>${physical + 1}</option>`;
    }).join("");
    item.innerHTML = `
      <span class="bulb" aria-hidden="true"></span>
      <span class="channel-label">Channel ${index + 1}<small>${on ? "On" : "Off"}</small></span>
      <label class="map-outlet">Outlet
        <select data-map-outlet="${index}" aria-label="Outlet for channel ${index + 1}">${options}</select>
      </label>
      <button type="button" class="ghost map-sync-test" data-map-sync="${index}" aria-label="Sync test for channel ${index + 1}">Sync test</button>
      <label class="map-switch">
        <input type="checkbox" data-map-channel="${index}" ${on ? "checked" : ""} aria-label="Toggle channel ${index + 1}" />
        <span></span>
      </label>
    `;
    els.mapToggles.appendChild(item);
  }
  for (const button of els.mapToggles.querySelectorAll("[data-map-sync]")) {
    button.addEventListener("click", () => testChannelSync(Number(button.dataset.mapSync)));
  }
  for (const input of els.mapToggles.querySelectorAll("[data-map-channel]")) {
    input.addEventListener("change", () => {
      const index = Number(input.dataset.mapChannel);
      const next = state.mapChannels.slice();
      next[index] = input.checked;
      setMapChannels(next, input.checked ? `Channel ${index + 1} on.` : `Channel ${index + 1} off.`);
    });
  }
  for (const select of els.mapToggles.querySelectorAll("[data-map-outlet]")) {
    select.addEventListener("change", () => {
      const index = Number(select.dataset.mapOutlet);
      const physical = Number(select.value);
      const map = state.channelMap.slice();
      const previous = map[index];
      if (previous === physical) return;
      const other = map.indexOf(physical);
      map[index] = physical;
      if (other !== -1 && other !== index) map[other] = previous;
      saveChannelMap(map);
    });
  }
  syncMapControls();
}

async function saveChannelMap(nextMap) {
  if (!state.admin || state.mapBusy) return;
  const previous = state.channelMap.slice();
  state.channelMap = nextMap.slice();
  renderMapToggles();
  state.mapBusy = true;
  syncMapControls();
  try {
    const response = await fetch("/api/lights/timing", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ channelMap: state.channelMap }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not save the outlet assignment.");
    state.channelMap = channelMapFrom(data.timing?.channelMap);
    state.timingLoaded = true;
  } catch (error) {
    state.channelMap = previous;
    renderMapToggles();
    setMapStatus(error.message || "Could not save the outlet assignment.");
    return;
  } finally {
    state.mapBusy = false;
    syncMapControls();
  }
  renderMapToggles();
  if (state.lightsOnline) {
    await setMapChannels(state.mapChannels.slice(), "Outlet assignment saved.");
  } else {
    setMapStatus("Outlet assignment saved. It applies the next time a song starts.");
  }
}

function syncMapControls() {
  const ready = state.lightsOnline === true && !state.mapBusy;
  els.mapAllOff.disabled = !ready;
  els.mapAllOn.disabled = !ready;
  for (const button of els.mapToggles.querySelectorAll("[data-map-sync]")) {
    button.disabled = !ready || !state.timingLoaded || state.timingDirty || state.timingBusy;
  }
  for (const input of els.mapToggles.querySelectorAll("[data-map-channel]")) {
    input.disabled = !ready;
  }
  for (const select of els.mapToggles.querySelectorAll("[data-map-outlet]")) {
    select.disabled = state.mapBusy;
  }
}

async function testChannelSync(channel) {
  if (!state.admin || !state.lightsOnline || state.mapBusy || !state.timingLoaded || state.timingDirty || state.timingBusy) return;
  state.mapBusy = true;
  syncMapControls();
  setMapStatus(`Preparing channel ${channel + 1} sync test…`);
  try {
    await state.performanceDrain;
    const response = await fetch("/api/lights/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "sync_test", channel }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "Could not start the sync test.");
    state.housePlaying = false;
    state.houseSession = false;
    state.hardStopped = true;
    stopLoop();
    renderPlayLabel();
    state.mapChannels.fill(false);
    renderMapToggles();
    setMapStatus(`Testing channel ${channel + 1}. The light should stay on for the whole beep. Off early means more audio delay; on late means more turn-on lag.`);
    await new Promise(resolve => setTimeout(resolve, data.syncTestDurationMs || 8000));
    setMapStatus(`Channel ${channel + 1} test complete. Adjust and save timing, then test again.`);
  } catch (error) {
    setMapStatus(error.message || "Could not start the sync test.");
  } finally {
    state.mapBusy = false;
    syncMapControls();
  }
}

async function setMapChannels(channels, message, allAction) {
  if (!state.admin || state.mapBusy) return;
  state.mapBusy = true;
  syncMapControls();
  try {
    await state.performanceDrain;
    const response = await fetch(allAction ? "/api/lights/all" : "/api/lights/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(allAction ? { action: allAction } : { action: "manual", channels, playAudio: false }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      state.lightsOnline = false;
      renderLightsStatus();
      setMapStatus(data.error || "Laptop light player is offline.");
      renderMapToggles();
      return;
    }
    state.lightsOnline = true;
    renderLightsStatus();
    state.mapChannels = Array.from(
      { length: state.channelCount },
      (_, index) => Boolean((data.manualChannels || channels)[index]),
    );
    state.housePlaying = false;
    state.houseSession = false;
    stopLoop();
    renderPlayLabel();
    renderMapToggles();
    setMapStatus(message || "Updated house lights.");
  } catch {
    state.lightsOnline = false;
    renderLightsStatus();
    setMapStatus("Laptop light player is offline.");
    renderMapToggles();
  } finally {
    state.mapBusy = false;
    syncMapControls();
  }
}

function lightsPayload(action) {
  const payload = {
    action,
    positionMs: Math.round(playbackMs()),
    program: state.program,
    durationMs: state.durationMs,
    playAudio: true,
  };
  if (state.id) payload.showId = state.id;
  return payload;
}

async function syncLights(action) {
  if (!state.admin || !state.durationMs || !state.program) return false;
  const token = ++state.lightsSync;
  try {
    const response = await fetch("/api/lights/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(lightsPayload(action)),
    });
    const data = await response.json().catch(() => ({}));
    if (token !== state.lightsSync) return false;
    if (!response.ok) {
      state.lightsOnline = false;
      renderLightsStatus();
      setStatus(data.error || "Laptop light player is offline.");
      return false;
    }
    state.lightsOnline = true;
    renderLightsStatus();
    if (
      (action === "play" || action === "pause" || action === "seek") &&
      typeof data.positionMs === "number" &&
      state.output === "house"
    ) {
      state.housePositionMs = data.positionMs;
      state.houseStartedAt = performance.now();
    }
    return true;
  } catch {
    if (token !== state.lightsSync) return false;
    state.lightsOnline = false;
    renderLightsStatus();
    setStatus("Laptop light player is offline.");
    return false;
  }
}

function applyLightsHealth(data) {
  if (Number.isFinite(data.channelCount) && data.channelCount > 0) {
    const count = Math.min(8, Math.max(1, Math.round(data.channelCount)));
    if (count !== state.channelCount) {
      state.channelCount = count;
      state.mapChannels = Array.from({ length: count }, (_, index) => Boolean(state.mapChannels[index]));
      if (state.view === "map") renderMapToggles();
    }
  }
  if (Array.isArray(data.manualChannels) && data.manualChannels.length) {
    state.mapChannels = Array.from({ length: state.channelCount }, (_, index) => Boolean(data.manualChannels[index]));
    if (state.view === "map") renderMapToggles();
  }
  if (!state.autoShuffleBusy && typeof data.autoShuffleEnabled === "boolean") state.autoShuffleEnabled = data.autoShuffleEnabled;
  renderAutoShuffle();
  state.playlistActive = Boolean(data.playlistActive);
  state.audioPlaying = Boolean(data.audioPlaying);
  if (typeof data.hardStopped === "boolean") state.hardStopped = data.hardStopped;
  state.trackDurationMs =
    Number.isFinite(data.trackDurationMs) && data.trackDurationMs > 0
      ? data.trackDurationMs
      : null;
  const durationForSync =
    state.trackDurationMs ||
    resolveNowPlaying()?.durationMs ||
    0;
  state.endsAtMs = resolveEndsAtMs(data, durationForSync);
  state.playlistShowId =
    typeof data.playlistShowId === "string" && data.playlistShowId
      ? data.playlistShowId
      : typeof data.audioShowId === "string" && data.audioShowId
        ? data.audioShowId
        : null;
  if (typeof data.playlistQueueEntryId === "string" && data.playlistQueueEntryId) {
    state.playingQueueId = data.playlistQueueEntryId;
  } else if (!state.playlistActive) {
    state.playingQueueId = null;
  } else if (!data.playlistQueueEntryId) {
    state.playingQueueId = null;
  }
}

function syncListeningFromHealth() {
  if (!state.listening) return;
  const showId = state.playlistShowId;
  const stillPlaying = Boolean(state.playlistActive || state.audioPlaying || state.endsAtMs);
  if (!stillPlaying || !showId || (state.listenShowId && showId !== state.listenShowId)) {
    stopListening(
      !stillPlaying
        ? "House playback stopped."
        : "The song changed — tap Listen again.",
    );
    return;
  }
  if (Number.isFinite(state.endsAtMs)) {
    state.listenEndsAtMs = state.endsAtMs;
  }
  if (Number.isFinite(state.trackDurationMs) && state.trackDurationMs > 0) {
    state.listenDurationMs = state.trackDurationMs;
  }
  seekListenAudio(state.listenDurationMs, state.listenEndsAtMs, { force: false });
}

async function checkLightsHealth() {
  try {
    const response = await fetch("/api/lights/health");
    const data = await response.json().catch(() => ({}));
    state.lightsOnline = response.ok && data.online !== false;
    if (response.ok) {
      const wasActive = state.playlistActive;
      const prevId = state.playingQueueId;
      const prevShowId = state.playlistShowId;
      const prevEndsAt = state.endsAtMs;
      applyLightsHealth(data);
      syncListeningFromHealth();
      if (
        wasActive !== state.playlistActive ||
        prevId !== state.playingQueueId ||
        prevShowId !== state.playlistShowId
      ) {
        await refreshQueue();
      } else if (
        prevEndsAt !== state.endsAtMs ||
        state.queue.some((entry) => entry.status === "playing") ||
        state.playlistActive
      ) {
        renderQueue();
      }
    } else {
      state.endsAtMs = null;
      state.audioPlaying = false;
      syncListeningFromHealth();
      renderQueue();
    }
  } catch {
    state.lightsOnline = false;
    state.endsAtMs = null;
    state.audioPlaying = false;
    syncListeningFromHealth();
  }
  renderLightsStatus();
  renderLivePlayer(resolveNowPlaying());
}

function titleFromFile(name) {
  return name.replace(/\.mp3$/i, "").replace(/[_-]+/g, " ").trim().slice(0, 120) || "Untitled show";
}

function formatTime(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

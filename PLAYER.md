# Player reference

## API

- `GET /health`: playback, queue progress, and audio status.
- `GET /audio/{show_id}`: cached audio metadata.
- `PUT /audio/{show_id}`: upload and decode audio (up to 32 MiB).
- `POST /session`: play, pause, seek, or stop a show or playlist.

The Map lights page has a **Sync test** button for each channel. Save timing
changes first, then test: the laptop plays a one-second 880 Hz beep through its
normal audio output and powers the assigned outlet with the saved calibration.
A test passes when the light is visibly on for the whole beep. The test
replaces playback and leaves the lights off. Restart the local service after
updating to enable the `sync_test` session action. The action accepts an
eight-boolean `channels` array with exactly one physical channel selected, plus
`audioDelayMs` and `turnOnLagMs`; it returns `syncTestDurationMs`. Bodies that
still send `musicOffsetMs`, `lightsOffsetMs`, and `channelOffsetsMs` are
converted.

Startup prints the git commit the process was started from, so a stale build is
obvious before a sync test.

`audioDelayMs` shifts every light edge later than the audio position. Set it to
the speaker or FM-transmitter delay: the light should go off as the beep ends.
`turnOnLagMs` is one value per light. Power turns on that much earlier and the
off edge stays put, so the light should come on as the beep starts. Calibrate
the audio delay first, then each light. Overlapping power intervals merge, and
an off gap shorter than 250 ms is bridged so a relay never chatters. That
bridge never delays an ON. How long a flash stays on is part of the saved show,
not this server.

Outlet command failures log the plug, outlet, channel, requested state, and
elapsed time. The default command deadline is two seconds; override it with
`./run-live.sh --command-timeout <seconds>`.

## Tests

```sh
.venv/bin/python -m unittest -v
```

Tests use fake audio and outlet devices and do not switch physical plugs.

### Keyboard performance recording

Design mode in the web app can record Q/W/E/R/T/Y/U/I holds on eight independent
channels. Enable Mirror channels to use Q/W/E/R for reversed channel pairs instead.
The song plays in the browser during recording. Optional house monitoring sends
manual channel states with a renewable `leaseMs: 1500` timeout. The local player
releases held lights when that timeout expires, including after a disconnected
browser. Restart the local player after updating this code to enable the timeout.
Recorded short taps keep their original duration. How long a flash stays on is
set per song in the designer and saved into the show.

### Auto-shuffle control

The admin button on the jukebox page saves a global auto-shuffle setting (on by
default). `POST /session` with `action: "playback_mode"` and a boolean
`autoShuffleEnabled` applies it to the player. Disabling it removes library
shuffle tracks, preserves requested songs, and leaves every light on when the
last request finishes. Play and insert-request commands also carry the mode;
cloud health checks restore it after a player restart. Explicit Stop still
turns lights off. Deploy the web app and migration `0012_auto_shuffle.sql`, then
restart the laptop player with the updated code to enable the button.

### Admin play history

The cloud app's **Play history** view counts each actual song start, including
queue requests, automatic shuffle, and saved songs played from Design. It records
the requester's guest or signed-in identity, local start time, and song details.
Pause/resume and seeking within a play keep the same event ID; replaying from the
beginning creates a new play. Sync tests and light-only previews do not count.

Use the updated cloud app (migration `0015_play_history.sql`) together with the
updated `player.py` and `cloud.py`, then restart the laptop player. Keep the
existing cloud webhook URL and secret configured. Tracking starts with this
version; old queue rows cannot supply reliable historical start times.

Start notifications are saved to `.cache/play-history-outbox.json` before sending.
If the cloud is unavailable, later notifications retry those starts using the same
IDs, including after a player restart. Keep this file until it is emptied by
successful delivery. Delayed starts only update history and cannot rewind the
cloud queue to an old song. The admin view supports rolling 24-hour, 7-day,
30-day and all-time totals, song breakdowns, and paginated individual plays.

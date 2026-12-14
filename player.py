"""Schedule designer program cues; optionally play the show MP3 locally."""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field

from audio import AudioLibrary, AudioOutput
from program import (
    Cue,
    build_cues,
    channel_on,
    normalize_offsets,
    normalize_program,
    power_pulses,
    timing_from_legacy,
)


@dataclass
class SessionConfig:
    program: dict
    audio_delay_ms: float = 0
    turn_on_lags_ms: list[float] = field(default_factory=lambda: [0.0] * 8)
    show_id: str | None = None
    play_audio: bool = True
    duration_ms: float = 0
    queue_entry_id: str | None = None
    sync_test: bool = False
    title: str = ""
    artist: str = ""
    requester: dict | None = None
    play_event: dict | None = None


class LightPlayer:
    """One active session that drives outlets (and optional local audio)."""

    def __init__(
        self,
        *,
        outlets=None,
        preview: bool = False,
        command_timeout: float = 2.0,
        library: AudioLibrary | None = None,
        audio_out: AudioOutput | None = None,
        play_audio: bool = True,
        cloud_notify=None,
    ):
        self.outlets = outlets
        self.preview = preview
        self.command_timeout = command_timeout
        self.library = library or AudioLibrary()
        self.audio_out = audio_out or AudioOutput()
        self.play_audio_default = play_audio
        self.cloud_notify = cloud_notify
        self.channel_count = 0 if preview and outlets is None else (
            outlets.channel_count if outlets is not None else 4
        )
        self._task: asyncio.Task | None = None
        self._manual_lease_task: asyncio.Task | None = None
        self._stop = asyncio.Event()
        self._running = False
        self._paused = False
        self._config: SessionConfig | None = None
        self._cues: list[Cue] = []
        self._origin_perf: float | None = None
        self._position_ms = 0.0
        self._lock = asyncio.Lock()
        self._playlist: list[SessionConfig] = []
        self._playlist_index = 0
        self._playlist_finished: list[str] = []
        self._playlist_active = False
        self._auto_shuffle_enabled = True
        self._manual_states: tuple[bool, ...] | None = None
        self._skip_requested = False
        self._notify_tasks: set[asyncio.Task] = set()
        self._started_queue_ids: dict[str, None] = {}

    @property
    def status(self) -> dict:
        audio = self.audio_out.status
        current = None
        if self._playlist_active and 0 <= self._playlist_index < len(self._playlist):
            current = self._playlist[self._playlist_index]
        duration_ms = self.track_duration_ms()
        position_ms = self.current_position_ms()
        ends_at_ms = None
        if self._running and not self._paused and duration_ms > 0:
            remaining = max(0.0, duration_ms - position_ms)
            ends_at_ms = round(time.time() * 1000 + remaining)
        return {
            "playEvent": self._config.play_event if self._config else None,
            "running": self._running,
            "paused": self._paused,
            "preview": self.preview,
            "channelCount": self.channel_count,
            "positionMs": round(position_ms),
            "trackDurationMs": round(duration_ms) if duration_ms > 0 else None,
            "endsAtMs": ends_at_ms,
            "connected": self.outlets is not None and not self.preview,
            "playAudio": self.play_audio_default,
            "cachedShows": list(self.library._items.keys()),
            "autoShuffleEnabled": self._auto_shuffle_enabled,
            "playlistActive": self._playlist_active,
            "playlistIndex": self._playlist_index if self._playlist_active else 0,
            "playlistLength": len(self._playlist) if self._playlist_active else 0,
            "playlistQueueEntryId": current.queue_entry_id if current else None,
            "playlistShowId": current.show_id if current else None,
            "playlistFinishedIds": list(self._playlist_finished),
            "manualChannels": list(self._manual_states) if self._manual_states is not None else None,
            **audio,
        }

    def track_duration_ms(self) -> float:
        config = self._config
        if config and config.show_id:
            item = self.library.get(config.show_id)
            if item is not None:
                duration = getattr(item, "duration_ms", None)
                if duration is not None and float(duration) > 0:
                    return float(duration)
        if config and config.duration_ms > 0:
            return float(config.duration_ms)
        return 0.0

    def current_position_ms(self) -> float:
        if self._running and not self._paused:
            audio_origin = self.audio_out.audio_origin_perf()
            if audio_origin is not None:
                return max(0.0, (time.perf_counter() - audio_origin) * 1000)
            if self._origin_perf is not None:
                return max(0.0, (time.perf_counter() - self._origin_perf) * 1000)
        return self._position_ms

    async def ensure_connected(self):
        if self.preview or self.outlets is None:
            return
        if self.outlets.devices:
            return
        await self.outlets.connect()
        self.outlets.started = True
        self.channel_count = self.outlets.channel_count
        await asyncio.wait_for(
            self.outlets.apply((False,) * self.channel_count, force=True),
            timeout=self.command_timeout,
        )

    async def handle(self, body: dict) -> dict:
        action = str(body.get("action") or "").lower()
        if action not in {"play", "pause", "seek", "stop", "manual", "skip", "insert_requests", "playback_mode", "sync_test"}:
            raise ValueError(
                "action must be play, pause, seek, stop, manual, skip, insert_requests, playback_mode, or sync_test"
            )

        async with self._lock:
            if action == "playback_mode":
                await self._set_playback_mode(body)
                return {"ok": True, **self.status}
            if action in {"play", "insert_requests"} and "autoShuffleEnabled" in body:
                if not isinstance(body["autoShuffleEnabled"], bool):
                    raise ValueError("autoShuffleEnabled must be a boolean")
                self._auto_shuffle_enabled = body["autoShuffleEnabled"]
            if action == "stop":
                await self._stop_session()
                return {"ok": True, **self.status}
            if action == "skip":
                await self._skip_session()
                return {"ok": True, **self.status}
            if action == "pause":
                await self._pause_session(body)
                return {"ok": True, **self.status}
            if action == "seek":
                await self._seek_session(body)
                return {"ok": True, **self.status}
            if action == "sync_test":
                duration = await self._sync_test_session(body)
                return {"ok": True, **self.status, "syncTestDurationMs": duration}
            if action == "manual":
                await self._manual_session(body)
                return {"ok": True, **self.status}
            if action == "insert_requests":
                await self._insert_requests_session(body)
                return {"ok": True, **self.status}
            await self._play_session(body)
            return {"ok": True, **self.status}

    async def _idle_lights(self):
        if self._auto_shuffle_enabled:
            await self._all_off()
            return
        await self.ensure_connected()
        self._manual_states = (True,) * (self.channel_count or 4)
        await self._apply_states(self._manual_states, 0)

    async def _set_playback_mode(self, body: dict):
        enabled = body.get("autoShuffleEnabled")
        if not isinstance(enabled, bool):
            raise ValueError("autoShuffleEnabled must be a boolean")
        self._auto_shuffle_enabled = enabled
        if enabled:
            return
        if self._playlist_active:
            # Preserve the current request and every upcoming request, dropping library songs.
            current = self._playlist[self._playlist_index]
            self._playlist = self._playlist[:self._playlist_index + 1] + [
                item for item in self._playlist[self._playlist_index + 1:]
                if item.queue_entry_id
            ]
            if not current.queue_entry_id:
                await self._skip_session()
        elif not self._running and not self.audio_out.status.get("audioPlaying"):
            await self._idle_lights()

    async def _insert_requests_session(self, body: dict):
        """Replace upcoming request tracks after the current song; keep shuffle tail."""
        if not self._playlist_active or not self._playlist:
            raise ValueError("no active playlist")
        playlist = body.get("playlist")
        if playlist is None:
            raise ValueError("playlist is required")
        items = self._read_playlist(playlist, body)
        items = [item for item in items if item.queue_entry_id not in self._started_queue_ids]
        for item in items:
            self._validate_audio(item)
        head = self._playlist[: self._playlist_index + 1]
        tail = [
            item
            for item in self._playlist[self._playlist_index + 1 :]
            if self._auto_shuffle_enabled and not item.queue_entry_id
        ]
        self._playlist = head + items + tail
        print(
            f"Playlist insert_requests: {len(items)} request(s) after index "
            f"{self._playlist_index} (length {len(self._playlist)})"
        )

    async def _play_session(self, body: dict):
        playlist = body.get("playlist")
        if playlist is not None:
            items = self._read_playlist(playlist, body)
            if not items:
                raise ValueError("playlist is empty")
            # Health polling and queue submission can race to start the same
            # request. Decide under handle()'s lock before replacing the runner.
            # Keep this across stop/end so a delayed command cannot replay it.
            if items[0].queue_entry_id in self._started_queue_ids:
                return
            for item in items:
                self._validate_audio(item)
            await self.ensure_connected()
            await self._cancel_runner()
            self._manual_states = None
            self._playlist = items
            self._playlist_index = 0
            self._playlist_finished = []
            self._playlist_active = True
            self._skip_requested = False
            self._paused = False
            self._running = True
            self._stop.clear()
            await self._start_item(items[0], float(body.get("positionMs") or 0))
            self._task = asyncio.create_task(self._run_playlist(), name="playlist-session")
            return

        config = self._read_config(body)
        self._validate_audio(config)
        position_ms = float(body.get("positionMs") or 0)
        if (self._paused and self._config and self._config.show_id == config.show_id
                and position_ms > 0):
            config.play_event = self._config.play_event
        await self.ensure_connected()
        await self._cancel_runner()
        self._manual_states = None
        self._clear_playlist()
        self._paused = False
        self._running = True
        self._stop.clear()
        await self._start_item(config, position_ms)
        self._task = asyncio.create_task(self._run_single(), name="light-session")

    async def _sync_test_session(self, body: dict):
        channels = body.get("channels")
        if (not isinstance(channels, list) or len(channels) != 8
                or any(type(value) is not bool for value in channels)
                or sum(channels) != 1):
            raise ValueError("Select exactly one channel for the sync test")
        channel = channels.index(True)
        await self.ensure_connected()
        if channel >= (self.channel_count or 4):
            raise ValueError("That channel is not connected")
        delay, lags = self._timing(body)
        lag = lags[channel]
        # The beep occupies [start, start + 1000) of the audio. The same span is
        # the designed pulse, so the normal pipeline is what gets calibrated:
        # audio delay lines the light's OFF up with the end of the beep, and
        # turn-on lag lines its ON up with the start.
        start = int(500 + max(0, lag - delay))
        off_at = start + 1000 + delay
        duration = int(max(start + 1000, off_at) + 500)
        tone = self.library.sync_tone(start, duration)
        program = {"version": 1, "channels": [
            [{"startMs": start, "durationMs": 1000}] if enabled else []
            for enabled in channels
        ]}
        await self._play_session({
            **body, "program": program, "showId": tone.show_id,
            "durationMs": duration, "playAudio": True,
            "audioDelayMs": delay, "turnOnLagMs": lags,
        })
        self._config.sync_test = True
        on_cue = next(cue for cue in self._cues if cue.outlets[channel])
        off_cue = next(cue for cue in self._cues
                       if cue.time_ms > on_cue.time_ms and not cue.outlets[channel])
        print(
            f"Sync test: channel={channel + 1} "
            f"beep={start}..{start + 1000}ms "
            f"power={on_cue.time_ms}..{off_cue.time_ms}ms "
            f"audioDelayMs={delay:g} turnOnLagMs={lag:g}",
            flush=True,
        )
        return duration

    def _validate_audio(self, config: SessionConfig):
        if not config.play_audio:
            return
        if not config.show_id:
            raise ValueError("showId is required when playAudio is true")
        if self.library.get(config.show_id) is None:
            raise ValueError(f"Audio for show {config.show_id} is not cached; upload it before playback")

    async def _start_item(self, config: SessionConfig, position_ms: float):
        try:
            await self._arm_item(config, position_ms)
        except Exception:
            await self._stop_session()
            raise

    async def _arm_item(self, config: SessionConfig, position_ms: float):
        self._validate_audio(config)
        self._config = config
        self._cues = self._cues_for(config)
        self._position_ms = max(0.0, position_ms)

        used_audio = False
        if config.play_audio and config.show_id:
            item = self.library.get(config.show_id)
            if item is not None:
                await self.audio_out.play(item, self._position_ms)
                used_audio = True
                origin = self.audio_out.audio_origin_perf()
                self._origin_perf = origin

        if not used_audio:
            await self.audio_out.stop()
            self._origin_perf = time.perf_counter() - self._position_ms / 1000

        await self._apply_at(self._position_ms)
        if config.queue_entry_id:
            self._started_queue_ids[config.queue_entry_id] = None
            if len(self._started_queue_ids) > 10000:
                del self._started_queue_ids[next(iter(self._started_queue_ids))]
        if used_audio and not config.sync_test and config.play_event is None:
            config.play_event = {
                "id": str(uuid.uuid4()), "showId": config.show_id,
                "queueEntryId": config.queue_entry_id,
                "title": config.title, "artist": config.artist,
                "startedAtMs": round(time.time() * 1000),
                "automatic": self._playlist_active and not config.queue_entry_id,
                "requester": config.requester,
            }
            await self._notify_cloud("track_started")

    async def _pause_session(self, body: dict):
        self._clear_playlist()
        if body.get("program") is not None and self._config is None:
            self._config = self._read_config(body)
        position = body.get("positionMs")
        if position is not None:
            self._position_ms = max(0.0, float(position))
        else:
            self._position_ms = self.current_position_ms()
        await self._cancel_runner()
        await self.audio_out.pause()
        self._paused = True
        self._running = False
        self._origin_perf = None
        self._manual_states = None
        await self._all_off()

    async def _seek_session(self, body: dict):
        self._clear_playlist()
        if self._config is None and body.get("program") is not None:
            self._config = self._read_config(body)
            self._cues = self._cues_for(self._config)
        if self._config is None:
            raise ValueError("seek requires an active session or a program")
        if body.get("showId"):
            self._config.show_id = str(body["showId"])
        if "playAudio" in body:
            self._config.play_audio = bool(body.get("playAudio"))
        position_ms = max(0.0, float(body.get("positionMs") or 0))
        was_playing = self._running and not self._paused
        await self._cancel_runner()
        self._position_ms = position_ms
        if was_playing:
            self._paused = False
            self._running = True
            self._stop.clear()
            await self._start_item(self._config, position_ms)
            self._task = asyncio.create_task(self._run_single(), name="light-session")
        else:
            await self.audio_out.stop()
            self._origin_perf = None
            self._running = False
            self._paused = True
            await self._all_off()

    async def _manual_session(self, body: dict):
        lease_ms = body.get("leaseMs")
        if lease_ms is not None and (
            not isinstance(lease_ms, (int, float)) or not 200 <= lease_ms <= 5000
        ):
            raise ValueError("leaseMs must be between 200 and 5000")
        channels = body.get("channels")
        if not isinstance(channels, list):
            raise ValueError("channels must be an array of booleans")
        await self.ensure_connected()
        count = self.channel_count or 4
        states = tuple(
            bool(channels[index]) if index < len(channels) else False
            for index in range(count)
        )
        await self._cancel_runner()
        await self.audio_out.stop()
        self._running = False
        self._paused = False
        self._origin_perf = None
        self._position_ms = 0.0
        self._config = None
        self._cues = []
        self._clear_playlist()
        self._manual_states = states
        if lease_ms is not None:
            self._manual_lease_task = asyncio.create_task(
                self._expire_manual_lease(lease_ms / 1000), name="manual-key-lease"
            )
        await self._apply_states(states, 0)

    async def _expire_manual_lease(self, seconds: float):
        try:
            await asyncio.sleep(seconds)
            async with self._lock:
                self._manual_states = (False,) * (self.channel_count or 4)
                await self._all_off()
        finally:
            self._manual_lease_task = None

    async def _stop_session(self):
        await self._cancel_runner()
        await self.audio_out.stop()
        self._running = False
        self._paused = False
        self._origin_perf = None
        self._position_ms = 0.0
        self._config = None
        self._cues = []
        self._clear_playlist()
        self._manual_states = None
        self._skip_requested = False
        await self._all_off()

    async def _skip_session(self):
        """Advance to the next playlist track, or stop if none remain."""
        self._manual_states = None
        if self._playlist_active and self._playlist:
            if 0 <= self._playlist_index < len(self._playlist):
                current = self._playlist[self._playlist_index]
                if current.queue_entry_id and current.queue_entry_id not in self._playlist_finished:
                    self._playlist_finished.append(current.queue_entry_id)
            self._playlist_index += 1
            if self._playlist_index >= len(self._playlist):
                await self._end_playlist_after_skip()
                return
            await self._cancel_runner()
            await self.audio_out.stop()
            await self._all_off()
            self._paused = False
            self._running = True
            self._skip_requested = False
            self._stop.clear()
            next_item = self._playlist[self._playlist_index]
            print(
                f"Playlist skip: {next_item.show_id or 'unknown'}"
                + (
                    f" (queue {next_item.queue_entry_id})"
                    if next_item.queue_entry_id
                    else ""
                )
            )
            await self._start_item(next_item, 0.0)
            self._task = asyncio.create_task(self._run_playlist(), name="playlist-session")
            return

        if self._config and self._config.queue_entry_id:
            if self._config.queue_entry_id not in self._playlist_finished:
                self._playlist_finished.append(self._config.queue_entry_id)
        await self._cancel_runner()
        await self.audio_out.stop()
        self._running = False
        self._paused = False
        self._origin_perf = None
        self._position_ms = 0.0
        self._config = None
        self._cues = []
        self._playlist_active = False
        self._skip_requested = False
        await self._all_off()

    async def _end_playlist_after_skip(self):
        await self._cancel_runner()
        await self.audio_out.stop()
        self._running = False
        self._paused = False
        self._origin_perf = None
        self._position_ms = 0.0
        self._config = None
        self._cues = []
        self._playlist_active = False
        self._skip_requested = False
        # Keep finished ids so cloud sync can mark the last track done.
        await self._idle_lights()
        print("Playlist finished (skip)")
        await self._notify_cloud("playlist_finished")

    async def _notify_cloud(self, reason: str, *, wait: bool = False):
        if not self.cloud_notify:
            return
        try:
            if wait:
                await self.cloud_notify(self.status, reason)
                return
            task = asyncio.create_task(
                self.cloud_notify(self.status, reason),
                name=f"cloud-notify-{reason}",
            )
            self._notify_tasks.add(task)
            task.add_done_callback(self._notify_tasks.discard)
        except Exception as error:
            print(f"Cloud notify schedule failed: {error!r}")

    def _clear_playlist(self):
        self._playlist = []
        self._playlist_index = 0
        self._playlist_finished = []
        self._playlist_active = False
        self._skip_requested = False

    def _read_config(self, body: dict) -> SessionConfig:
        program = body.get("program")
        if not isinstance(program, dict):
            raise ValueError("program is required")
        play_audio = body.get("playAudio")
        if play_audio is None:
            play_audio = self.play_audio_default
        show_id = body.get("showId")
        queue_entry_id = body.get("queueEntryId")
        delay, lags = self._timing(body)
        return SessionConfig(
            program=program,
            requester=body.get("requester"),
            title=str(body.get("title") or ""),
            artist=str(body.get("artist") or ""),
            audio_delay_ms=delay,
            turn_on_lags_ms=lags,
            show_id=str(show_id) if show_id else None,
            play_audio=bool(play_audio),
            duration_ms=float(body.get("durationMs") or 0),
            queue_entry_id=str(queue_entry_id) if queue_entry_id else None,
        )

    def _read_playlist(self, playlist, body: dict) -> list[SessionConfig]:
        if not isinstance(playlist, list):
            raise ValueError("playlist must be an array")
        play_audio = body.get("playAudio")
        if play_audio is None:
            play_audio = self.play_audio_default
        items: list[SessionConfig] = []
        for entry in playlist:
            if not isinstance(entry, dict):
                raise ValueError("playlist items must be objects")
            program = entry.get("program")
            if not isinstance(program, dict):
                raise ValueError("each playlist item needs a program")
            show_id = entry.get("showId")
            queue_entry_id = entry.get("queueEntryId")
            delay, lags = self._timing({**body, **entry})
            items.append(
                SessionConfig(
                    program=program,
                    requester=entry.get("requester", body.get("requester")),
                    title=str(entry.get("title") or ""),
                    artist=str(entry.get("artist") or ""),
                    audio_delay_ms=delay,
                    turn_on_lags_ms=lags,
                    show_id=str(show_id) if show_id else None,
                    play_audio=bool(play_audio),
                    duration_ms=float(entry.get("durationMs") or 0),
                    queue_entry_id=str(queue_entry_id) if queue_entry_id else None,
                )
            )
        return items

    async def _cancel_runner(self):
        lease = self._manual_lease_task
        self._manual_lease_task = None
        if lease and not lease.done():
            lease.cancel()
            try:
                await lease
            except asyncio.CancelledError:
                pass
        self._stop.set()
        task = self._task
        self._task = None
        if task and not task.done():
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    async def _run_single(self):
        try:
            await self._run_cues()
            if self._stop.is_set():
                return
            await self._wait_track_end()
            if self._stop.is_set():
                return
            self._position_ms = self.current_position_ms()
            self._running = False
            self._paused = True
            self._origin_perf = None
            await self.audio_out.pause()
            if self._config.sync_test:
                await self._all_off()
            else:
                await self._idle_lights()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            print(f"Session aborted: {error!r}")
            await self.audio_out.stop()
            await self._all_off()
            self._running = False
            self._paused = False
            self._origin_perf = None
            raise

    async def _run_playlist(self):
        try:
            while self._playlist_active and self._playlist_index < len(self._playlist):
                await self._run_cues()
                if self._stop.is_set():
                    return
                await self._wait_track_end()
                if self._stop.is_set():
                    return

                current = self._playlist[self._playlist_index]
                if current.queue_entry_id:
                    self._playlist_finished.append(current.queue_entry_id)

                self._playlist_index += 1
                if self._playlist_index >= len(self._playlist):
                    break

                await self._notify_cloud("track_ended")
                await self.audio_out.stop()
                await self._all_off()
                next_item = self._playlist[self._playlist_index]
                print(
                    f"Playlist next: {next_item.show_id or 'unknown'}"
                    + (
                        f" (queue {next_item.queue_entry_id})"
                        if next_item.queue_entry_id
                        else ""
                    )
                )
                await self._arm_item(next_item, 0.0)

            self._position_ms = self.current_position_ms()
            self._running = False
            self._paused = True
            self._origin_perf = None
            self._playlist_active = False
            await self.audio_out.stop()
            await self._idle_lights()
            print("Playlist finished")
            await self._notify_cloud("playlist_finished", wait=True)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            print(f"Playlist aborted: {error!r}")
            await self.audio_out.stop()
            await self._all_off()
            self._running = False
            self._paused = False
            self._origin_perf = None
            self._playlist_active = False
            raise

    async def _run_cues(self):
        position = self._position_ms
        for cue in self._cues:
            if cue.time_ms < position - 1:
                continue
            origin = self.audio_out.audio_origin_perf() or self._origin_perf
            deadline = (origin or time.perf_counter()) + cue.time_ms / 1000
            delay = deadline - time.perf_counter()
            if delay > 0:
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=delay)
                    return
                except asyncio.TimeoutError:
                    pass
            if self._stop.is_set():
                return
            late = time.perf_counter() - deadline
            if late > 0.25:
                print(
                    f"Skipping late cue at {cue.time_ms / 1000:.2f}s "
                    f"({late:.2f}s late)"
                )
                continue
            await self._apply_states(cue.outlets, cue.time_ms)

    async def _wait_track_end(self):
        config = self._config
        if config and config.play_audio and config.show_id:
            item = self.library.get(config.show_id)
            if item is not None:
                finished = asyncio.create_task(self.audio_out.wait_until_finished())
                stopped = asyncio.create_task(self._stop.wait())
                try:
                    await asyncio.wait(
                        {finished, stopped},
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                finally:
                    for task in (finished, stopped):
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(finished, stopped, return_exceptions=True)
                return

        duration_ms = float(config.duration_ms) if config else 0.0
        remaining = max(0.0, duration_ms - self.current_position_ms()) / 1000
        if remaining <= 0:
            return
        try:
            await asyncio.wait_for(self._stop.wait(), timeout=remaining)
        except asyncio.TimeoutError:
            pass

    def _cues_for(self, config: SessionConfig) -> list[Cue]:
        return build_cues(
            config.program,
            channel_count=self.channel_count or 4,
            audio_delay_ms=config.audio_delay_ms,
            turn_on_lags_ms=config.turn_on_lags_ms,
        )

    def _timing(self, source: dict) -> tuple[float, list[float]]:
        """Prefer the physical calibration; fall back to the old sliders."""
        if "audioDelayMs" in source or "turnOnLagMs" in source:
            return float(source.get("audioDelayMs") or 0), normalize_offsets(source.get("turnOnLagMs"))
        if any(key in source for key in ("musicOffsetMs", "lightsOffsetMs", "channelOffsetsMs")):
            return timing_from_legacy(
                float(source.get("musicOffsetMs") or 0),
                float(source.get("lightsOffsetMs") or 0),
                source.get("channelOffsetsMs"),
            )
        return 0.0, [0.0] * 8

    async def _apply_at(self, position_ms: float):
        if not self._config:
            return
        channels = normalize_program(self._config.program)
        lags = self._config.turn_on_lags_ms
        delay = self._config.audio_delay_ms
        states = []
        for channel in range(self.channel_count or 4):
            pulses = power_pulses(channels[channel], lags[channel])
            states.append(channel_on(pulses, position_ms - delay))
        await self._apply_states(tuple(states), int(position_ms))

    async def _apply_states(self, states: tuple[bool, ...], time_ms: int):
        rendered = " ".join("ON " if value else "---" for value in states)
        print(f"{time_ms / 1000:7.2f}s  {rendered}")
        if self._config and self._config.sync_test:
            print(
                f"Sync test command: scheduledMs={time_ms} "
                f"audioPositionMs={self.current_position_ms():.0f} "
                f"states={rendered}",
                flush=True,
            )
        if self.preview or self.outlets is None:
            return
        try:
            await asyncio.wait_for(
                self.outlets.apply(states),
                timeout=self.command_timeout,
            )
        except asyncio.CancelledError:
            raise
        except Exception as error:
            # Rare missed ACK / deadline — keep the show going; assume it landed.
            self.outlets.assume(states)
            print(
                f"Cue command missed (continuing): position={time_ms / 1000:.3f}s "
                f"commandDeadline={self.command_timeout:.3f}s error={error!r}",
                flush=True,
            )

    async def _all_off(self):
        if self.preview or self.outlets is None:
            print("All outlets off (preview)")
            return
        count = self.outlets.channel_count
        try:
            await asyncio.wait_for(
                self.outlets.apply((False,) * count, force=True),
                timeout=self.command_timeout,
            )
        except Exception as error:
            print(
                f"Failed to turn outlets off: commandDeadline={self.command_timeout:.3f}s "
                f"error={error!r}",
                flush=True,
            )

    async def shutdown(self):
        await self._stop_session()
        if self._notify_tasks:
            await asyncio.gather(*self._notify_tasks, return_exceptions=True)
            self._notify_tasks.clear()
        if self.outlets is not None and self.outlets.devices:
            try:
                await self.outlets.close()
            except Exception as error:
                print(f"Outlet cleanup: {error}")

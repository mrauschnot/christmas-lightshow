"""Playback lifecycle regressions without audio hardware or LAN outlets."""

import asyncio
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock

from audio import AudioLibrary
from player import LightPlayer, SessionConfig


class FakeAudio:
    def __init__(self):
        self.played = []
        self.finished = asyncio.Event()
        self.waiting = asyncio.Queue()
        self.origin = None
        self.failure = None
        self.pauses = 0

    @property
    def status(self):
        return {"audioPlaying": self.origin is not None}

    def audio_origin_perf(self):
        return self.origin

    async def play(self, item, position_ms):
        if self.failure:
            raise self.failure
        self.played.append(item.show_id)
        self.finished = asyncio.Event()
        self.origin = time.perf_counter() - position_ms / 1000

    async def stop(self):
        self.origin = None
        self.finished.set()

    async def pause(self):
        self.pauses += 1
        await self.stop()

    async def wait_until_finished(self):
        self.waiting.put_nowait(self.played[-1])
        await self.finished.wait()


class PlayerTests(unittest.IsolatedAsyncioTestCase):
    async def test_sync_test_uses_audio_clock_and_saved_channel_timing(self):
        result = await self.player.handle({
            "action": "sync_test", "channels": [False, True] + [False] * 6,
            "audioDelayMs": 700, "turnOnLagMs": [0, 400] + [0] * 6,
        })
        config = self.player._config
        tone = self.player.library.get(config.show_id)
        self.assertTrue(config.sync_test)
        self.assertEqual(config.audio_delay_ms, 700)
        self.assertEqual(self.audio.played, [tone.show_id])
        pulse = config.program["channels"][1][0]
        self.assertEqual(pulse["durationMs"], 1000)
        self.assertEqual(result["syncTestDurationMs"], tone.duration_ms)
        self.assertTrue(all(not pulses for i, pulses in enumerate(config.program["channels"]) if i != 1))
        on = next(cue for cue in self.player._cues if cue.outlets[1])
        off = next(cue for cue in self.player._cues
                   if cue.time_ms > on.time_ms and not cue.outlets[1])
        # Power leads the beep by the turn-on lag and ends with it, both shifted by the audio delay.
        self.assertEqual(on.time_ms, pulse["startMs"] - 400 + 700)
        self.assertEqual(off.time_ms, pulse["startMs"] + 1000 + 700)
        samples = tone.samples[:, 0]
        start = pulse["startMs"] * tone.rate // 1000
        self.assertTrue((samples[:start] == 0).all())
        self.assertGreater(abs(samples[start:start + tone.rate]).max(), 0.1)
        self.assertTrue((samples[start + tone.rate:] == 0).all())

    async def test_sync_test_window_follows_audio_delay_and_turn_on_lag(self):
        for delay, lag in ((0, 0), (700, 400), (-200, 0), (0, 500), (200, 900)):
            with self.subTest(delay=delay, lag=lag):
                await self.player.handle({
                    "action": "sync_test", "channels": [True] + [False] * 7,
                    "audioDelayMs": delay, "turnOnLagMs": [lag] + [0] * 7,
                })
                config = self.player._config
                start = config.program["channels"][0][0]["startMs"]
                on = next(cue for cue in self.player._cues if cue.outlets[0])
                off = next(cue for cue in self.player._cues
                           if cue.time_ms > on.time_ms and not cue.outlets[0])
                self.assertGreaterEqual(on.time_ms, 500)
                self.assertEqual(on.time_ms, start - lag + delay)
                self.assertEqual(off.time_ms, start + 1000 + delay)
                self.assertTrue(all(not any(cue.outlets[1:]) for cue in self.player._cues))

    async def test_sync_test_accepts_legacy_offset_fields(self):
        await self.player.handle({
            "action": "sync_test", "channels": [True] + [False] * 7,
            "musicOffsetMs": 100, "lightsOffsetMs": -50,
            "channelOffsetsMs": [-200] + [0] * 7,
        })
        config = self.player._config
        self.assertEqual(config.audio_delay_ms, -100)
        self.assertEqual(config.turn_on_lags_ms[0], 250)
        start = config.program["channels"][0][0]["startMs"]
        on = next(cue for cue in self.player._cues if cue.outlets[0])
        off = next(cue for cue in self.player._cues
                   if cue.time_ms > on.time_ms and not cue.outlets[0])
        self.assertEqual(on.time_ms, start - 250 - 100)
        self.assertEqual(off.time_ms, start + 1000 - 100)

    async def test_sync_test_finishes_with_lights_off_even_without_shuffle(self):
        await self.player.handle({"action": "sync_test", "channels": [True] + [False] * 7})
        await self.player._cancel_runner()
        self.player._stop.clear()
        self.player._auto_shuffle_enabled = False
        self.player._run_cues = AsyncMock()
        self.player._wait_track_end = AsyncMock()
        self.player._all_off = AsyncMock()
        await self.player._run_single()
        self.player._all_off.assert_awaited_once()
        self.assertFalse(self.player.status["running"])
        self.assertFalse(self.audio.status["audioPlaying"])

    async def test_sync_test_audio_failure_cleans_up_the_session(self):
        self.audio.failure = RuntimeError("Audio device unavailable")
        with self.assertRaisesRegex(RuntimeError, "Audio device unavailable"):
            await self.player.handle({"action": "sync_test", "channels": [True] + [False] * 7})
        self.assertFalse(self.player.status["running"])
        self.assertFalse(self.audio.status["audioPlaying"])
        self.assertIsNone(self.player._task)

    async def test_sync_test_rejects_invalid_or_disconnected_channel(self):
        for channels in ([False] * 8, [True] * 8, [True], [0, True] + [False] * 6, [False] * 7 + [True]):
            with self.assertRaises(ValueError):
                await self.player.handle({"action": "sync_test", "channels": channels})
        self.assertEqual(self.audio.played, [])

    async def test_seek_keeps_power_through_the_visible_pulse(self):
        self.player._config = SessionConfig(
            program={"channels": [[{"startMs": 1000, "durationMs": 1000}]]},
            turn_on_lags_ms=[500] + [0] * 7,
        )
        self.player._apply_states = AsyncMock()
        # Power at 500ms lets a 500ms-startup light illuminate at 1000ms.
        # Seeking must keep it powered throughout the full 1000..2000ms pulse.
        for position, expected in ((499, False), (500, True), (1000, True),
                                   (1500, True), (1999, True), (2000, False)):
            await self.player._apply_at(position)
            self.player._apply_states.assert_awaited_with(
                (expected, False, False, False), position,
            )

    async def test_seek_initial_state_uses_turn_on_lag(self):
        self.player._config = SessionConfig(
            program={"channels": [[], [{"startMs": 1000, "durationMs": 300}]]},
            audio_delay_ms=100,
            turn_on_lags_ms=[0, 250] + [0] * 6,
        )
        self.player._apply_states = AsyncMock()
        for position, expected in ((849, False), (850, True), (1200, True),
                                   (1399, True), (1400, False)):
            await self.player._apply_at(position)
            self.player._apply_states.assert_awaited_with(
                (False, expected, False, False), position,
            )

    async def test_seek_rebuilds_cues_with_the_same_schedule(self):
        await self.player.handle({
            "action": "play", "program": {"channels": [[{"startMs": 1000, "durationMs": 300}]]},
            "playAudio": False, "audioDelayMs": 100, "turnOnLagMs": [250] + [0] * 7,
            "durationMs": 5000,
        })
        await self.player.handle({"action": "seek", "positionMs": 0})
        on = next(cue for cue in self.player._cues if cue.outlets[0])
        off = next(cue for cue in self.player._cues if cue.time_ms > on.time_ms)
        self.assertEqual((on.time_ms, off.time_ms), (850, 1400))

    async def test_performance_lease_releases_keys_without_heartbeat(self):
        self.player._apply_states = AsyncMock()
        self.player._all_off = AsyncMock()
        await self.player.handle({"action": "manual", "channels": [True] * 4, "leaseMs": 200})
        task = self.player._manual_lease_task
        await task
        self.player._all_off.assert_awaited_once()
        self.assertEqual(self.player.status["manualChannels"], [False] * 4)

    async def test_performance_heartbeat_renews_lease_and_stop_cancels_it(self):
        self.player._apply_states = AsyncMock()
        self.player._all_off = AsyncMock()
        await self.player.handle({"action": "manual", "channels": [True] * 4, "leaseMs": 200})
        first = self.player._manual_lease_task
        await self.player.handle({"action": "manual", "channels": [True] * 4, "leaseMs": 1500})
        self.assertTrue(first.cancelled())
        current = self.player._manual_lease_task
        self.player._all_off.assert_not_awaited()
        await self.player.handle({"action": "stop"})
        self.assertTrue(current.cancelled())
        self.player._all_off.assert_awaited_once()

    async def test_performance_lease_rejects_invalid_values(self):
        for lease in (0, -100, 10000, "forever"):
            with self.subTest(lease=lease):
                with self.assertRaisesRegex(ValueError, "leaseMs"):
                    await self.player.handle({"action": "manual", "channels": [True] * 4, "leaseMs": lease})

    async def asyncSetUp(self):
        self.audio = FakeAudio()
        library = AudioLibrary()
        for show_id in ("first", "second", "third", "request"):
            library._items[show_id] = SimpleNamespace(show_id=show_id, duration_ms=10_000)
        self.player = LightPlayer(preview=True, library=library, audio_out=self.audio)
        self.program = {"channels": [[], [], [], []]}

    async def asyncTearDown(self):
        await self.player.shutdown()

    def track(self, show_id="first", **extra):
        return {"showId": show_id, "program": self.program, "playAudio": True, **extra}

    async def waiting_for(self, show_id):
        self.assertEqual(await asyncio.wait_for(self.audio.waiting.get(), 1), show_id)

    async def test_single_waits_for_mp3_after_last_light_cue(self):
        await self.player.handle({"action": "play", **self.track()})
        await self.waiting_for("first")
        self.assertTrue(self.player.status["running"])
        self.assertEqual(self.audio.pauses, 0)
        self.assertFalse(self.player._task.done())
        self.audio.finished.set()
        await asyncio.wait_for(self.player._task, 1)
        self.assertFalse(self.player.status["running"])
        self.assertEqual(self.audio.pauses, 1)

    async def test_playlist_advances_only_when_audio_finishes(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track(queueEntryId="q1"), self.track("second", queueEntryId="q2"),
        ]})
        await self.waiting_for("first")
        self.assertEqual(self.audio.played, ["first"])
        self.audio.finished.set()
        await self.waiting_for("second")
        self.assertEqual(self.player.status["playlistFinishedIds"], ["q1"])
        self.assertEqual(self.player.status["playlistQueueEntryId"], "q2")
        self.audio.finished.set()
        await asyncio.wait_for(self.player._task, 1)
        self.assertEqual(self.player.status["playlistFinishedIds"], ["q1", "q2"])
        self.assertFalse(self.player.status["playlistActive"])

    async def test_skip_advances_playlist_to_next_track(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track(queueEntryId="q1"), self.track("second", queueEntryId="q2"),
        ]})
        await self.waiting_for("first")
        result = await self.player.handle({"action": "skip"})
        self.assertTrue(result["ok"])
        await self.waiting_for("second")
        self.assertEqual(self.audio.played, ["first", "second"])
        self.assertEqual(self.player.status["playlistFinishedIds"], ["q1"])
        self.assertEqual(self.player.status["playlistQueueEntryId"], "q2")
        self.assertTrue(self.player.status["playlistActive"])
        self.audio.finished.set()
        await asyncio.wait_for(self.player._task, 1)
        self.assertEqual(self.player.status["playlistFinishedIds"], ["q1", "q2"])
        self.assertFalse(self.player.status["playlistActive"])

    async def test_skip_last_track_ends_playlist(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track(queueEntryId="q1"),
        ]})
        await self.waiting_for("first")
        result = await self.player.handle({"action": "skip"})
        self.assertTrue(result["ok"])
        self.assertEqual(self.player.status["playlistFinishedIds"], ["q1"])
        self.assertFalse(self.player.status["playlistActive"])
        self.assertFalse(self.player.status["running"])
        self.assertIsNone(self.player.status["playlistQueueEntryId"])

    async def test_missing_playlist_audio_rejected_before_first_track(self):
        with self.assertRaisesRegex(ValueError, "not cached"):
            await self.player.handle({"action": "play", "playlist": [
                self.track(), self.track("missing"),
            ]})
        self.assertFalse(self.player.status["running"])
        self.assertFalse(self.player.status["playlistActive"])
        self.assertEqual(self.audio.played, [])

    async def test_missing_single_audio_rejected(self):
        with self.assertRaisesRegex(ValueError, "not cached"):
            await self.player.handle({"action": "play", **self.track("missing")})
        self.assertFalse(self.player.status["running"])

    async def test_audio_start_failure_resets_playlist_state(self):
        self.audio.failure = RuntimeError("No output device")
        with self.assertRaisesRegex(RuntimeError, "No output device"):
            await self.player.handle({"action": "play", "playlist": [self.track()]})
        self.assertFalse(self.player.status["running"])
        self.assertFalse(self.player.status["playlistActive"])
        self.assertIsNone(self.player._task)

    async def test_seek_audio_failure_resets_running_state(self):
        await self.player.handle({"action": "play", **self.track()})
        await self.waiting_for("first")
        self.audio.failure = RuntimeError("Output disconnected")
        with self.assertRaisesRegex(RuntimeError, "Output disconnected"):
            await self.player.handle({"action": "seek", "positionMs": 10})
        self.assertFalse(self.player.status["running"])
        self.assertIsNone(self.player._task)

    async def test_stop_cancels_audio_wait_without_leaking_waiter(self):
        await self.player.handle({"action": "play", **self.track()})
        await self.waiting_for("first")
        await self.player.handle({"action": "stop"})
        self.assertFalse(self.player.status["running"])
        remaining = [task for task in asyncio.all_tasks()
                     if task is not asyncio.current_task() and not task.done()]
        self.assertEqual(remaining, [])

    async def test_explicit_lights_only_still_supported(self):
        await self.player.handle({"action": "play", "program": self.program,
                                  "playAudio": False})
        await asyncio.wait_for(self.player._task, 1)
        self.assertEqual(self.audio.played, [])

    async def test_manual_sets_channels_and_stops_playback(self):
        await self.player.handle({"action": "play", **self.track()})
        await self.waiting_for("first")
        result = await self.player.handle({
            "action": "manual",
            "channels": [True, False, True, False],
        })
        self.assertFalse(self.player.status["running"])
        self.assertIsNone(self.player._task)
        self.assertEqual(self.audio.played, ["first"])
        self.assertIsNone(self.audio.origin)
        self.assertEqual(result["manualChannels"], [True, False, True, False])
        await self.player.handle({"action": "stop"})
        self.assertIsNone(self.player.status["manualChannels"])

    async def test_status_reports_ends_at_from_remaining_duration(self):
        await self.player.handle({
            "action": "play",
            **self.track(),
            "positionMs": 2500,
            "durationMs": 10_000,
        })
        await self.waiting_for("first")
        status = self.player.status
        self.assertTrue(status["running"])
        self.assertEqual(status["trackDurationMs"], 10_000)
        remaining = status["trackDurationMs"] - status["positionMs"]
        expected = time.time() * 1000 + remaining
        self.assertIsNotNone(status["endsAtMs"])
        self.assertAlmostEqual(status["endsAtMs"], expected, delta=50)
        await self.player.handle({"action": "stop"})
        self.assertIsNone(self.player.status["endsAtMs"])
        self.assertIsNone(self.player.status["trackDurationMs"])

    async def test_disable_shuffle_stops_library_and_lights_stay_on(self):
        self.assertTrue(self.player.status["autoShuffleEnabled"])
        await self.player.handle({"action": "play", "playlist": [
            self.track("first"), self.track("second"),
        ]})
        await self.waiting_for("first")
        result = await self.player.handle({"action": "playback_mode", "autoShuffleEnabled": False})
        self.assertFalse(result["playlistActive"])
        self.assertEqual(result["manualChannels"], [True] * 4)
        self.assertEqual(self.audio.played, ["first"])
        # An explicit stop still takes precedence over the idle light setting.
        await self.player.handle({"action": "stop"})
        self.assertIsNone(self.player.status["manualChannels"])

    async def test_disable_shuffle_preserves_all_requests_and_returns_to_lights_on(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track("first"), self.track("request", queueEntryId="q1"),
            self.track("second", queueEntryId="q2"), self.track("third"),
        ]})
        await self.waiting_for("first")
        await self.player.handle({"action": "playback_mode", "autoShuffleEnabled": False})
        await self.waiting_for("request")
        self.assertEqual(self.player.status["playlistQueueEntryId"], "q1")
        self.audio.finished.set()
        await self.waiting_for("second")
        self.audio.finished.set()
        await asyncio.wait_for(self.player._task, 1)
        self.assertEqual(self.audio.played, ["first", "request", "second"])
        self.assertEqual(self.player.status["playlistFinishedIds"], ["q1", "q2"])
        self.assertEqual(self.player.status["manualChannels"], [True] * 4)

    async def test_disabling_during_request_does_not_interrupt_and_new_requests_play(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track("first", queueEntryId="q1"), self.track("third"),
        ]})
        await self.waiting_for("first")
        await self.player.handle({"action": "playback_mode", "autoShuffleEnabled": False})
        self.assertEqual(self.audio.played, ["first"])
        await self.player.handle({"action": "insert_requests", "playlist": [
            self.track("second", queueEntryId="q2"), self.track("request", queueEntryId="q3"),
        ]})
        self.audio.finished.set()
        await self.waiting_for("second")
        self.audio.finished.set()
        await self.waiting_for("request")
        await self.player.handle({"action": "skip"})
        self.assertEqual(self.audio.played, ["first", "second", "request"])
        self.assertEqual(self.player.status["manualChannels"], [True] * 4)
        await self.player.handle({"action": "playback_mode", "autoShuffleEnabled": True})
        self.assertTrue(self.player.status["autoShuffleEnabled"])

    async def test_insert_requests_splices_after_current_keeps_shuffle_tail(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track("first"),
            self.track("second"),
            self.track("third"),
        ]})
        await self.waiting_for("first")
        result = await self.player.handle({
            "action": "insert_requests",
            "playlist": [self.track("request", queueEntryId="q1")],
        })
        self.assertTrue(result["ok"])
        self.assertEqual(
            [item.show_id for item in self.player._playlist],
            ["first", "request", "second", "third"],
        )
        self.assertEqual(
            [item.queue_entry_id for item in self.player._playlist],
            [None, "q1", None, None],
        )
        self.audio.finished.set()
        await self.waiting_for("request")
        self.assertEqual(self.player.status["playlistQueueEntryId"], "q1")
        self.audio.finished.set()
        await self.waiting_for("second")
        self.assertIsNone(self.player.status["playlistQueueEntryId"])
        await self.player.handle({"action": "stop"})

    async def test_insert_requests_replaces_previous_request_block(self):
        await self.player.handle({"action": "play", "playlist": [
            self.track("first"),
            self.track("second"),
        ]})
        await self.waiting_for("first")
        await self.player.handle({
            "action": "insert_requests",
            "playlist": [self.track("request", queueEntryId="q1")],
        })
        await self.player.handle({
            "action": "insert_requests",
            "playlist": [
                self.track("request", queueEntryId="q1"),
                self.track("third", queueEntryId="q2"),
            ],
        })
        self.assertEqual(
            [item.show_id for item in self.player._playlist],
            ["first", "request", "third", "second"],
        )
        self.assertEqual(
            [item.queue_entry_id for item in self.player._playlist],
            [None, "q1", "q2", None],
        )
        await self.player.handle({"action": "stop"})

    async def test_insert_requests_requires_active_playlist(self):
        with self.assertRaisesRegex(ValueError, "no active playlist"):
            await self.player.handle({
                "action": "insert_requests",
                "playlist": [self.track("request", queueEntryId="q1")],
            })

    async def test_concurrent_starts_for_one_queue_request_only_play_once(self):
        body = {"action": "play", "playlist": [self.track(queueEntryId="q1"), self.track("second", queueEntryId="q2")]}
        results = await asyncio.gather(*(self.player.handle(body) for _ in range(3)))
        self.assertEqual(self.audio.played, ["first"])
        self.assertEqual(len({r["playEvent"]["id"] for r in results}), 1)
        await self.player.handle({"action": "skip"})
        late = await self.player.handle(body)
        self.assertEqual(self.audio.played, ["first", "second"])
        self.assertEqual(late["playlistQueueEntryId"], "q2")

    async def test_late_queue_splice_does_not_reinsert_current_song(self):
        await self.player.handle({"action": "play", "playlist": [self.track(queueEntryId="q1")]})
        first = self.player.status["playEvent"]["id"]
        await self.player.handle({"action": "insert_requests", "playlist": [self.track(queueEntryId="q1"), self.track("second", queueEntryId="q2")]})
        self.assertEqual([item.queue_entry_id for item in self.player._playlist], ["q1", "q2"])
        self.assertEqual(self.player.status["playEvent"]["id"], first)
        await self.player.handle({"action": "stop"})
        await self.player.handle({"action": "play", "playlist": [self.track(queueEntryId="q1")]})
        self.assertEqual(self.audio.played, ["first"])
        self.assertFalse(self.player.status["running"])

    async def test_same_song_in_different_queue_requests_counts_separately(self):
        await self.player.handle({"action": "play", "playlist": [self.track(queueEntryId="q1"), self.track(queueEntryId="q2")]})
        first = self.player.status["playEvent"]["id"]
        await self.player.handle({"action": "skip"})
        self.assertEqual(self.audio.played, ["first", "first"])
        self.assertNotEqual(self.player.status["playEvent"]["id"], first)

    async def test_history_start_ids_survive_seek_and_change_on_replay(self):
        notified = []
        async def notify(status, reason=""):
            if reason == "track_started":
                notified.append(status["playEvent"])
        self.player.cloud_notify = notify
        await self.player.handle({"action": "play", **self.track(), "requester": {"id": "usr_admin"}})
        await self.waiting_for("first")
        first = self.player.status["playEvent"]
        self.assertEqual(first["requester"], {"id": "usr_admin"})
        await self.player.handle({"action": "seek", "positionMs": 2000})
        self.assertEqual(self.player.status["playEvent"]["id"], first["id"])
        await self.player.handle({"action": "stop"})
        await self.player.handle({"action": "play", **self.track()})
        await self.waiting_for("first")
        self.assertNotEqual(self.player.status["playEvent"]["id"], first["id"])
        await asyncio.sleep(0)
        self.assertEqual(len(notified), 2)

    async def test_history_records_each_playlist_start_including_shuffle(self):
        events = []
        async def notify(status, reason=""):
            if reason == "track_started":
                events.append(status["playEvent"])
        self.player.cloud_notify = notify
        await self.player.handle({"action": "play", "playlist": [self.track(queueEntryId="q1"), self.track("second")]})
        await self.waiting_for("first")
        self.audio.finished.set()
        await self.waiting_for("second")
        await asyncio.sleep(0)
        self.assertEqual([e["showId"] for e in events], ["first", "second"])
        self.assertEqual([e["automatic"] for e in events], [False, True])
        self.assertNotEqual(events[0]["id"], events[1]["id"])

    async def test_playlist_finished_notifies_cloud(self):
        notified = []

        async def cloud_notify(status, reason=""):
            notified.append((reason, status["playlistActive"], list(status["playlistFinishedIds"])))

        self.player.cloud_notify = cloud_notify
        await self.player.handle({"action": "play", "playlist": [
            self.track(queueEntryId="q1"),
        ]})
        await self.waiting_for("first")
        self.audio.finished.set()
        await asyncio.wait_for(self.player._task, 1)
        self.assertEqual(notified, [("track_started", True, []), ("playlist_finished", False, ["q1"])])


if __name__ == "__main__":
    unittest.main()

"""Offline checks for designer program → cue conversion."""

from __future__ import annotations

import unittest

from program import Cue, MIN_OFF_MS, build_cues, channel_on, power_pulses, timing_from_legacy


class ProgramTests(unittest.TestCase):
    def test_turn_on_lag_moves_only_on(self):
        cues = build_cues(
            {"channels": [[{"startMs": 1000, "durationMs": 300}]]},
            channel_count=1, turn_on_lags_ms=[250],
        )
        self.assertEqual(cues, [Cue(0, (False,)), Cue(750, (True,)), Cue(1300, (False,))])

    def test_audio_delay_shifts_both_edges(self):
        cues = build_cues(
            {"channels": [[{"startMs": 1000, "durationMs": 300}]]},
            channel_count=1, turn_on_lags_ms=[250], audio_delay_ms=100,
        )
        self.assertEqual(cues, [Cue(0, (False,)), Cue(850, (True,)), Cue(1400, (False,))])

    def test_negative_audio_delay_can_start_before_zero(self):
        cues = build_cues(
            {"channels": [[{"startMs": 1000, "durationMs": 300}]]},
            channel_count=1, audio_delay_ms=-200,
        )
        self.assertEqual(cues, [Cue(0, (False,)), Cue(800, (True,)), Cue(1100, (False,))])

    def test_overlapping_and_touching_power_stays_on(self):
        for second_start in (1400, 1550):
            with self.subTest(second_start=second_start):
                cues = build_cues({"channels": [[
                    {"startMs": 1000, "durationMs": 300},
                    {"startMs": second_start, "durationMs": 300},
                ]]}, channel_count=1, turn_on_lags_ms=[250])
                self.assertEqual(cues, [Cue(0, (False,)), Cue(750, (True,)),
                                        Cue(second_start + 300, (False,))])

    def test_short_gap_is_bridged_without_delaying_the_next_on(self):
        # 200ms of darkness is under the bridge; the second ON stays at 1500.
        pulses = [
            {"startMs": 1000, "durationMs": 300},
            {"startMs": 1500, "durationMs": 300},
        ]
        powered = power_pulses(pulses, 0)
        self.assertEqual(powered, [{"startMs": 1000, "durationMs": 800}])
        cues = build_cues({"channels": [pulses]}, channel_count=1)
        self.assertEqual(cues, [Cue(0, (False,)), Cue(1000, (True,)), Cue(1800, (False,))])

    def test_gap_at_the_bridge_limit_still_turns_off(self):
        pulses = [
            {"startMs": 1000, "durationMs": 300},
            {"startMs": 1300 + MIN_OFF_MS, "durationMs": 300},
        ]
        cues = build_cues({"channels": [pulses]}, channel_count=1)
        self.assertEqual(cues, [
            Cue(0, (False,)), Cue(1000, (True,)), Cue(1300, (False,)),
            Cue(1300 + MIN_OFF_MS, (True,)), Cue(1600 + MIN_OFF_MS, (False,)),
        ])

    def test_lag_before_track_start_applies_at_zero(self):
        cues = build_cues({"channels": [[{"startMs": 100, "durationMs": 300}]]},
                          channel_count=1, turn_on_lags_ms=[250])
        self.assertEqual(cues, [Cue(0, (True,)), Cue(400, (False,))])

    def test_compensation_does_not_modify_saved_program(self):
        pulses = [{"startMs": 1000, "durationMs": 300}]
        self.assertEqual(power_pulses(pulses, 250), [{"startMs": 750, "durationMs": 550}])
        self.assertEqual(pulses, [{"startMs": 1000, "durationMs": 300}])

    def test_legacy_sliders_keep_the_old_on_edge(self):
        delay, lags = timing_from_legacy(50, -100, [-250] + [0] * 7)
        self.assertEqual(delay, -50)
        self.assertEqual(lags[0], 350)
        cues = build_cues(
            {"channels": [[{"startMs": 1000, "durationMs": 300}]]},
            channel_count=1, audio_delay_ms=delay, turn_on_lags_ms=lags,
        )
        # Old ON was start + channel_offset + lights - music = 1000 - 250 - 100 - 50.
        self.assertEqual(cues[1], Cue(600, (True,)))
        # Old OFF ignored the negative lights offset: 1300 + max(0, lights) - music.
        self.assertEqual(cues[2], Cue(1250, (False,)))

    def test_positive_channel_offset_has_no_lag(self):
        delay, lags = timing_from_legacy(0, 0, [250] + [0] * 7)
        self.assertEqual((delay, lags[0]), (0, 0))

    def test_channel_on_binary_search(self):
        pulses = [{"startMs": 100, "durationMs": 50}, {"startMs": 200, "durationMs": 40}]
        self.assertFalse(channel_on(pulses, 99))
        self.assertTrue(channel_on(pulses, 100))
        self.assertTrue(channel_on(pulses, 149))
        self.assertFalse(channel_on(pulses, 150))
        self.assertTrue(channel_on(pulses, 200))

    def test_build_cues_from_pulses(self):
        program = {
            "version": 1,
            "channels": [
                [{"startMs": 1000, "durationMs": 200}],
                [],
                [],
                [],
            ],
        }
        cues = build_cues(program, channel_count=4)
        self.assertEqual(cues[0].time_ms, 0)
        self.assertEqual(cues[0].outlets, (False, False, False, False))
        on = next(cue for cue in cues if cue.outlets[0])
        self.assertEqual(on.time_ms, 1000)
        self.assertEqual(on.outlets, (True, False, False, False))
        off = next(cue for cue in cues if cue.time_ms > on.time_ms)
        self.assertEqual(off.time_ms, 1200)
        self.assertEqual(off.outlets, (False, False, False, False))

    def test_long_held_state_survives_conversion(self):
        cues = build_cues({"channels": [[{"startMs": 0, "durationMs": 8000}]]}, channel_count=1)
        self.assertEqual(cues, [Cue(0, (True,)), Cue(8000, (False,))])


if __name__ == "__main__":
    unittest.main()

"""Convert a lightshow-design-ux program into timed outlet states."""

from __future__ import annotations

from dataclasses import dataclass


# Turn-on lag moves ON earlier and can shrink a gap the design left alone.
# Bridge those gaps so a relay never chatters. This never delays an ON.
MIN_OFF_MS = 250


@dataclass(frozen=True)
class Cue:
    """Outlet states at a time in milliseconds from the audio start."""

    time_ms: int
    outlets: tuple[bool, ...]


def channel_on(pulses: list[dict], time_ms: float) -> bool:
    """Binary search whether a channel is on at cue time (same as public/app.js)."""
    low = 0
    high = len(pulses) - 1
    while low <= high:
        mid = (low + high) // 2
        pulse = pulses[mid]
        start = pulse["startMs"]
        end = start + pulse["durationMs"]
        if time_ms < start:
            high = mid - 1
        elif time_ms >= end:
            low = mid + 1
        else:
            return True
    return False


def power_pulses(pulses: list[dict], turn_on_lag_ms: float, min_off_ms: int = MIN_OFF_MS) -> list[dict]:
    """Send power early by the turn-on lag, then merge overlaps and short gaps.

    OFF stays at the designed end. A gap shorter than ``min_off_ms`` is bridged
    so the light stays on; the following ON is never pushed later. Negative
    starts are retained so a pulse already active at playback zero (or at a
    seek position) is applied immediately.
    """
    lag = max(0.0, float(turn_on_lag_ms))
    merged = []
    for pulse in sorted(pulses, key=lambda item: item["startMs"]):
        start = pulse["startMs"] - lag
        end = pulse["startMs"] + pulse["durationMs"]
        if end <= start:
            continue
        if merged and start < merged[-1]["startMs"] + merged[-1]["durationMs"] + min_off_ms:
            previous = merged[-1]
            previous["durationMs"] = max(previous["durationMs"], end - previous["startMs"])
        else:
            merged.append({"startMs": start, "durationMs": end - start})
    return merged


def normalize_program(program: dict | None) -> list[list[dict]]:
    """Return eight channels of {startMs, durationMs} pulses."""
    channels = (program or {}).get("channels") if isinstance(program, dict) else None
    if not isinstance(channels, list):
        channels = []
    out = []
    for index in range(8):
        raw = channels[index] if index < len(channels) else []
        pulses = []
        if isinstance(raw, list):
            for pulse in raw:
                if not isinstance(pulse, dict):
                    continue
                try:
                    start = int(pulse["startMs"])
                    duration = int(pulse["durationMs"])
                except (KeyError, TypeError, ValueError):
                    continue
                if duration < 1 or start < 0:
                    continue
                pulses.append({"startMs": start, "durationMs": duration})
            pulses.sort(key=lambda item: item["startMs"])
        out.append(pulses)
    return out


def normalize_offsets(value, length=8) -> list[float]:
    if not isinstance(value, list):
        return [0.0] * length
    offsets = []
    for index in range(length):
        try:
            offsets.append(float(value[index]) if index < len(value) else 0.0)
        except (TypeError, ValueError):
            offsets.append(0.0)
    return offsets


def timing_from_legacy(music_offset_ms: float, lights_offset_ms: float, channel_offsets_ms) -> tuple[float, list[float]]:
    """Map the old sliders onto audio delay and per-light turn-on lag.

    Keeps the previous ON edges. A positive per-light offset has no equivalent
    and becomes a lag of 0.
    """
    offsets = normalize_offsets(channel_offsets_ms)
    audio_delay = max(0.0, lights_offset_ms) - music_offset_ms
    lags = [max(0.0, -min(0.0, lights_offset_ms) - offset) for offset in offsets]
    return audio_delay, lags


def build_cues(
    program: dict | None,
    *,
    channel_count: int,
    audio_delay_ms: float = 0,
    turn_on_lags_ms: list[float] | None = None,
) -> list[Cue]:
    """Emit outlet state changes for the wired channels (designer channels 1..N)."""
    channels = normalize_program(program)
    lags = normalize_offsets(turn_on_lags_ms)
    channels = [power_pulses(pulses, lags[index]) for index, pulses in enumerate(channels)]
    channel_count = max(0, min(channel_count, 8))
    edges: set[int] = {0}
    for channel in range(channel_count):
        for pulse in channels[channel]:
            start = pulse["startMs"]
            end = start + pulse["durationMs"]
            edges.add(int(round(start + audio_delay_ms)))
            edges.add(int(round(end + audio_delay_ms)))

    times = sorted(t for t in edges if t >= 0)
    cues: list[Cue] = []
    for time_ms in times:
        states = []
        for channel in range(channel_count):
            states.append(channel_on(channels[channel], time_ms - audio_delay_ms))
        outlet_states = tuple(states)
        if not cues or cues[-1].outlets != outlet_states:
            cues.append(Cue(time_ms=time_ms, outlets=outlet_states))
    return cues

"""Cache show MP3s and play them on the local audio device."""

from __future__ import annotations

import asyncio
import io
import re
import time
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

import numpy as np

SHOW_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
MAX_AUDIO_BYTES = 32 * 1024 * 1024


@dataclass
class CachedAudio:
    show_id: str
    raw: bytes
    samples: np.ndarray
    rate: int

    @property
    def bytes(self) -> int:
        return len(self.raw)

    @property
    def duration_ms(self) -> float:
        return (len(self.samples) / self.rate) * 1000 if self.rate else 0


class AudioLibrary:
    """Keep decoded show audio in memory (and optionally on disk)."""

    def __init__(self, cache_dir: Path | None = None):
        self.cache_dir = cache_dir
        if cache_dir:
            cache_dir.mkdir(parents=True, exist_ok=True)
        self._items: dict[str, CachedAudio] = {}

    def get(self, show_id: str) -> CachedAudio | None:
        return self._items.get(show_id)

    def info(self, show_id: str) -> dict | None:
        item = self._items.get(show_id)
        if not item:
            return None
        return {
            "showId": item.show_id,
            "bytes": item.bytes,
            "sampleRate": item.rate,
            "durationMs": round(item.duration_ms),
            "ready": True,
        }

    def sync_tone(self, start_ms: int, duration_ms: int) -> CachedAudio:
        """A quiet 880 Hz beep, played through the normal device clock."""
        rate = 48000
        samples = np.zeros((round(duration_ms * rate / 1000), 1), dtype=np.float32)
        count = rate  # one second
        tone = 0.15 * np.sin(2 * np.pi * 880 * np.arange(count) / rate)
        ramp = np.linspace(0, 1, 240)
        tone[:240] *= ramp
        tone[-240:] *= ramp[::-1]
        start = round(start_ms * rate / 1000)
        samples[start:start + count, 0] = tone
        item = CachedAudio("lightshow-sync-test", b"", samples, rate)
        self._items[item.show_id] = item
        return item

    def put(self, show_id: str, raw: bytes) -> CachedAudio:
        show_id = assert_show_id(show_id)
        if not raw:
            raise ValueError("Audio body is empty")
        if len(raw) > MAX_AUDIO_BYTES:
            raise ValueError("MP3 must be under 32 MB")
        samples, rate = decode_mp3(raw)
        item = CachedAudio(show_id=show_id, raw=raw, samples=samples, rate=rate)
        self._items[show_id] = item
        if self.cache_dir:
            path = self.cache_dir / f"{show_id}.mp3"
            path.write_bytes(raw)
        return item


def assert_show_id(show_id: str) -> str:
    value = (show_id or "").strip()
    if not SHOW_ID_RE.match(value):
        raise ValueError("Invalid show id")
    return value


def decode_mp3(raw: bytes) -> tuple[np.ndarray, int]:
    """Decode MP3/WAV/FLAC bytes to float32 contiguous samples."""
    import soundfile as sf

    try:
        audio, rate = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
    except Exception as error:
        raise ValueError(
            f"Could not decode audio ({error}). Convert to WAV/FLAC if needed."
        ) from error
    if audio.size == 0 or rate <= 0:
        raise ValueError("Decoded audio is empty")
    return np.ascontiguousarray(audio), int(rate)


class AudioOutput:
    """Play cached audio with the device DAC clock (same approach as the PoC)."""

    def __init__(self, *, device=None, lead_in_s: float = 0.05):
        self.device = device
        self.lead_in_s = lead_in_s
        self._stream = None
        self._lock = asyncio.Lock()
        self._origin_perf: float | None = None
        self._position_ms = 0.0
        self._playing = False
        self._show_id: str | None = None
        self._finished = asyncio.Event()
        self._finished.set()

    @property
    def status(self) -> dict:
        return {
            "audioPlaying": self._playing,
            "audioShowId": self._show_id,
            "audioPositionMs": round(self.current_position_ms()),
        }

    def current_position_ms(self) -> float:
        if self._playing and self._origin_perf is not None:
            return max(0.0, (time.perf_counter() - self._origin_perf) * 1000)
        return self._position_ms

    def audio_origin_perf(self) -> float | None:
        return self._origin_perf if self._playing else None

    async def play(self, item: CachedAudio, position_ms: float = 0.0):
        async with self._lock:
            await self._stop_locked()
            loop = asyncio.get_running_loop()
            await asyncio.to_thread(
                self._start_stream, item, max(0.0, position_ms), loop
            )

    async def pause(self) -> float:
        async with self._lock:
            position = self.current_position_ms()
            await self._stop_locked()
            self._position_ms = position
            return position

    async def stop(self):
        async with self._lock:
            await self._stop_locked()
            self._position_ms = 0.0
            self._show_id = None

    async def wait_until_finished(self):
        """Block until the current stream ends or is stopped."""
        finished = self._finished
        await finished.wait()

    async def _stop_locked(self):
        stream = self._stream
        self._stream = None
        self._playing = False
        self._origin_perf = None
        self._finished.set()
        if stream is not None:
            await asyncio.to_thread(self._close_stream, stream)

    def _close_stream(self, stream):
        try:
            if stream.active:
                stream.stop()
        except Exception:
            pass
        try:
            stream.close()
        except Exception:
            pass

    def _start_stream(self, item: CachedAudio, position_ms: float, loop):
        import sounddevice as sd

        audio = item.samples
        rate = item.rate
        start_frame = min(len(audio), int(round(position_ms / 1000 * rate)))
        cursor = start_frame - int(rate * self.lead_in_s)
        origin_holder = {"value": None}
        finished = asyncio.Event()
        warnings: list[str] = []

        def callback(outdata, frames, timing, status):
            nonlocal cursor
            if status:
                warnings.append(str(status))
            if origin_holder["value"] is None:
                origin_holder["value"] = (
                    time.perf_counter()
                    + timing.outputBufferDacTime
                    - timing.currentTime
                    - cursor / rate
                )
                self._origin_perf = origin_holder["value"]
            outdata.fill(0)
            start = max(0, cursor)
            end = min(len(audio), cursor + frames)
            if end > start:
                offset = max(0, -cursor)
                outdata[offset : offset + end - start] = audio[start:end]
            cursor += frames
            if cursor >= len(audio):
                raise sd.CallbackStop

        def on_finished():
            def mark_done():
                # A stopped stream may finish after a replacement has started.
                # Its callback must only complete its own waiter.
                if self._stream is stream:
                    if self._playing and self._origin_perf is not None:
                        self._position_ms = max(
                            0.0, (time.perf_counter() - self._origin_perf) * 1000
                        )
                    self._playing = False
                    self._origin_perf = None
                    # Retain the inactive stream so the next stop closes it.
                finished.set()

            loop.call_soon_threadsafe(mark_done)

        stream = sd.OutputStream(
            samplerate=rate,
            channels=audio.shape[1],
            dtype="float32",
            device=self.device,
            callback=callback,
            finished_callback=on_finished,
        )
        self._stream = stream
        self._playing = True
        self._show_id = item.show_id
        self._position_ms = position_ms
        self._finished = finished
        try:
            stream.start()
        except Exception:
            self._stream = None
            self._playing = False
            self._origin_perf = None
            finished.set()
            self._close_stream(stream)
            raise
        # Wait briefly for the DAC origin so light cues share the audio clock.
        deadline = time.perf_counter() + 2
        while origin_holder["value"] is None and time.perf_counter() < deadline:
            time.sleep(0.005)
        if origin_holder["value"] is None:
            self._origin_perf = time.perf_counter() - position_ms / 1000
        if warnings:
            print("Audio warnings: " + "; ".join(sorted(set(warnings))))

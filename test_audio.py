"""Audio stream ownership regressions using a fake sounddevice backend."""

import asyncio
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from audio import AudioOutput, CachedAudio


class FakeStream:
    instances = []

    def __init__(self, *, callback, finished_callback, channels, **kwargs):
        self.callback = callback
        self.finished_callback = finished_callback
        self.channels = channels
        self.active = False
        self.closed = False
        self.instances.append(self)

    def start(self):
        self.active = True
        self.callback(np.zeros((16, self.channels), dtype=np.float32), 16,
                      SimpleNamespace(outputBufferDacTime=0, currentTime=0), None)

    def stop(self):
        self.active = False

    def close(self):
        self.closed = True


class AudioTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        FakeStream.instances = []
        self.patch = patch.dict(sys.modules, {"sounddevice": SimpleNamespace(OutputStream=FakeStream)})
        self.patch.start()
        self.output = AudioOutput(lead_in_s=0)
        self.item = CachedAudio("song", b"fake", np.zeros((1000, 1), dtype=np.float32), 1000)

    async def asyncTearDown(self):
        await self.output.stop()
        self.patch.stop()

    async def test_delayed_previous_stream_callback_does_not_stop_replacement(self):
        loop = asyncio.get_running_loop()
        self.output._start_stream(self.item, 0, loop)
        previous = FakeStream.instances[-1]
        await self.output.stop()
        self.output._start_stream(self.item, 100, loop)
        current = FakeStream.instances[-1]
        previous.finished_callback()
        await asyncio.sleep(0)
        self.assertTrue(self.output.status["audioPlaying"])
        self.assertIs(self.output._stream, current)
        self.assertFalse(self.output._finished.is_set())

    async def test_naturally_finished_stream_is_closed_on_stop(self):
        self.output._start_stream(self.item, 0, asyncio.get_running_loop())
        stream = FakeStream.instances[-1]
        stream.active = False
        stream.finished_callback()
        await asyncio.sleep(0)
        self.assertFalse(self.output.status["audioPlaying"])
        await self.output.stop()
        self.assertTrue(stream.closed)


if __name__ == "__main__":
    unittest.main()

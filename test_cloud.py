"""Cloud webhook notifier signing."""

import hashlib
import hmac
import json
import unittest
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

from cloud import CloudNotifier


class CloudNotifierTests(unittest.IsolatedAsyncioTestCase):
    async def test_from_env_requires_url_and_secret(self):
        with patch.dict("os.environ", {}, clear=True):
            self.assertIsNone(CloudNotifier.from_env())
        with patch.dict(
            "os.environ",
            {"LIGHTSHOW_CLOUD_URL": "https://example.test"},
            clear=True,
        ):
            self.assertIsNone(CloudNotifier.from_env())

    async def test_offline_starts_survive_restart_and_retry_with_same_id(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "outbox.json"
            first = CloudNotifier("https://example.test", "secret", outbox_path=path)
            first._post = AsyncMock(return_value=False)
            status = {"playEvent": {"id": "play-1", "showId": "song"}, "running": True}
            self.assertFalse(await first.notify(status, "track_started"))
            self.assertIn("play-1", json.loads(path.read_text()))
            restarted = CloudNotifier("https://example.test", "secret", outbox_path=path)
            restarted._post = AsyncMock(return_value=True)
            self.assertTrue(await restarted.notify({"running": False}, "playlist_finished"))
            self.assertEqual(restarted._post.call_args_list[0].args, (status, "track_started"))
            self.assertEqual(json.loads(path.read_text()), {})

    async def test_notify_signs_body_with_hmac(self):
        notifier = CloudNotifier("https://example.test", "test-secret")
        status = {"playlistActive": False, "running": False, "audioPlaying": False}
        body = json.dumps(
            {"reason": "playlist_finished", "status": status},
            separators=(",", ":"),
            default=str,
        )
        expected = hmac.new(
            b"test-secret",
            body.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        response = MagicMock()
        response.status = 200
        response.__aenter__ = AsyncMock(return_value=response)
        response.__aexit__ = AsyncMock(return_value=None)
        response.text = AsyncMock(return_value="ok")

        session = MagicMock()
        session.closed = False
        session.post = MagicMock(return_value=response)
        session.close = AsyncMock()
        notifier._session = session

        ok = await notifier.notify(status, "playlist_finished")
        self.assertTrue(ok)
        args, kwargs = session.post.call_args
        self.assertEqual(args[0], "https://example.test/__intrastack/webhooks/playback")
        self.assertEqual(kwargs["data"], body)
        self.assertEqual(kwargs["headers"]["X-Lightshow-Signature"], expected)
        await notifier.close()


if __name__ == "__main__":
    unittest.main()

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from outlets import parse_hosts
import server


class PlayerSetupTests(unittest.IsolatedAsyncioTestCase):
    def test_hosts(self):
        self.assertEqual(parse_hosts("b,a c d"), ["b", "a", "c", "d"])
        for invalid in (None, "", "a a", "a b c d e"):
            with self.assertRaises(ValueError):
                parse_hosts(invalid)

    @patch.dict(os.environ, {"LIGHTS_HOSTS": "override"}, clear=True)
    def test_local_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings"
            path.write_text("LIGHTS_HOSTS=a b\nLIGHTSHOW_WEBHOOK_SECRET='${literal}'\nPATH=bad\n")
            server.load_player_settings(path)
            self.assertEqual(os.environ["LIGHTS_HOSTS"], "override")
            self.assertEqual(os.environ["LIGHTSHOW_WEBHOOK_SECRET"], "${literal}")
            self.assertNotIn("PATH", os.environ)

    @patch.dict(os.environ, {"LIGHTS_HOSTS": "test"}, clear=True)
    @patch("sys.argv", ["server.py", "--check-plugs"])
    @patch("server.load_player_settings")
    @patch("server.local_credentials", return_value=(None, None))
    @patch("server.Outlets")
    async def test_check_only(self, outlets, credentials, settings):
        device = outlets.return_value = AsyncMock()
        await server.main()
        device.connect.assert_awaited_once()
        device.close.assert_awaited_once()
        device.apply.assert_not_called()

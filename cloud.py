"""Notify the Intrastack app when local playback advances or ends."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
from typing import Any
from pathlib import Path

import aiohttp


class CloudNotifier:
    """POST signed playback status to /__intrastack/webhooks/playback."""

    def __init__(self, base_url: str, secret: str, *, timeout_s: float = 15.0, outbox_path: Path | None = None):
        self.base_url = base_url.rstrip("/")
        self.secret = secret
        self.timeout_s = timeout_s
        self._session: aiohttp.ClientSession | None = None
        self._outbox_path = outbox_path or Path(__file__).parent / ".cache" / "play-history-outbox.json"
        self._notify_lock = asyncio.Lock()
        try:
            self._pending = json.loads(self._outbox_path.read_text())
            if not isinstance(self._pending, dict):
                self._pending = {}
        except (OSError, ValueError):
            self._pending = {}

    @classmethod
    def from_env(cls) -> CloudNotifier | None:
        base_url = (
            os.environ.get("LIGHTSHOW_CLOUD_URL")
            or os.environ.get("INTRASTACK_APP_URL")
            or ""
        ).strip()
        secret = (
            os.environ.get("LIGHTSHOW_WEBHOOK_SECRET")
            or os.environ.get("LAPTOP_WEBHOOK_SECRET")
            or ""
        ).strip()
        if not base_url or not secret:
            return None
        return cls(base_url, secret)

    def _url(self) -> str:
        return f"{self.base_url}/__intrastack/webhooks/playback"

    async def _session_get(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(
                timeout=aiohttp.ClientTimeout(total=self.timeout_s)
            )
        return self._session

    async def close(self):
        if self._session and not self._session.closed:
            await self._session.close()
        self._session = None

    def _save_outbox(self):
        self._outbox_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self._outbox_path.with_suffix(".tmp")
        temporary.write_text(json.dumps(self._pending, separators=(",", ":")))
        temporary.replace(self._outbox_path)

    async def notify(self, status: dict[str, Any], reason: str = "") -> bool:
        # Save starts before network I/O so an outage or player restart cannot lose them.
        # Every subsequent notification retries the outbox, oldest first.
        async with self._notify_lock:
            event = status.get("playEvent")
            if reason == "track_started" and isinstance(event, dict) and event.get("id"):
                self._pending[event["id"]] = status
                self._save_outbox()
            for event_id, pending in list(self._pending.items()):
                if not await self._post(pending, "track_started"):
                    break
                del self._pending[event_id]
                self._save_outbox()
            if reason == "track_started":
                return not self._pending
            return await self._post(status, reason)

    async def _post(self, status: dict[str, Any], reason: str = "") -> bool:
        body = json.dumps(
            {"reason": reason, "status": status},
            separators=(",", ":"),
            default=str,
        )
        signature = hmac.new(
            self.secret.encode("utf-8"),
            body.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        session = await self._session_get()
        try:
            async with session.post(
                self._url(),
                data=body,
                headers={
                    "content-type": "application/json",
                    "X-Lightshow-Signature": signature,
                },
            ) as response:
                if response.status >= 400:
                    text = await response.text()
                    print(
                        f"Cloud notify {reason or 'playback'} failed: "
                        f"HTTP {response.status} {text[:200]}"
                    )
                    return False
                return True
        except Exception as error:
            print(f"Cloud notify {reason or 'playback'} failed: {error!r}")
            return False

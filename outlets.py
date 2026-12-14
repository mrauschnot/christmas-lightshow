"""Direct LAN control for EP40 outlet strips (adapted from python-kasa music_light_show)."""

from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path


class Outlets:
    """Reuse direct connections; serialize siblings and parallelize plugs."""

    def __init__(self, hosts: list[str], username=None, password=None):
        self.hosts = hosts
        self.username, self.password = username, password
        self.devices = []
        self.channel_count = len(hosts) * 2
        self.states = [None] * self.channel_count
        self.started = False

    async def connect(self):
        """Detect each host's transport, then initialize its actual device type."""
        from kasa import Device, Discover

        for host in self.hosts:
            discovered = await asyncio.wait_for(
                Discover.discover_single(
                    host,
                    username=self.username,
                    password=self.password,
                    discovery_timeout=3,
                    timeout=2,
                ),
                timeout=12,
            )
            if discovered is None:
                raise ValueError(f"{host}: no supported device found")
            try:
                config = discovered.config
            finally:
                await discovered.disconnect()
            device = await asyncio.wait_for(Device.connect(config=config), timeout=12)
            self.devices.append(device)
            if device.model != "EP40" or len(device.children) != 2:
                raise ValueError(f"{host}: expected an EP40 with two outlets.")
            for index, child in enumerate(device.children):
                channel = (len(self.devices) - 1) * 2 + index + 1
                print(f"Channel {channel}: {host}, outlet index {index}: {child.alias}")

    async def apply(self, states, *, force=False):
        """Only send changed states; rare misses are logged by the player and ignored."""

        async def apply_plug(plug_index, device):
            for child_index, child in enumerate(device.children):
                channel = plug_index * 2 + child_index
                if channel >= len(states):
                    continue
                state = states[channel]
                if force or self.states[channel] != state:
                    started = time.perf_counter()
                    context = (
                        f"plug={device.host} outlet={child_index + 1} "
                        f"channel={channel + 1} alias={child.alias!r} "
                        f"state={'ON' if state else 'OFF'} force={force}"
                    )
                    try:
                        await (child.turn_on() if state else child.turn_off())
                    except asyncio.CancelledError:
                        print(
                            f"Outlet command cancelled: {context} "
                            f"elapsed={time.perf_counter() - started:.3f}s "
                            "(cue deadline, stop, or another command failure)",
                            flush=True,
                        )
                        raise
                    except Exception as error:
                        print(
                            f"Outlet command failed: {context} "
                            f"elapsed={time.perf_counter() - started:.3f}s "
                            f"error={error!r}",
                            flush=True,
                        )
                        raise
                    self.states[channel] = state

        async with asyncio.TaskGroup() as group:
            for index, device in enumerate(self.devices):
                group.create_task(apply_plug(index, device))

    def assume(self, states):
        """Optimistically treat ``states`` as applied after a missed ACK."""
        for channel, state in enumerate(states):
            if channel < len(self.states):
                self.states[channel] = bool(state)

    async def close(self):
        """Attempt every outlet's off command, even if another outlet fails."""
        failures = []

        async def close_plug(device):
            try:
                if self.started:
                    for child in device.children:
                        try:
                            await asyncio.wait_for(child.turn_off(), timeout=3)
                        except Exception as error:
                            failures.append(f"{device.host}/{child.alias}: {error}")
            finally:
                try:
                    await asyncio.wait_for(device.disconnect(), timeout=2)
                except Exception as error:
                    failures.append(f"Disconnect {device.host}: {error}")

        await asyncio.gather(*(close_plug(device) for device in self.devices))
        if failures:
            raise RuntimeError(
                "Cleanup incomplete; check outlets manually: " + "; ".join(failures)
            )


def local_credentials(path: Path):
    """Read local-auth credentials without exposing them or invoking the cloud API."""
    values = {}
    if path.is_file():
        from dotenv import dotenv_values

        values = dotenv_values(path, interpolate=False, encoding="utf-8-sig")
    username = os.environ.get("KASA_USERNAME") or values.get("KASA_USERNAME")
    password = os.environ.get("KASA_PASSWORD") or values.get("KASA_PASSWORD")
    if bool(username) != bool(password):
        raise ValueError(
            "Local authentication requires both KASA_USERNAME and KASA_PASSWORD"
        )
    return username, password


def parse_hosts(value: str | None) -> list[str]:
    """Parse LIGHTS_HOSTS (comma or space separated) into distinct EP40 IPs."""
    raw = (value or "").replace(",", " ")
    hosts = [part.strip() for part in raw.split() if part.strip()]
    if not hosts:
        raise ValueError("LIGHTS_HOSTS must list at least one EP40 IP")
    if len(hosts) != len(set(hosts)):
        raise ValueError("LIGHTS_HOSTS must not repeat an IP")
    if len(hosts) > 4:
        raise ValueError("LIGHTS_HOSTS supports at most four EP40s (eight outlets)")
    return hosts

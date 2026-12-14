"""Loopback HTTP API for Intrastack connect → EP40 light control + MP3 play."""

from __future__ import annotations

import argparse
import asyncio
import os
import signal
import subprocess
import sys
from http import HTTPStatus
from pathlib import Path

from aiohttp import web
from dotenv import dotenv_values

# Line-buffer logs when started without a TTY (background / tunnel sessions).
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(line_buffering=True)

from audio import MAX_AUDIO_BYTES, AudioLibrary, AudioOutput, assert_show_id
from cloud import CloudNotifier
from outlets import Outlets, local_credentials, parse_hosts
from player import LightPlayer

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8788
PLAYER_ENV = Path.home() / ".config" / "lightshow" / "player.env"
DEFAULT_ENV = Path(__file__).resolve().parents[1] / "python-kasa" / ".env.kasa"
CACHE_DIR = Path(__file__).resolve().parent / ".cache" / "audio"


def json_response(data, status=HTTPStatus.OK):
    return web.json_response(data, status=int(status))


async def health(request: web.Request):
    player: LightPlayer = request.app["player"]
    return json_response({"ok": True, **player.status})


async def session(request: web.Request):
    player: LightPlayer = request.app["player"]
    try:
        body = await request.json()
    except Exception:
        return json_response({"ok": False, "error": "Expected JSON body"}, HTTPStatus.BAD_REQUEST)
    if not isinstance(body, dict):
        return json_response({"ok": False, "error": "Expected a JSON object"}, HTTPStatus.BAD_REQUEST)
    try:
        result = await player.handle(body)
        return json_response(result)
    except ValueError as error:
        return json_response({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
    except Exception as error:
        print(f"Session error: {error}")
        return json_response({"ok": False, "error": str(error)}, HTTPStatus.INTERNAL_SERVER_ERROR)


async def audio_meta(request: web.Request):
    player: LightPlayer = request.app["player"]
    try:
        show_id = assert_show_id(request.match_info["show_id"])
    except ValueError as error:
        return json_response({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
    info = player.library.info(show_id)
    if not info:
        return json_response({"ok": True, "ready": False, "showId": show_id, "bytes": 0})
    return json_response({"ok": True, **info})


async def audio_put(request: web.Request):
    player: LightPlayer = request.app["player"]
    try:
        show_id = assert_show_id(request.match_info["show_id"])
    except ValueError as error:
        return json_response({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)

    expected = request.headers.get("content-length")
    if expected is not None:
        try:
            if int(expected) > MAX_AUDIO_BYTES:
                return json_response(
                    {"ok": False, "error": "MP3 must be under 32 MB"},
                    HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
                )
        except ValueError:
            pass

    raw = await request.read()
    try:
        item = await asyncio.to_thread(player.library.put, show_id, raw)
    except ValueError as error:
        return json_response({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
    except Exception as error:
        print(f"Audio cache error: {error}")
        return json_response({"ok": False, "error": str(error)}, HTTPStatus.INTERNAL_SERVER_ERROR)

    print(f"Cached audio for {show_id}: {item.bytes} bytes, {item.duration_ms / 1000:.1f}s")
    return json_response(
        {
            "ok": True,
            "showId": item.show_id,
            "bytes": item.bytes,
            "sampleRate": item.rate,
            "durationMs": round(item.duration_ms),
            "ready": True,
        }
    )


async def on_shutdown(app: web.Application):
    player: LightPlayer = app["player"]
    await player.shutdown()


def build_app(player: LightPlayer) -> web.Application:
    app = web.Application(client_max_size=MAX_AUDIO_BYTES + 1024)
    app["player"] = player
    app.router.add_get("/health", health)
    app.router.add_post("/session", session)
    app.router.add_get("/audio/{show_id}", audio_meta)
    app.router.add_put("/audio/{show_id}", audio_put)
    app.on_shutdown.append(on_shutdown)
    return app


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument(
        "--hosts",
        nargs="+",
        default=None,
        help="EP40 IPs (defaults to LIGHTS_HOSTS or .lightshow-hosts)",
    )
    parser.add_argument(
        "--env-file",
        type=Path,
        default=Path(os.environ.get("KASA_ENV_FILE", DEFAULT_ENV)),
    )
    parser.add_argument(
        "--check-plugs", action="store_true",
        help="Verify EP40s and print channel order without switching power",
    )
    parser.add_argument(
        "--preview",
        action="store_true",
        default=os.environ.get("LIGHTSHOW_PREVIEW") == "1",
        help="Log cues without opening plugs",
    )
    parser.add_argument(
        "--no-audio",
        action="store_true",
        help="Never play MP3s locally (lights only)",
    )
    parser.add_argument("--command-timeout", type=float, default=2.0)
    parser.add_argument("--audio-device", default=None, help="sounddevice output device")
    return parser.parse_args()


def load_player_settings(path: Path):
    """Only import player settings. Shell overrides win, even for literal dollar signs."""
    if path.is_file():
        settings = dotenv_values(path, interpolate=False, encoding="utf-8-sig")
        if "KASA_USERNAME" in settings or "KASA_PASSWORD" in settings:
            os.environ.setdefault("KASA_ENV_FILE", str(path))
        for key in ("LIGHTS_HOSTS", "LIGHTSHOW_CLOUD_URL", "LIGHTSHOW_WEBHOOK_SECRET"):
            if settings.get(key):
                os.environ.setdefault(key, settings[key])


async def main():
    load_player_settings(PLAYER_ENV)
    args = parse_args()
    if args.preview and args.check_plugs:
        raise SystemExit("Disable preview before checking plugs.")
    if args.host not in {"127.0.0.1", "localhost", "::1"}:
        raise SystemExit("Bind only to loopback (127.0.0.1)")

    revision = "unknown"
    try:
        revision = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=Path(__file__).resolve().parent,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        dirty = subprocess.check_output(
            ["git", "status", "--porcelain"],
            cwd=Path(__file__).resolve().parent,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if dirty:
            revision += "-dirty"
    except (OSError, subprocess.CalledProcessError):
        pass
    print(f"Lightshow local {revision}")

    outlets = None
    if not args.preview:
        host_file = Path(__file__).with_name(".lightshow-hosts")
        configured = " ".join(args.hosts) if args.hosts else os.environ.get("LIGHTS_HOSTS")
        if configured is None and host_file.is_file():
            configured = host_file.read_text()
        hosts = parse_hosts(configured)
        username, password = local_credentials(args.env_file)
        outlets = Outlets(hosts, username=username, password=password)
        print(f"Configured {len(hosts)} EP40(s): {', '.join(hosts)}")
        if args.check_plugs:
            try:
                await outlets.connect()
            finally:
                await outlets.close()
            return
    else:
        print("Preview mode: no plugs will be contacted")

    library = AudioLibrary(CACHE_DIR)
    audio_out = AudioOutput(device=args.audio_device)
    cloud = CloudNotifier.from_env()
    cloud_notify = None
    if cloud:
        async def cloud_notify(status, reason=""):
            return await cloud.notify(status, reason)

        print(f"Cloud notify enabled → {cloud.base_url}/__intrastack/webhooks/playback")
    else:
        print(
            "Cloud notify disabled "
            "(set LIGHTSHOW_CLOUD_URL and LIGHTSHOW_WEBHOOK_SECRET to continue without a browser tab)"
        )
    player = LightPlayer(
        outlets=outlets,
        preview=args.preview,
        command_timeout=args.command_timeout,
        library=library,
        audio_out=audio_out,
        play_audio=not args.no_audio,
        cloud_notify=cloud_notify,
    )
    if args.preview:
        player.channel_count = 4

    app = build_app(player)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, args.host, args.port)
    await site.start()
    print(f"Listening on http://{args.host}:{args.port}")
    print("GET /health  PUT /audio/:id  POST /session  Ctrl+C stops")

    stop = asyncio.Event()

    def request_stop():
        stop.set()

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, request_stop)
        except NotImplementedError:
            pass

    await stop.wait()
    await runner.cleanup()
    if cloud:
        await cloud.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass

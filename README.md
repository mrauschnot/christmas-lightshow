# Santa’s Jukebox

Visitors pick songs in a web jukebox. An admin uploads MP3s, edits light patterns and maps up to eight channels to outdoor lights. One computer at the house plays the music and controls one to four **Kasa EP40** plugs over the LAN.

- **[Intrastack](https://intrastack.ai)** hosts the web app (`public/`), Worker (`worker.mjs`), show data and queue (D1), and audio (R2). A new deployment starts with an empty library.
- **The player computer** runs `server.py` on `127.0.0.1:8788`. The Intrastack CLI connects the deployed app to that private API. Leave the computer awake and the connection running during the show. No router port forwarding is needed.
- **Just trying it out?** Follow steps 1 and 2, then use **Design → Browser** in step 5. You can skip the hardware and tunnel. For a completely local UI, see [Development](#development).

## 1. Prepare the player computer

Use macOS or Linux, Bash, Git, Python 3.11 or newer, Node.js 20 or newer with npm, an Intrastack account with permission to deploy, and speakers or an audio transmitter. On Debian/Ubuntu install `python3-venv libportaudio2 libsndfile1` with apt if missing. Run all commands from the repository root.

```sh
git clone https://github.com/mrauschnot/christmas-lightshow.git
cd christmas-lightshow
npm install -g @intrastack/cli@latest
intrastack --version
intrastack login
intrastack whoami
bash setup.sh
```

Complete the browser sign-in. Setup creates `.venv` and installs the pinned python-kasa release. No second repository is required. To select Python, use `LIGHTSHOW_PYTHON=python3.12 bash setup.sh`. If you already use a standalone Intrastack installation, run `intrastack update-cli` after login and check `command -v intrastack` to confirm which installation runs.

## 2. Deploy your own jukebox

**Before deploying a new copy**, edit the top-level `app` in [intrastack.config.json](intrastack.config.json) from `lightshow-design-ux` to a unique slug you control, such as `my-street-jukebox`. Keep the existing slug only to update that deployment. The `name` is the display name. Keep the local port at 8788.

```sh
intrastack deploy
```

Open the URL the CLI prints and sign in as the owner or an admin. The config declares the database, object storage, assets and migrations. The CLI refreshes the SDK and deploys the web portion. There is no separate frontend build. Save the deployed URL for step 6. Check that **Design** and **Map lights** are visible. Grant visitors access through Intrastack’s access settings when ready. Keep admin access limited to show operators.

## 3. Initialize the EP40 plugs

Skip this section for simulated playback. Use only plugs connected to lights you intend to switch. The player checks for model EP40 and exactly two child outlets per device.

### Get each plug onto Wi-Fi

If the plugs are already on your LAN, go straight to discovery. For a new plug, the easiest option is to add it in Kasa Smart on your 2.4 GHz network and name the two outlets. Repeat for each unit. Keep the computer and plugs on the same LAN with client isolation off.

For **python-kasa provisioning** on firmware that supports it, work on one unconfigured plug at a time. Join its setup Wi-Fi from the computer. Run discovery and substitute the setup address it reports if different from 192.168.0.1.

```sh
.venv/bin/kasa discover list
.venv/bin/kasa --host 192.168.0.1 wifi scan
.venv/bin/kasa --host 192.168.0.1 wifi join 'YOUR_WIFI_NAME' --keytype 3
```

Use the key type from the scan for your network. The example uses numeric type 3 for legacy WPA2 devices. SMART firmware may report `wpa2_psk` instead. Enter the **Wi-Fi password** at the hidden prompt. The setup network should disappear. Reconnect the computer to your regular network. If the device requires account setup or refuses Wi-Fi provisioning, finish pairing in Kasa Smart. See [python-kasa provisioning and discovery](https://python-kasa.readthedocs.io/en/latest/cli.html).

### Discover and verify channel order

```sh
.venv/bin/kasa discover list
```

Find each EP40 address, or use the router’s DHCP client list if broadcast discovery is blocked. Reserve each IP in the router. Create a private settings file **outside the checkout**.

```sh
mkdir -p "$HOME/.config/lightshow"
touch "$HOME/.config/lightshow/player.env"
chmod 600 "$HOME/.config/lightshow/player.env"
nano "$HOME/.config/lightshow/player.env"
```

Enter your own values in this format. For devices without authentication, omit both Kasa lines. Otherwise use the TP-Link account that paired the plugs. These credentials differ from the Wi-Fi password.

```dotenv
LIGHTS_HOSTS="192.168.1.41 192.168.1.42"
KASA_USERNAME="your TP-Link account email"
KASA_PASSWORD="your TP-Link account password"
```

Use one to four distinct addresses. The first plug supplies channels 1 and 2, the second 3 and 4, and so on. The player reads the file automatically. Run the read-only initialization check to authenticate with python-kasa, verify both outlets and print their aliases in channel order.

```sh
bash run-live.sh --check-plugs
```

If discovery reports an authentication error, this check uses your saved credentials even though the standalone `kasa` command does not read the player file. Check the account, IPs and LAN access if initialization fails. The first actual light command initializes the connected channels to off.

Shell variables override file values. Existing installations can still use `KASA_ENV_FILE` or the legacy `../python-kasa/.env.kasa` for Kasa credentials. With no `LIGHTS_HOSTS`, the player also accepts a local `.lightshow-hosts` file containing only addresses or an explicit `--hosts` list. Never commit settings, credentials, audio caches or CLI tokens. Keep secrets out of `public/` and the deployment config.

## 4. Start the player and private connection

Run `intrastack connect --help`. If it lists **--config** and describes starting a local process, use the single command below. It reads `local.command` and `local.port` from the project config and runs `bash run-live.sh`.

```sh
intrastack connect
```

To test without plugs, use `LIGHTSHOW_PREVIEW=1 intrastack connect` instead. Preview logs four simulated channels and can still play audio.

**Older CLI fallback** (including the tested 0.1.51 build with only the `local` subcommand) uses two terminals. In terminal 1 run `bash run-live.sh` or `bash run-preview.sh`. In terminal 2 run the following from this same directory.

```sh
intrastack connect local --app "$(node -p "require('./intrastack.config.json').app")" http://127.0.0.1:8788
```

The first connection can deploy again to attach the local API. Keep the terminal(s) open. Check the player from another terminal with `curl -fsS http://127.0.0.1:8788/health` and look for `"ok": true` (spacing may vary). This confirms the player is running. Confirm the tunnel separately by opening `/api/lights/health` on the deployed site while signed in. Stop playback before using Ctrl+C to disconnect. Repeat this section each time you start the show.

## 5. Play your first song

1. Open **Design** as an admin and drop an MP3 under 32 MiB that you have permission to use. Wait for analysis, review the title and artist, then press **Play** with **Browser** selected. **Preview the house** uses the included example photos.
2. Press **Save** to add the show to the library. With hardware attached, open **Map lights**, assign each channel, save timing and use **Sync test** one channel at a time. Each test replaces playback, plays a beep and switches the selected light. See [calibration and player controls](PLAYER.md).
3. Select **House lights** for playback on the player computer or request the saved song from the jukebox. Check that the correct lights follow the audio. Auto-shuffle is enabled by default. Explicit **Stop** turns lights off.

## 6. Enable play history and unattended playback

For play history and queue advancement with the browser closed, generate a private random value with `openssl rand -hex 32`. Save it as the Intrastack app secret `LAPTOP_WEBHOOK_SECRET` in admin settings and enable webhooks. Add these lines to the same private `player.env` file, substituting the deployed origin and exactly the same secret.

```dotenv
LIGHTSHOW_CLOUD_URL="https://your-deployed-host"
LIGHTSHOW_WEBHOOK_SECRET="paste the generated value here"
```

Restart step 4. Look for **Cloud notify enabled**, then play a saved show and check **Play history**. The player signs callbacks to `/__intrastack/webhooks/playback`. The tunnel must remain connected for the next song to reach the player.

## Troubleshooting

- **Missing connection or offline** — verify the app slug, admin role, signed-in CLI and port 8788. Stop any duplicate player before using single-command startup. The first tunnel download needs HTTPS access to GitHub and the connector needs outbound UDP 7844. Keep the computer awake. The macOS launchers use `caffeinate`.
- **No sound** — check the player computer’s default audio output and volume. Run `.venv/bin/python -m sounddevice` to list devices. Use `bash run-live.sh --audio-device NAME` with the two-terminal workflow to override it.
- **Wrong light** — check the printed aliases, DHCP addresses and channel map. Save changes before retesting. Keep unrelated equipment off these outlets.
- **Updating an existing show** — pull the code, rerun `bash setup.sh`, deploy from the same slug and restart the connection. Keep `.cache/play-history-outbox.json` until pending events have been delivered.

## Development

Run `python3 scripts/dev.py` for a local web preview. Open the URL printed by Intrastack. Local data is separate from production. The CLI’s dev SQL splitter breaks trigger bodies and a comment containing a semicolon. The script prepares ignored preview copies, omitting the three search-index triggers in 0006 and adjusting the comment in 0010. Production uses the original migrations. Test trigger behavior with the SQLite test below. Always deploy with the normal config.

Use Node 24+ for the JavaScript tests with built-in SQLite. After step 1 run the following.

```sh
intrastack sync
node --test tests/*.test.mjs
.venv/bin/python -m unittest
.venv/bin/python -m unittest discover -s tests
```

The automated tests use simulated hardware. See [player API, timing and recording](PLAYER.md) and [rebuilding the house preview](scripts/house-preview.md).

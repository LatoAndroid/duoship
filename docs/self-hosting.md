# Self-host the DuoShip Relay Hub

[简体中文](self-hosting.zh-CN.md)

The Relay Hub hosts the shared Workbench, projects, task history, and evidence on your HTTPS server. Every joined computer can update the board, dispatch jobs, and receive jobs over its outbound tunnel. Open the same Workbench from a desktop or phone browser, even when all the computers are offline.

## 1. Start the Relay Hub

Install DuoShip and Node.js 20 or later on the server and each computer that will join.

```sh
duoship relay init
duoship relay start --trust-proxy --base-path /duoship --public-url https://your-server.example.com/duoship
```

The relay listens on `127.0.0.1:4620` by default. Configure the [Nginx](../deploy/nginx.conf.example) or [Caddy](../deploy/Caddyfile.example) HTTPS reverse proxy to preserve the full URI, including `/duoship`. For a dedicated hostname use the root URL and omit `--base-path`. Keep the relay port private. Enable `--trust-proxy` only when the proxy overwrites `X-Forwarded-Host`, `X-Forwarded-Proto`, and `X-Forwarded-For`. Nginx needs HTTP/1.1 upstream, request and response buffering disabled, and timeouts long enough for streaming events and media.

`relay init` creates a private `relay-server.json` in `DUOSHIP_HOME` (default `~/.duoship`). Read the generated sign-in password privately, or supply your own with `--password-stdin`. Sign in as `admin` unless you selected a different username. Back up the private state directory, including `hub/` and `relay-server.json`. The health endpoint at `<basePath>/healthz` returns `{"ok":true,"mode":"hub"}` without login.

### Docker or systemd

```sh
export DUOSHIP_BASE_PATH=/duoship
docker compose -f deploy/docker-compose.yml run --rm relay init
docker compose -f deploy/docker-compose.yml up -d
```

Compose keeps the Hub and private config in the `relay-state` volume and binds the host port to loopback. For systemd, use the [example service](../deploy/duoship-relay.service). Create the dedicated `duoship` user and group and a writable, private `/var/lib/duoship-relay`. Initialize the config as that user with `DUOSHIP_HOME=/var/lib/duoship-relay`, then start and enable the service.

## 2. Add each computer

Open **Devices → Add device**, enter a unique device ID, and generate an invite. Copy the command and run it on that computer, from its project folder or with `--project-root <dir>`.

```sh
duoship join --relay https://your-server.example.com/duoship --code <invite-code>
```

For CLI setup, use `duoship relay invite qa-win --tags windows,qa` on the relay host or any joined computer. On a relay host, set `publicUrl` in `relay-server.json` or pass `--relay <public-url>` to advertise an external address. Invites are single-use and expire after 10 minutes by default. Share the command privately. Use `--code-stdin` in place of `--code` to keep the invite out of command history.

Join saves private device credentials, selects relay mode, and installs or replaces the node startup service. The startup service runs at sign-in on macOS and Windows and with the systemd user session on Linux. Use `duoship service status`, `restart`, or `stop` to manage it. `--no-service` saves the configuration for manual startup with `duoship node start --mode relay`. Keep a desktop session available for interactive QA.

Check that the device appears online. An offline card shows the reason and last seen time when available. To replace a credential, generate an invite for the same ID with rotation enabled (CLI `--rotate`). **Remove device** closes its tunnel and revokes its credential immediately. Inviting, rotating, and removing devices preserve active browser sessions.

## Move an existing board to the Hub

After joining, run this from your project folder or pass its path.

```sh
duoship hub import /path/to/project --project my-project
```

Import copies active and archived cards, timelines, QA configuration and evidence, and deliverables while keeping the local copy. The Hub reports conflicting files and leaves the existing project intact. Use `DUOSHIP_HUB_PROJECT=my-project` on each device when overriding the project ID, including when installing its service. The default ID comes from the DuoShip project name or folder name. Select the same project in the browser.

Git worktrees stay on their devices. The Hub routes the diff and approved landing to the device that owns the worktree. Imported delivery hook commands and custom adapter commands are stripped. After artifact review, use **Mark shipped** in the Hub. Execute delivery scripts on the intended device.

## Browse, automate, and maintain access

- Browser login uses a session cookie for the Workbench and its `/api/**` routes. A device credential authorizes the shared `/_hub/**` API and its own `/_peer/<id>/**` tunnel. The optional bridge credential authorizes `/_bridge/**` and `/_hub/**`.
- `relay set-account --password-stdin` stores a salted password hash. Restart the relay after changing the browser account. Browser sessions expire after 12 hours or on relay restart.
- `relay start --proxy-bridge` opts into the legacy local Workbench proxy. On its host, provide a private `relay-client.json` with `relay`, `bridgeToken`, and `"proxyMode": true` to keep CLI and MCP board commands local, then run `duoship ui --mode relay` or attach `duoship bridge start --target http://127.0.0.1:4600`. In this mode, the board lives on the Workbench host and `/healthz` reports `bridgeConnected`.

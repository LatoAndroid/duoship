# Self-host DuoShip Workbench

[简体中文](self-hosting.zh-CN.md)

Relay mode connects the Workbench and remote QA devices through one HTTPS server. Each computer connects outbound and keeps DuoShip on loopback. Open the relay URL in a phone or desktop browser and sign in with your username and password. For single-computer use, direct LAN, or Tailscale, see [connection modes](configuration.md).

## Start the relay

Install DuoShip and Node.js 20 or later on both machines. On the server, run:

```sh
duoship relay init
duoship relay start --trust-proxy --base-path /duoship
```

The relay listens on `127.0.0.1:4620` by default. Point your HTTPS reverse proxy at that address. Choose one mount and use the same path in the proxy, relay and bridge.

| Mount | Relay setting | Browser and bridge URL |
| --- | --- | --- |
| Dedicated hostname | Omit `--base-path` | `https://your-server.example.com/` |
| Subpath | `--base-path /duoship` | `https://your-server.example.com/duoship/` |

Use the matching [Nginx example](../deploy/nginx.conf.example) or [Caddy example](../deploy/Caddyfile.example). For a subpath, forward the full URI including `/duoship`. Keep the relay port private to the server or proxy. Enable `--trust-proxy` only when the proxy controls `X-Forwarded-Host`, `X-Forwarded-Proto` and `X-Forwarded-For`. The relay uses these headers for same-origin checks, Secure cookies and login rate limiting.

Nginx needs HTTP/1.1 towards the relay, request and response buffering disabled, and long streaming timeouts. The bridge uploads response streams over HTTP POST, so proxy body limits must allow large media responses. The relay separately caps browser request bodies at 2 MiB. Caddy's default proxy streaming applies to SSE and the bridge control stream. Leave request and response buffering unset and keep client disconnect propagation enabled. [Nginx proxy documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html), [Caddy reverse proxy documentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming)

### Docker or systemd

From the DuoShip package or source directory:

```sh
export DUOSHIP_BASE_PATH=/duoship   # Optional. Omit to use the volume's config.
docker compose -f deploy/docker-compose.yml run --rm relay init
docker compose -f deploy/docker-compose.yml up -d
```

Compose keeps the private config in a named volume and publishes the relay port on host loopback. Configure Nginx or Caddy on the host as above. An administrator can read the private config inside the container at `/home/node/.duoship/relay-server.json`. Transfer the bridge token to the Workbench host using a password manager or another secure channel.

For systemd, install the [example unit](../deploy/duoship-relay.service) and adjust `ExecStart` if your DuoShip executable lives elsewhere. Create a `duoship` system user and group, create `/var/lib/duoship-relay` owned by that user with mode `0700`, and initialize credentials with `sudo -u duoship env DUOSHIP_HOME=/var/lib/duoship-relay /usr/local/bin/duoship relay init`. Set the base path in the unit if needed, then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now duoship-relay`.

## Connect the Workbench

`relay init` creates `~/.duoship/relay-server.json` with mode `0600`. The default account is `admin`. With no password supplied, the command saves a random password in that file for initial sign-in. Read it privately and save the account and password in your password manager. The separate `bridgeToken` goes in `~/.duoship/relay-client.json` on the Workbench computer. Give the client file mode `0600` and fill it in privately.

```json
{
  "relay": "https://your-server.example.com/duoship/",
  "bridgeToken": "<copy the bridgeToken from relay-server.json>"
}
```

In the project directory, run:

```sh
duoship ui --mode relay
```

You can also select a config file with `duoship ui --relay-config [<file>]` or specify the URL with `duoship ui --relay https://your-server.example.com/duoship/`. The Workbench remains available locally on its usual loopback port.
Run `duoship mode set relay` on the controller to use the relay for its MCP and CLI commands as well. Both use the default `relay-client.json` or the relay URL and bridge token environment variables.

If the Workbench is already running, attach it with:

```sh
duoship bridge start --target http://127.0.0.1:4600
```

Set `--target` to match the existing Workbench port. The standalone bridge defaults to port `4610`. Each relay serves one active bridge. The latest new bridge replaces the current one. The bridge reconnects automatically after interrupted connections.

Open your HTTPS URL, sign in and use **Sign out** when finished. The account grants full Workbench access, including operations that write to the host. Sessions expire after 12 hours or on relay restart. Keep credentials out of Git and URLs.

## Connect a peer device

1. On the relay server, register a unique device ID. Restart the relay to load the updated registry.

   ```sh
   duoship relay peer add qa-win --tags windows,qa
   duoship relay peer list
   ```

   The generated token lives at `peers.qa-win.peerToken` in the private `relay-server.json`. Transfer it to that device through a password manager or private file. With Docker Compose, run these commands through `docker compose -f deploy/docker-compose.yml run --rm relay peer ...` and restart the relay service.

2. On the device, import its token from a private file and use the same relay URL as the Workbench. Initialization saves the connection settings in `~/.duoship/relay-peer.json` with mode `0600` on Unix and creates a startup launcher. Start the node in a logged-in desktop session for GUI testing.

   ```sh
   duoship node init --mode relay --relay https://your-server.example.com/duoship/ \
     --peer-id qa-win --peer-token-stdin --project-root /path/to/project < /path/to/private-peer-token
   duoship node start --mode relay --project-root /path/to/project
   ```

3. Open **Devices** in the Workbench. The device appears online after connecting. Use its ID to dispatch jobs and pull QA evidence or captures. The peer reconnects automatically. Starting a second instance with the same ID and credential takes over that device’s connection.

Each device uses its own peer token. The Workbench uses `bridgeToken`, and browsers sign in with the account. Use `duoship relay peer remove qa-win` to revoke a device or `duoship relay peer rotate qa-win` to change its token, then restart the relay. After rotation, rerun peer initialization with the new token and restart the peer. To provide a specific token when adding or rotating a device, use `--token-stdin`.

The relay streams QA files up to 25 MiB each and capture files up to 100 MiB each, with a 256 MiB capture total. Both root and subpath mounts use the same HTTP streaming proxy settings.

## Change the sign-in details

Run `relay set-account` on the relay server to change the browser password or to set up an account when upgrading an existing relay. Pass `--username` to choose a name. Omit it to keep the existing account. For example, supply the password as the first line of a private file.

```sh
duoship relay set-account --username admin --password-stdin < /path/to/private-password-file
```

With Docker Compose, use `docker compose -f deploy/docker-compose.yml run --rm -T relay set-account --username admin --password-stdin` with the same stdin redirection. `set-account` stores a salted password hash and removes any plaintext password from the server config. It preserves the bridge token and server settings. Restart the relay to apply the change. If you set sign-in details through startup flags or environment variables, update or remove those overrides as well.

For a new setup, `relay init` accepts the same `--username` and `--password-stdin` options. It also reads `DUOSHIP_USERNAME` and `DUOSHIP_PASSWORD` and stores a hash for a supplied password. Both commands support `--password <pass>`. Prefer stdin so the password stays out of shell history and process listings. To rotate the bridge token along with the sign-in details, run `duoship relay init --force`, update the Workbench's client config and restart the relay and bridge.

## Configuration and checks

CLI arguments take precedence over environment variables, then the private config files, then defaults.

- `relay start` reads `--username`, `--password` or `--password-hash`, and `--bridge-token`. Their environment variables are `DUOSHIP_USERNAME`, `DUOSHIP_PASSWORD`, `DUOSHIP_PASSWORD_HASH` and `DUOSHIP_BRIDGE_TOKEN`. In `relay-server.json`, use `username`, either `password` or `passwordHash`, and `bridgeToken`. Choose one password form per source. The highest-priority source with a password setting supplies that setting.
- Usernames are 2 to 64 characters using ASCII letters, digits, `.`, `_`, `@` or `-`. Passwords must use printable ASCII, have at least 12 characters after trimming and be at most 1024 characters. They must differ from the username (ignoring case) and the bridge token.
- The relay also reads `DUOSHIP_RELAY_HOST`, `DUOSHIP_RELAY_PORT`, `DUOSHIP_BASE_PATH` and `DUOSHIP_TRUST_PROXY`. The matching file settings are `host`, `port`, `basePath` and `trustProxy`.
- The bridge accepts `--relay`, `--bridge-token`, `--target` and `--name`. It also reads `DUOSHIP_RELAY_URL` and `DUOSHIP_BRIDGE_TOKEN`. The client config accepts `relay`, `bridgeToken`, `target` and `name`. Prefer private files over token flags, which can appear in shell history and process listings.
- Open `https://your-server.example.com/duoship/healthz` (or `/healthz` at the root) to check whether the bridge is connected. If it shows `bridgeConnected: false`, check that the host is awake and that the bridge URL, base path and token match the relay. If live updates stall while connected, check proxy buffering and timeouts.
- API clients can send `{ "username": "…", "password": "…" }` as JSON to `POST /auth/login` under the relay's base path. Keep the returned `duoship_session` cookie and send it on subsequent requests. The bridge token authorizes `/_bridge/**`. Each peer token authorizes the matching `/_peer/<id>/**`.

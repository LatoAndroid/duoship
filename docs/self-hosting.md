# Self-host DuoShip Workbench

[简体中文](self-hosting.zh-CN.md)

Run a relay on your HTTPS server and a bridge on the computer that runs DuoShip. The bridge connects outbound, so the Workbench computer can stay behind NAT. Open the relay URL in a phone or desktop browser and sign in with your access token.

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

`relay init` creates `~/.duoship/relay-server.json` (mode `0600`) with two independent tokens. Store `accessToken` in your password manager for browser sign-in. Copy `bridgeToken` to the Workbench computer. On that computer, create `~/.duoship/relay-client.json` with mode `0600` and edit it privately:

```json
{
  "relay": "https://your-server.example.com/duoship/",
  "bridgeToken": "<copy the bridgeToken from relay-server.json>"
}
```

In the project directory, run:

```sh
duoship ui --relay-config
```

You can also specify the URL with `duoship ui --relay https://your-server.example.com/duoship/`. That command can read the bridge token from the private client config or `DUOSHIP_BRIDGE_TOKEN`. The Workbench remains available locally on its usual loopback port.

If the Workbench is already running, attach it with:

```sh
duoship bridge start --target http://127.0.0.1:4600
```

Set `--target` to match the existing Workbench port. The standalone bridge defaults to port `4610`. Each relay serves one active bridge. The latest new bridge replaces the current one. The bridge reconnects automatically after interrupted connections.

Open your HTTPS URL, enter the access token and use **Sign out** when finished. The access token grants full Workbench access, including operations that write to the host. Rotate both tokens with `duoship relay init --force`, restart the relay and update the bridge config when credentials need replacing. Keep token files out of Git and tokens out of URLs. Existing sessions expire after 12 hours and on relay restart.

## Configuration and checks

CLI arguments take precedence over environment variables, then the private config files, then defaults.

- Relay settings include `DUOSHIP_RELAY_HOST`, `DUOSHIP_RELAY_PORT`, `DUOSHIP_BASE_PATH`, `DUOSHIP_ACCESS_TOKEN`, `DUOSHIP_BRIDGE_TOKEN` and `DUOSHIP_TRUST_PROXY`. The server config accepts `host`, `port`, `basePath`, `accessToken`, `bridgeToken` and `trustProxy`.
- The bridge accepts `--relay`, `--bridge-token`, `--target` and `--name`. It also reads `DUOSHIP_RELAY_URL` and `DUOSHIP_BRIDGE_TOKEN`. The client config accepts `relay`, `bridgeToken`, `target` and `name`. Prefer private files over token flags, which can appear in shell history and process listings.
- Open `https://your-server.example.com/duoship/healthz` (or `/healthz` at the root) to check whether the bridge is connected. If it shows `bridgeConnected: false`, check that the host is awake and that the bridge URL, base path and token match the relay. If live updates stall while connected, check proxy buffering and timeouts.
- CLI API clients may use `Authorization: Bearer <accessToken>`. The bridge token is reserved for the tunnel.

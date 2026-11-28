# 自托管 DuoShip 工作台

[English](self-hosting.md)

中继模式通过同一个 HTTPS 服务器连接工作台和远程验收设备。每台电脑主动向外连接，DuoShip 在电脑上只监听回环地址。在手机或电脑的浏览器打开中继地址，用账号和密码登录。单机、局域网直连和 Tailscale 的设置见[连接方式](configuration.zh-CN.md)。

## 启动中继

在服务器和工作台电脑上安装 DuoShip 及 Node.js 20 或更高版本。在服务器上运行：

```sh
duoship relay init
duoship relay start --trust-proxy --base-path /duoship
```

中继默认监听 `127.0.0.1:4620`。将 HTTPS 反向代理指向这个地址。任选一种挂载方式，并让中继、反向代理和桥接使用同一个路径。

| 挂载方式 | 中继设置 | 浏览器和桥接地址 |
| --- | --- | --- |
| 独立域名根路径 | 省略 `--base-path` | `https://your-server.example.com/` |
| 子路径 | `--base-path /duoship` | `https://your-server.example.com/duoship/` |

参照 [Nginx 示例](../deploy/nginx.conf.example) 或 [Caddy 示例](../deploy/Caddyfile.example)。使用子路径时，代理须保留 `/duoship` 前缀。中继端口仅供本机或反向代理访问。仅当代理负责设置 `X-Forwarded-Host`、`X-Forwarded-Proto` 和 `X-Forwarded-For` 时启用 `--trust-proxy`。中继用这些头部检查同源、设置 Secure Cookie，以及按客户端 IP 限制登录次数。

Nginx 连接中继时需使用 HTTP/1.1，关闭请求和响应缓冲，并为流式请求留出较长的超时。桥接使用 HTTP POST 回传响应流，代理的请求体限制需允许较大的媒体文件。中继会另行限制浏览器请求体为 2 MiB。Caddy 默认支持 SSE 和桥接控制流，无需配置额外缓冲，保留客户端断开时的取消传播。 [Nginx 代理文档](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)、[Caddy 反向代理文档](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming)

### 使用 Docker 或 systemd

在 DuoShip 安装包或源码目录运行：

```sh
export DUOSHIP_BASE_PATH=/duoship   # 可选，不设置时使用卷内配置。
docker compose -f deploy/docker-compose.yml run --rm relay init
docker compose -f deploy/docker-compose.yml up -d
```

Compose 将私密配置保存在命名卷中，只在宿主机回环地址映射中继端口。在宿主机按前述方式配置 Nginx 或 Caddy。管理员可在容器内查看位于 `/home/node/.duoship/relay-server.json` 的私密配置。通过密码管理器等安全渠道把桥接令牌传给工作台电脑。

使用 systemd 时，安装 [示例服务单元](../deploy/duoship-relay.service)，按实际安装位置调整 `ExecStart`。创建 `duoship` 系统用户及同名组，并创建归该用户所有、权限为 `0700` 的 `/var/lib/duoship-relay`。运行 `sudo -u duoship env DUOSHIP_HOME=/var/lib/duoship-relay /usr/local/bin/duoship relay init` 初始化账号、密码和桥接令牌。按需在单元中设置挂载路径，然后运行 `sudo systemctl daemon-reload` 和 `sudo systemctl enable --now duoship-relay`。

## 连接工作台

`relay init` 创建权限为 `0600` 的 `~/.duoship/relay-server.json`，默认账号为 `admin`。未提供密码时，命令会在文件中保存一个首次登录用的随机密码。请私下查看文件，将账号和密码存入密码管理器。单独把 `bridgeToken` 传到工作台电脑，写入权限为 `0600` 的 `~/.duoship/relay-client.json`。

```json
{
  "relay": "https://your-server.example.com/duoship/",
  "bridgeToken": "<从 relay-server.json 复制 bridgeToken>"
}
```

在项目目录运行：

```sh
duoship ui --mode relay
```

也可以用 `duoship ui --relay-config [<文件>]` 选择配置文件，或用 `duoship ui --relay https://your-server.example.com/duoship/` 指定中继地址。本机仍可用原有回环地址访问工作台。
在主控机运行 `duoship mode set relay` 后，MCP 和命令行也会使用中继。它们读取默认的 `relay-client.json`，也可以通过环境变量指定中继地址和桥接令牌。

若工作台已经在运行，单独启动桥接：

```sh
duoship bridge start --target http://127.0.0.1:4600
```

将 `--target` 改成实际工作台端口。独立桥接默认连接 `4610`。一个中继同时服务一条桥接，新启动的桥接会替换当前连接。连接中断后，桥接会自动重连。

在浏览器打开 HTTPS 地址并登录，使用完毕后可点「退出登录」。账号拥有完整工作台权限，包括写入工作台电脑的操作。会话在 12 小时后或中继重启时失效。请将凭据文件放在 Git 仓库外，避免把凭据写进 URL。

## 接入验收设备

1. 在中继服务器注册一个唯一的设备 ID，然后重启中继以加载设备列表。

   ```sh
   duoship relay peer add qa-win --tags windows,qa
   duoship relay peer list
   ```

   新令牌在私密配置 `relay-server.json` 的 `peers.qa-win.peerToken` 下。通过密码管理器或私密文件把它传给对应设备。使用 Docker Compose 时，通过 `docker compose -f deploy/docker-compose.yml run --rm relay peer ...` 执行这些命令，然后重启中继服务。

2. 在设备上从私密文件导入令牌，使用与工作台相同的中继地址。初始化会将连接设置写入 `~/.duoship/relay-peer.json`（Unix 权限为 `0600`），并生成启动脚本。验收桌面应用时，请在已登录的桌面会话中启动节点。

   ```sh
   duoship node init --mode relay --relay https://your-server.example.com/duoship/ \
     --peer-id qa-win --peer-token-stdin --project-root /path/to/project < /path/to/private-peer-token
   duoship node start --mode relay --project-root /path/to/project
   ```

3. 打开工作台的「测试设备」。连接成功后，设备会显示在线。按设备 ID 派发任务、拉取 QA 证据和内容产物。断线后节点会自动重连。用同一设备 ID 和令牌启动的新实例会接管连接。

每台设备使用独立令牌。浏览器登录使用账号和密码，工作台电脑使用 `bridgeToken`。使用 `duoship relay peer remove qa-win` 移除设备，或用 `duoship relay peer rotate qa-win` 更换令牌，然后重启中继。轮换后，在设备上重新导入新令牌并重启节点。注册或轮换时也可用 `--token-stdin` 指定令牌。

QA 证据以流式传输，单文件上限 25 MiB。内容产物单文件上限 100 MiB，单次拉取总量上限 256 MiB。根路径和子路径部署共用同一套 HTTP 流式代理设置。

## 更换登录账号或密码

在中继服务器上运行 `relay set-account`，可以更换浏览器登录密码，也可以在升级现有中继时设置账号。用 `--username` 指定账号，省略则沿用原账号。下面的命令从私密文件的第一行读取密码。

```sh
duoship relay set-account --username admin --password-stdin < /path/to/private-password-file
```

使用 Docker Compose 时，运行 `docker compose -f deploy/docker-compose.yml run --rm -T relay set-account --username admin --password-stdin`，同样将私密文件重定向到标准输入。`set-account` 保存带盐的密码哈希，删除配置中的明文密码，并保留桥接令牌和服务端设置。重启中继后生效。如果启动参数或环境变量里也设置了登录信息，请一并更新或移除这些覆盖项。

首次安装也可用 `relay init --username` 和 `--password-stdin` 设置账号和密码。初始化会读取 `DUOSHIP_USERNAME` 和 `DUOSHIP_PASSWORD`，并将提供的密码保存为哈希。两个命令都支持 `--password <pass>`，建议用标准输入，避免密码出现在命令历史或进程列表中。如需同时更换桥接令牌，执行 `duoship relay init --force`，更新工作台的桥接配置，再重启中继和桥接。

## 配置与排查

命令行参数优先于环境变量，随后依次读取私密配置文件和默认值。

- `relay start` 读取 `--username`、`--password` 或 `--password-hash`，以及 `--bridge-token`。对应的环境变量为 `DUOSHIP_USERNAME`、`DUOSHIP_PASSWORD`、`DUOSHIP_PASSWORD_HASH` 和 `DUOSHIP_BRIDGE_TOKEN`。`relay-server.json` 中填写 `username`、`password` 或 `passwordHash`，以及 `bridgeToken`。每个来源只填一种密码形式，中继使用优先级最高的密码设置。
- 账号为 2 至 64 个字符，可用英文字母、数字、`.`、`_`、`@` 和 `-`。密码须使用可打印的 ASCII 字符，去掉首尾空格后至少 12 个字符，总长最多 1024 个字符。密码不能与账号（忽略大小写）或桥接令牌相同。
- 中继还读取 `DUOSHIP_RELAY_HOST`、`DUOSHIP_RELAY_PORT`、`DUOSHIP_BASE_PATH` 和 `DUOSHIP_TRUST_PROXY`。对应的文件字段为 `host`、`port`、`basePath` 和 `trustProxy`。
- 桥接接受 `--relay`、`--bridge-token`、`--target`、`--name`，也读取 `DUOSHIP_RELAY_URL` 和 `DUOSHIP_BRIDGE_TOKEN`。客户端配置接受 `relay`、`bridgeToken`、`target` 和 `name`。优先使用私密配置文件，命令行令牌可能出现在历史记录或进程列表里。
- 打开 `https://your-server.example.com/duoship/healthz`（根路径部署时用 `/healthz`）查看桥接状态。如果显示 `bridgeConnected: false`，确认工作台电脑保持唤醒，并核对桥接的地址、子路径和令牌。如果已连接但界面不实时刷新，检查代理的缓冲和超时。
- API 客户端可向中继挂载路径下的 `POST /auth/login` 发送 JSON `{ "username": "…", "password": "…" }`，保存返回的 `duoship_session` Cookie 并在后续请求中携带。桥接令牌用于 `/_bridge/**`，节点令牌用于对应设备的 `/_peer/<id>/**`。

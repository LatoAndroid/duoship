# 自托管 DuoShip 共享中继工作台

[English](self-hosting.md)

共享中继工作台将项目、任务、时间线和验收证据保存在你的 HTTPS 服务器上。每台加入的电脑都能更新看板、派发和接收任务。设备主动向中继连接，即使所有设备都离线，也可以在电脑或手机浏览器访问看板。

## 1. 启动中继

在服务器和要加入的电脑上安装 DuoShip 与 Node.js 20 或更高版本。

```sh
duoship relay init
duoship relay start --trust-proxy --base-path /duoship --public-url https://your-server.example.com/duoship
```

中继默认监听 `127.0.0.1:4620`。参照 [Nginx](../deploy/nginx.conf.example) 或 [Caddy](../deploy/Caddyfile.example) 配置 HTTPS 反向代理，并保留请求 URI 中的 `/duoship` 前缀。独立域名部署可用根路径并省略 `--base-path`。中继端口仅供本机或反向代理访问。仅当代理覆盖 `X-Forwarded-Host`、`X-Forwarded-Proto` 和 `X-Forwarded-For` 时启用 `--trust-proxy`。Nginx 连接中继时使用 HTTP/1.1，关闭请求和响应缓冲，并为实时事件和媒体文件留出足够的超时时间。

`relay init` 将私密配置 `relay-server.json` 写到 `DUOSHIP_HOME`（默认 `~/.duoship`）。请私下查看生成的登录密码，或用 `--password-stdin` 提供密码。默认账号为 `admin`。备份此私密目录中的 `hub/` 和 `relay-server.json`。无需登录即可访问 `<挂载路径>/healthz`，中继会返回 `{"ok":true,"mode":"hub"}`。

### 使用 Docker 或 systemd

```sh
export DUOSHIP_BASE_PATH=/duoship
docker compose -f deploy/docker-compose.yml run --rm relay init
docker compose -f deploy/docker-compose.yml up -d
```

Compose 将共享工作台和私密配置保存在 `relay-state` 卷中，宿主机端口只绑定回环地址。使用 systemd 时，参照 [示例服务单元](../deploy/duoship-relay.service)。创建专用的 `duoship` 用户及同名组，并让该用户持有私密目录 `/var/lib/duoship-relay`。以该用户配合 `DUOSHIP_HOME=/var/lib/duoship-relay` 初始化后，启用并启动服务。

## 2. 加入每台电脑

打开「测试设备 → 添加设备」，输入唯一的设备 ID，生成邀请。在要加入的电脑上进入项目目录并运行复制的命令，也可加 `--project-root <目录>`。

```sh
duoship join --relay https://your-server.example.com/duoship --code <邀请码>
```

也可以在中继服务器或已加入的电脑上运行 `duoship relay invite qa-win --tags windows,qa`。在服务器上生成邀请时，可以在 `relay-server.json` 中配置 `publicUrl`，或用 `--relay <公开地址>` 指定发给其他设备的地址。邀请默认在 10 分钟后过期，只能用一次。请私下分享。可用 `--code-stdin` 读入邀请码，避免它进入命令历史。

加入后，CLI 会私密保存设备凭据、切换到中继模式，并安装或替换节点启动服务。macOS 和 Windows 在登录时启动节点，Linux 通过 systemd 用户会话启动。可用 `duoship service status`、`restart` 或 `stop` 管理。使用 `--no-service` 时，可手动运行 `duoship node start --mode relay`。执行桌面验收时，请保留已登录的桌面会话。

在工作台查看设备是否在线。离线卡片会显示原因，并在有记录时显示上次在线时间。更换凭据时，为同一个 ID 生成邀请并勾选替换凭据（CLI 用 `--rotate`）。「移除设备」会立刻断开它并撤销凭据。以上操作会保留浏览器登录状态。

## 迁移本地看板

加入后，在项目目录运行以下命令，也可以指定项目路径。

```sh
duoship hub import /path/to/project --project my-project
```

导入会复制活动和归档卡片、时间线、QA 配置与证据、交付产物，并保留本地原件。如果遇到内容不同的同名文件，中继会报告冲突并保留已有项目。默认项目 ID 取自 DuoShip 项目名或目录名。覆盖项目 ID 时，在各台电脑上设置 `DUOSHIP_HUB_PROJECT=my-project`，安装启动服务时也要设置，然后在浏览器中选择同一项目。

Git 工作树保存在各台设备上。共享工作台把差异查看和通过评审后的合入请求发给工作树所属设备。导入会移除交付钩子和自定义执行器中的命令。产物验收后，可在工作台标记为已交付，交付脚本在实际负责交付的设备上运行。

## 登录、自动化和旧版代理

- 浏览器使用会话 Cookie 访问工作台和 `/api/**`。设备凭据可以访问共享的 `/_hub/**`，以及自己的 `/_peer/<id>/**` 隧道。可选的桥接凭据可访问 `/_bridge/**` 和 `/_hub/**`。
- `relay set-account --password-stdin` 会保存带盐的密码哈希。更改登录账号后重启中继。浏览器会话在 12 小时后或中继重启时过期。
- 使用 `relay start --proxy-bridge` 可启用旧版代理。在原工作台电脑上配置私密 `relay-client.json`，填写 `relay`、`bridgeToken` 和 `"proxyMode": true`，使 CLI 与 MCP 继续操作本地看板，再运行 `duoship ui --mode relay`，也可用 `duoship bridge start --target http://127.0.0.1:4600` 接入已运行的工作台。该模式下，看板留在原电脑上，`/healthz` 返回 `bridgeConnected`。

import { randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { getHomeStateDir } from "../core/config.mjs";
import { checkUsername, hashPassword } from "./account.mjs";
import { normalizeBasePath } from "./protocol.mjs";

function isToken(value, minLength) {
  return typeof value === "string" && value.length >= minLength && value.length <= 4096 &&
    /^[\x21-\x7e]+$/.test(value);
}

export function checkBridgeToken(token) {
  if (!isToken(token, 24)) throw new Error("Bridge token must have at least 24 printable ASCII characters without spaces.");
}

export function tokenMatches(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function bearerToken(req) {
  return /^Bearer ([\x21-\x7e]+)$/i.exec(req.headers.authorization || "")?.[1];
}

export function isLoopback(host) {
  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
}

function parseEndpoint(value, label) {
  try {
    if (typeof value !== "string" || /[\\\x00-\x20\x7f]/.test(value)) throw new Error();
    const url = new URL(value);
    const originalPath = /^https?:\/\/[^/?#]+(\/[^?#]*)?$/i.exec(value);
    if (!originalPath || url.username || url.password || !["https:", "http:"].includes(url.protocol)) throw new Error();
    const basePath = normalizeBasePath(originalPath[1]);
    return { url, basePath };
  } catch {
    throw new Error(`Invalid ${label} URL. Include an HTTP(S) origin and, for the relay, an optional base path.`);
  }
}

export function bridgeEndpoints(relay, target) {
  const remote = parseEndpoint(relay, "relay");
  if (remote.url.protocol !== "https:" && !isLoopback(remote.url.hostname)) {
    throw new Error("A remote relay URL must use HTTPS.");
  }
  const local = parseEndpoint(target, "target");
  if (local.url.protocol !== "http:" || !isLoopback(local.url.hostname) || local.basePath) {
    throw new Error("The bridge target must be a loopback HTTP Workbench URL without a path.");
  }
  return { relay: remote.url, basePath: remote.basePath, target: local.url };
}

function loadPrivateConfig(file, required = false) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (error) {
    if (error.code === "ENOENT" && !required) return {};
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077))) {
      throw new Error("Relay config must be a regular private file (chmod 600).");
    }
    try {
      const config = JSON.parse(fs.readFileSync(fd, "utf8"));
      if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error();
      return config;
    } catch {
      throw new Error("Relay config must contain a JSON object.");
    }
  } finally {
    fs.closeSync(fd);
  }
}

function relayServerConfigPath() {
  return path.join(getHomeStateDir(), "relay-server.json");
}

function relayServerSettings({ host, port, basePath, trustProxy }) {
  return { host, port, basePath, trustProxy };
}

function saveRelayConfig(file, config, replace) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try {
    try {
      if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify(config, null, 2) + "\n");
    } finally {
      fs.closeSync(fd);
    }
    if (replace) fs.renameSync(temporary, file);
    else fs.linkSync(temporary, file);
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Error("Relay config already exists. Use relay set-account to change the sign-in or relay init --force to also rotate the bridge token.");
    }
    throw error;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return file;
}

export function initRelayConfig({ username, password, force = false } = {}) {
  const file = relayServerConfigPath();
  const existing = force ? loadPrivateConfig(file) : {};
  username = username ?? process.env.DUOSHIP_USERNAME ?? existing.username ?? "admin";
  password = password ?? process.env.DUOSHIP_PASSWORD;
  checkUsername(username);
  const bridgeToken = randomBytes(32).toString("base64url");
  const credentials = password === undefined
    ? { password: randomBytes(18).toString("base64url") }
    : { passwordHash: hashPassword(password, username, bridgeToken) };
  return saveRelayConfig(file, { ...relayServerSettings(existing), username, ...credentials, bridgeToken }, force);
}

export function setRelayAccount({ username, password } = {}) {
  const file = relayServerConfigPath();
  const existing = loadPrivateConfig(file, true);
  const { bridgeToken } = existing;
  username = username ?? existing.username;
  checkBridgeToken(bridgeToken);
  checkUsername(username);
  if (password === undefined) throw new Error("Provide a password with --password or --password-stdin.");
  const passwordHash = hashPassword(password, username, bridgeToken);
  return saveRelayConfig(file, { ...relayServerSettings(existing), username, passwordHash, bridgeToken }, true);
}

function option(flag, env, config, fallback) {
  return flag ?? process.env[env] ?? config ?? fallback;
}

function booleanOption(value) {
  if ([true, "true", "1"].includes(value)) return true;
  if ([false, "false", "0", ""].includes(value)) return false;
  throw new Error("Use true or false for trust-proxy.");
}

export function relayOptions(flags) {
  const config = loadPrivateConfig(relayServerConfigPath());
  const cliPassword = { password: flags.password, passwordHash: flags["password-hash"] };
  const envPassword = { password: process.env.DUOSHIP_PASSWORD, passwordHash: process.env.DUOSHIP_PASSWORD_HASH };
  const hasPassword = ({ password, passwordHash }) => password !== undefined || passwordHash !== undefined;
  const { password, passwordHash } = [cliPassword, envPassword, config].find(hasPassword) ?? {};
  const host = option(flags.host, "DUOSHIP_RELAY_HOST", config.host, "127.0.0.1");
  const rawPort = option(flags.port, "DUOSHIP_RELAY_PORT", config.port, 4620);
  const port = Number(rawPort);
  if (typeof host !== "string" || (!isIP(host) && !/^[a-zA-Z0-9.-]+$/.test(host))) {
    throw new Error("Invalid relay host.");
  }
  if ((!["string", "number"].includes(typeof rawPort) || !/^\d+$/.test(rawPort)) || port > 65535) {
    throw new Error("Invalid relay port.");
  }
  return {
    host, port,
    basePath: normalizeBasePath(option(flags["base-path"], "DUOSHIP_BASE_PATH", config.basePath, "")),
    username: option(flags.username, "DUOSHIP_USERNAME", config.username),
    password, passwordHash,
    bridgeToken: option(flags["bridge-token"], "DUOSHIP_BRIDGE_TOKEN", config.bridgeToken),
    trustProxy: booleanOption(option(flags["trust-proxy"], "DUOSHIP_TRUST_PROXY", config.trustProxy, false)),
  };
}

export function bridgeOptions(flags, localUi = false) {
  const configFlag = flags["relay-config"];
  if (configFlag !== undefined && configFlag !== true && typeof configFlag !== "string") {
    throw new Error("Pass a single path to --relay-config.");
  }
  const file = typeof configFlag === "string" && configFlag ? path.resolve(configFlag)
    : path.join(getHomeStateDir(), "relay-client.json");
  const config = loadPrivateConfig(file, configFlag !== undefined);
  const relay = option(flags.relay, "DUOSHIP_RELAY_URL", config.relay ?? config.relayUrl);
  const bridgeToken = option(flags["bridge-token"], "DUOSHIP_BRIDGE_TOKEN", config.bridgeToken);
  const target = localUi ? undefined : flags.target ?? config.target;
  const name = localUi ? config.name : flags.name ?? config.name;
  checkBridgeToken(bridgeToken);
  bridgeEndpoints(relay, target ?? "http://127.0.0.1:4610");
  if (name !== undefined && (typeof name !== "string" || name.length > 80 || /[\x00-\x1f\x7f]/.test(name))) {
    throw new Error("Bridge name must be a label of up to 80 characters.");
  }
  return { relay, bridgeToken, target, name };
}

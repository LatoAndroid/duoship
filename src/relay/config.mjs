import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { getHomeStateDir, withDirectoryLock } from "../core/config.mjs";
import { checkUsername, hashPassword, matchesPasswordHash, tokenMatches } from "./account.mjs";
import { isPeerId, normalizeBasePath } from "./protocol.mjs";

export { tokenMatches };

function isToken(value, minLength) {
  return typeof value === "string" && value.length >= minLength && value.length <= 4096 &&
    !/[^\x21-\x7e]/.test(value);
}

export function checkBridgeToken(token) {
  if (!isToken(token, 24)) throw new Error("Bridge token must have at least 24 printable ASCII characters without spaces.");
}

export function checkPeerToken(token) {
  if (!isToken(token, 24)) throw new Error("Peer token must have at least 24 printable ASCII characters without spaces.");
}

function checkPeerId(id) {
  if (!isPeerId(id)) throw new Error("Invalid peer ID. Use up to 64 letters, numbers, dots, underscores or hyphens, starting with a letter or number.");
}

export function validateRelayPeers(peers = {}, bridgeToken, password, passwordHash) {
  if (!peers || typeof peers !== "object" || Array.isArray(peers)) throw new Error("Invalid relay peer registry.");
  const credentials = [bridgeToken, password, passwordHash];
  const registry = new Map(Object.entries(peers).map(([id, entry]) => {
    checkPeerId(id);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Invalid relay peer entry.");
    const { peerToken, tags = [] } = entry;
    checkPeerToken(peerToken);
    if (credentials.some((credential) => tokenMatches(peerToken, credential))) {
      throw new Error("Peer credentials must be distinct from all other relay credentials.");
    }
    if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string" || !tag.trim() || /[\x00-\x1f\x7f]/.test(tag))) {
      throw new Error("Peer tags must be nonempty labels.");
    }
    credentials.push(peerToken);
    return [id, { peerToken, tags }];
  }));
  for (const [id, { tags }] of registry) {
    if ([...credentials, passwordHash].some((secret) => typeof secret === "string" && secret &&
        [id, ...tags].some((label) => label.includes(secret)))) {
      throw new Error("Peer IDs and tags must not include relay credentials.");
    }
  }
  return registry;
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
  const remote = relayEndpoint(relay);
  const local = parseEndpoint(target, "target");
  if (local.url.protocol !== "http:" || !isLoopback(local.url.hostname) || local.basePath) {
    throw new Error("The bridge target must be a loopback HTTP URL without a path.");
  }
  return { relay: remote.url, basePath: remote.basePath, target: local.url };
}

export function relayEndpoint(relay) {
  const remote = parseEndpoint(relay, "relay");
  if (remote.url.protocol !== "https:" && !isLoopback(remote.url.hostname)) {
    throw new Error("A remote relay URL must use HTTPS.");
  }
  return remote;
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
  return withDirectoryLock(path.dirname(file), "relay-server", () => {
    const config = force ? loadPrivateConfig(file) : {};
    username = username ?? process.env.DUOSHIP_USERNAME ?? config.username ?? "admin";
    password = password ?? process.env.DUOSHIP_PASSWORD;
    checkUsername(username);
    const bridgeToken = randomBytes(32).toString("base64url");
    if (password === undefined) {
      password = randomBytes(18).toString("base64url");
      applyRelayAccount(config, { username, password, bridgeToken }, true);
    } else {
      applyRelayAccount(config, { username, password, bridgeToken });
    }
    return saveRelayConfig(file, config, force);
  });
}

export function setRelayAccount({ username, password } = {}) {
  if (password === undefined) throw new Error("Provide a password with --password or --password-stdin.");
  return updateRelayServerConfig((config) => {
    applyRelayAccount(config, { username: username ?? config.username, password, bridgeToken: config.bridgeToken });
  });
}

function applyRelayAccount(config, { username, password, bridgeToken }, keepPlaintext = false) {
  checkBridgeToken(bridgeToken);
  checkUsername(username);
  validateRelayPeers(config.peers, bridgeToken, password, config.passwordHash);
  delete config.password;
  delete config.passwordHash;
  if (keepPlaintext) config.password = password;
  else config.passwordHash = hashPassword(password, username, bridgeToken);
  Object.assign(config, { username, bridgeToken });
}

export function updateRelayServerConfig(edit, file = relayServerConfigPath()) {
  return withDirectoryLock(path.dirname(file), "relay-server", () => {
    const config = loadPrivateConfig(file, true);
    edit(config);
    return saveRelayConfig(file, config, true);
  });
}

export function listRelayPeers() {
  const config = loadPrivateConfig(relayServerConfigPath(), true);
  const peers = validateRelayPeers(config.peers, config.bridgeToken, config.password, config.passwordHash);
  return [...peers].map(([id, { tags }]) => ({ id, tags }));
}

export function editRelayPeer(action, id, { token, tags = [] } = {}) {
  checkPeerId(id);
  return updateRelayServerConfig((config) => {
    if (config.bridgeToken !== undefined) checkBridgeToken(config.bridgeToken);
    const peers = validateRelayPeers(config.peers, config.bridgeToken, config.password, config.passwordHash);
    const existing = peers.get(id);
    if (action === "add" && existing) throw new Error("Peer already exists. Use relay peer rotate to change its token.");
    if (action !== "add" && !existing) throw new Error("Peer is not registered.");
    if (action === "remove") {
      peers.delete(id);
    } else {
      const peerToken = token === undefined ? randomBytes(32).toString("base64url") : token;
      checkPeerToken(peerToken);
      if (existing && tokenMatches(peerToken, existing.peerToken)) throw new Error("Use a different token to rotate this peer.");
      if (config.passwordHash && matchesPasswordHash(peerToken, config.passwordHash)) {
        throw new Error("Peer credentials must be distinct from all other relay credentials.");
      }
      peers.set(id, { peerToken, tags: existing?.tags ?? tags });
    }
    if (peers.size) {
      const next = Object.fromEntries(peers);
      validateRelayPeers(next, config.bridgeToken, config.password, config.passwordHash);
      config.peers = next;
    } else {
      delete config.peers;
    }
  });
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
    peers: config.peers,
    trustProxy: booleanOption(option(flags["trust-proxy"], "DUOSHIP_TRUST_PROXY", config.trustProxy, false)),
    proxyMode: booleanOption(flags["proxy-bridge"] ?? config.proxyMode ?? false),
    configFile: fs.existsSync(relayServerConfigPath()) ? relayServerConfigPath() : undefined,
    publicUrl: flags["public-url"] ?? config.publicUrl,
  };
}

function clientConfigPath(configFlag, defaultFile) {
  if (configFlag !== undefined && configFlag !== true && typeof configFlag !== "string") {
    throw new Error("Pass a single path to --relay-config.");
  }
  return typeof configFlag === "string" && configFlag ? path.resolve(configFlag) : defaultFile;
}

export function bridgeOptions(flags, localUi = false) {
  const configFlag = flags["relay-config"];
  const file = clientConfigPath(configFlag, path.join(getHomeStateDir(), "relay-client.json"));
  const relayOverride = option(flags.relay, "DUOSHIP_RELAY_URL");
  const tokenOverride = option(flags["bridge-token"], "DUOSHIP_BRIDGE_TOKEN");
  const config = loadPrivateConfig(file, configFlag !== undefined ||
    (localUi && relayOverride === undefined && tokenOverride === undefined));
  const relay = relayOverride ?? config.relay ?? config.relayUrl;
  const bridgeToken = tokenOverride ?? config.bridgeToken;
  const target = localUi ? undefined : flags.target ?? config.target;
  const name = localUi ? config.name : flags.name ?? config.name;
  checkBridgeToken(bridgeToken);
  bridgeEndpoints(relay, target ?? "http://127.0.0.1:4610");
  if (name !== undefined && (typeof name !== "string" || name.length > 80 || /[\x00-\x1f\x7f]/.test(name))) {
    throw new Error("Bridge name must be a label of up to 80 characters.");
  }
  return { relay, bridgeToken, target, name, ...(config.proxyMode === true ? { proxyMode: true } : {}) };
}

export function saveJoinedPeer(relay, { peerId, peerToken }) {
  relayEndpoint(relay);
  checkPeerId(peerId);
  checkPeerToken(peerToken);
  return saveRelayConfig(path.join(getHomeStateDir(), "relay-peer.json"), { relay, peerId, peerToken }, true);
}

export function relayPeerOptions(flags = {}, { token, initialize = false } = {}) {
  const configFlag = flags["relay-config"];
  const defaultFile = path.join(getHomeStateDir(), "relay-peer.json");
  const config = loadPrivateConfig(clientConfigPath(configFlag, defaultFile), configFlag !== undefined);
  const relay = option(flags.relay, "DUOSHIP_RELAY_URL", config.relay);
  const peerId = option(flags["peer-id"] ?? flags.name, "DUOSHIP_PEER_ID", config.peerId);
  const peerToken = option(token, "DUOSHIP_PEER_TOKEN", config.peerToken);
  relayEndpoint(relay);
  checkPeerId(peerId);
  checkPeerToken(peerToken);
  const options = { relay, peerId, peerToken };
  if (initialize) saveJoinedPeer(relay, options);
  return options;
}

export function relayCredentials() {
  if (fs.existsSync(path.join(getHomeStateDir(), "relay-peer.json"))) {
    const { relay, peerToken, peerId } = relayPeerOptions();
    return { relay, token: peerToken, peerId };
  }
  return bridgeCredentials();
}

export function bridgeCredentials() {
  const { relay, bridgeToken, proxyMode } = bridgeOptions({}, true);
  return { relay, token: bridgeToken, bridge: true, proxyMode };
}

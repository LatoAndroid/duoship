import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { matchesPasswordHash } from "./account.mjs";
import { tokenMatches, updateRelayServerConfig, validateRelayPeers } from "./config.mjs";
import { isPeerId, RelayRequestError } from "./protocol.mjs";
import { createTunnel } from "./tunnel.mjs";

const hash = (value) => createHash("sha256").update(value).digest();
const timestamp = (value) => new Date(value).toISOString();

export function createDeviceRegistry({ bridgeToken, password, passwordHash, peers, configFile, sendJson, onChange }) {
  const registered = validateRelayPeers(peers, bridgeToken, password, passwordHash);
  const unknown = randomBytes(32).toString("base64url");
  const invites = new Map();
  const revoked = [];
  const secrets = () => [bridgeToken, password, passwordHash, ...[...registered.values()].map((peer) => peer.peerToken)]
    .filter(Boolean);

  function attach(peer, previous) {
    peer.connectedAt = null;
    peer.lastSeenAt = previous?.lastSeenAt ?? null;
    peer.disconnectReason = previous ? "replaced" : "never_connected";
    peer.tunnel = createTunnel({
      sendJson, label: "Peer node",
      offline: (_req, res) => sendJson(res, 503, { error: "Peer node is offline. Start its DuoShip service and retry." }),
      onPresence(event, time) {
        if (event !== "idle_timeout") peer.lastSeenAt = timestamp(time);
        if (event === "heartbeat") return;
        if (event === "connected") peer.connectedAt = timestamp(time);
        peer.disconnectReason = event === "connected" ? null : event;
        onChange();
      },
    });
    return peer;
  }
  for (const peer of registered.values()) attach(peer);

  function assertLabels(peerId, tags) {
    if (!isPeerId(peerId)) throw new RelayRequestError(400, "Invalid device ID.");
    if (!Array.isArray(tags) || tags.length > 32 || tags.some((tag) =>
      typeof tag !== "string" || !tag.trim() || tag.length > 80 || /[\x00-\x1f\x7f]/.test(tag))) {
      throw new RelayRequestError(400, "Tags must be nonempty labels of up to 80 characters.");
    }
    if ([peerId, ...tags].some((label) => secrets().some((secret) => label.includes(secret)))) {
      throw new RelayRequestError(400, "Device labels must be different from relay credentials.");
    }
  }

  function persist(edit) {
    if (!configFile) return;
    updateRelayServerConfig((config) => {
      const entries = new Map(Object.entries(config.peers ?? {}));
      edit(entries);
      if (entries.size) {
        config.peers = Object.fromEntries(entries);
        validateRelayPeers(config.peers, config.bridgeToken, config.password, config.passwordHash);
      } else delete config.peers;
    }, configFile);
  }

  function prune(now) {
    for (const [id, invite] of invites) if (invite.expiresAt <= now) invites.delete(id);
  }

  return {
    get: (id) => registered.get(id),
    authenticate(id, token) {
      const peer = registered.get(id);
      return tokenMatches(token, peer?.peerToken ?? unknown) ? peer : undefined;
    },
    identify(token) {
      let found;
      for (const [id, peer] of registered) if (tokenMatches(token, peer.peerToken)) found = id;
      return found;
    },
    isRevoked(token) {
      if (!token) return false;
      const digest = hash(token);
      let found = false;
      for (const old of revoked) if (timingSafeEqual(digest, old)) found = true;
      return found;
    },
    list() {
      return [...registered].map(([id, { tags, tunnel, connectedAt, lastSeenAt, disconnectReason }]) =>
        ({ id, tags, online: tunnel.connected, connectedAt, lastSeenAt, disconnectReason }));
    },
    invite({ peerId, tags, ttlSec = 600, rotate = false }) {
      const previous = registered.get(peerId);
      tags ??= previous?.tags ?? [];
      assertLabels(peerId, tags);
      if (!Number.isInteger(ttlSec)) throw new RelayRequestError(400, "Invite lifetime must be an integer number of seconds.");
      if (previous && rotate !== true) throw new RelayRequestError(409, "Device already exists. Enable rotation to replace its credential.");
      const now = Date.now();
      prune(now);
      if (invites.size >= 32) throw new RelayRequestError(429, "Too many active invites. Try again after an invite expires.");
      const inviteCode = randomBytes(32).toString("base64url");
      const digest = hash(inviteCode);
      const expiresAt = now + Math.min(1800, Math.max(60, ttlSec)) * 1000;
      invites.set(digest.toString("hex"), { digest, peerId, tags, expiresAt, previous });
      return { peerId, inviteCode, expiresAt: timestamp(expiresAt) };
    },
    redeem(code) {
      prune(Date.now());
      const supplied = hash(typeof code === "string" && /^[\w-]{43}$/.test(code) ? code : "");
      let match;
      for (const invite of invites.values()) if (timingSafeEqual(invite.digest, supplied)) match = invite;
      if (!match) throw new RelayRequestError(401, "Invite is invalid, expired, or already used.");
      invites.delete(match.digest.toString("hex"));
      const { peerId, tags, previous } = match;
      if (registered.get(peerId) !== previous) throw new RelayRequestError(401, "The device changed. Generate a new invite.");
      let peerToken;
      do {
        peerToken = randomBytes(32).toString("base64url");
      } while (secrets().some((secret) => tokenMatches(peerToken, secret)) ||
        (passwordHash && matchesPasswordHash(peerToken, passwordHash)));
      assertLabels(peerId, tags);
      const entry = { peerToken, tags };
      persist((entries) => {
        const saved = entries.get(peerId);
        if ((saved && !tokenMatches(saved.peerToken, previous?.peerToken)) || (!saved && previous)) {
          throw new RelayRequestError(409, "The device registry changed on disk. Reload the relay configuration.");
        }
        entries.set(peerId, entry);
      });
      if (previous) {
        rememberRevoked(previous);
        previous.tunnel.close("replaced");
      }
      registered.set(peerId, attach(entry, previous));
      onChange();
      return { peerId, peerToken, tags };
    },
    remove(id) {
      const peer = registered.get(id);
      if (!peer) throw new RelayRequestError(404, "Device not found.");
      persist((entries) => {
        if (!tokenMatches(entries.get(id)?.peerToken, peer.peerToken)) {
          throw new RelayRequestError(409, "The device registry changed on disk. Reload the relay configuration.");
        }
        entries.delete(id);
      });
      rememberRevoked(peer);
      registered.delete(id);
      peer.tunnel.close();
      for (const [key, invite] of invites) if (invite.peerId === id) invites.delete(key);
      onChange();
      return { deleted: true, id };
    },
    close() {
      for (const peer of registered.values()) peer.tunnel.close();
    },
  };

  function rememberRevoked(peer) {
    if (revoked.length >= 1024) revoked.shift();
    revoked.push(hash(peer.peerToken));
  }
}

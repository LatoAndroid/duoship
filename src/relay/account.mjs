import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const SALT_BYTES = 16;
const KEY_BYTES = 32;

export function checkUsername(username) {
  if (typeof username !== "string" || username.length < 2 || username.length > 64 ||
      /[^a-zA-Z0-9._@-]/.test(username)) {
    throw new Error("Username must be 2 to 64 characters using letters, numbers, dots, underscores, @ or hyphens.");
  }
}

export function hashPassword(password, username, bridgeToken) {
  if (typeof password !== "string" || password.length > 1024 || password.trim().length < 12 ||
      /[^\x20-\x7e]/.test(password)) {
    throw new Error("Password must use printable ASCII, have at least 12 characters after trimming, and be at most 1024 characters.");
  }
  if (tokenMatches(password.toLowerCase(), username.toLowerCase()) || tokenMatches(password, bridgeToken)) {
    throw new Error("Password must be different from the username and bridge token.");
  }
  const salt = randomBytes(SALT_BYTES);
  const key = scryptSync(password, salt, KEY_BYTES);
  return `scrypt$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

function parsePasswordHash(value) {
  const match = typeof value === "string" && /^scrypt\$([\w-]{22})\$([\w-]{43})$/.exec(value);
  if (match && match[0] === value) {
    const [, saltText, keyText] = match;
    const salt = Buffer.from(saltText, "base64url");
    const key = Buffer.from(keyText, "base64url");
    if (salt.length === SALT_BYTES && key.length === KEY_BYTES &&
        salt.toString("base64url") === saltText && key.toString("base64url") === keyText) {
      return { salt, key };
    }
  }
  throw new Error("Password hash must use scrypt with a 16-byte salt and 32-byte key in base64url format.");
}

const usernameDigest = (username) => createHash("sha256").update(username).digest();

export function tokenMatches(actual, expected) {
  if (typeof actual !== "string" || typeof expected !== "string") return false;
  return timingSafeEqual(usernameDigest(actual), usernameDigest(expected));
}

export function matchesPasswordHash(password, passwordHash) {
  const { salt, key } = parsePasswordHash(passwordHash);
  return timingSafeEqual(scryptSync(password, salt, KEY_BYTES), key);
}

export function createAccountVerifier({ username, password, passwordHash, bridgeToken }) {
  checkUsername(username);
  if ((password === undefined) === (passwordHash === undefined)) {
    throw new Error("Provide either a password or a password hash for the relay account.");
  }
  const { salt, key } = parsePasswordHash(passwordHash === undefined
    ? hashPassword(password, username, bridgeToken) : passwordHash);
  const expectedUsername = usernameDigest(username);
  return (submittedUsername, submittedPassword) => {
    // 无论账号是否匹配，每次校验都进行同等成本的 scrypt 运算。
    const passwordMatches = timingSafeEqual(scryptSync(submittedPassword, salt, KEY_BYTES), key);
    const usernameMatches = timingSafeEqual(usernameDigest(submittedUsername), expectedUsername);
    return Boolean(usernameMatches & passwordMatches);
  };
}

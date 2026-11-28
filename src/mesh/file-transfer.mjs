import { Transform } from "node:stream";
import { assertSafeBasename } from "../core/config.mjs";
import { DELIVERABLES_FILE, MAX_CAPTURE_FILE_BYTES, MAX_CAPTURE_TOTAL_BYTES } from "../core/deliverables.mjs";

export const MAX_REMOTE_ARTIFACT_BYTES = 25 * 1024 * 1024;
export const MAX_CAPTURE_MANIFEST_BYTES = 1024 * 1024;

export class FileLimitError extends Error {}

export function captureFiles(manifest) {
  const files = new Map();
  let total = 0;
  for (const item of manifest.items) {
    if (!item.path) continue;
    const name = assertSafeBasename(item.path, "capture filename");
    const previous = files.get(name);
    if (previous && (previous.bytes !== item.bytes || previous.sha256 !== item.sha256)) {
      throw new Error("Conflicting metadata for remote capture file.");
    }
    if (name === DELIVERABLES_FILE || name === "review-verdict.json") throw new Error("Unsafe remote capture filename.");
    if (item.bytes > MAX_CAPTURE_FILE_BYTES) throw new FileLimitError("Capture exceeds file byte limit.");
    if (!previous) total += item.bytes;
    files.set(name, item);
  }
  if (total > MAX_CAPTURE_TOTAL_BYTES) throw new FileLimitError("Capture exceeds total byte limit.");
  return files;
}

export function limitBytes(limit, message) {
  let received = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      received += chunk.length;
      if (received > limit) return done(new FileLimitError(message));
      done(null, chunk);
    },
  });
}

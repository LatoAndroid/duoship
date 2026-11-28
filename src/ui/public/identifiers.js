export const REASONING_EFFORTS = ["", "low", "medium", "high", "xhigh"];
export const MODEL_NAME_RE = /^[a-zA-Z0-9._:/@-]{1,128}$/;
export function validateModelName(model) {
  const s = String(model ?? "").trim();
  if (!s) return "";
  if (!MODEL_NAME_RE.test(s)) {
    throw new Error(`Invalid model identifier "${model}". Allowed characters: letters, digits, . _ : / @ -`);
  }
  return s;
}

export function validateReasoningEffort(effort) {
  const s = String(effort ?? "").trim().toLowerCase();
  if (!REASONING_EFFORTS.includes(s)) {
    throw new Error(`Invalid reasoningEffort "${effort}". Allowed: ${REASONING_EFFORTS.filter(Boolean).join(", ")} (or empty).`);
  }
  return s;
}

export function isPeerId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value) &&
    !/\s/.test(value) && !["self", "local"].includes(value.toLowerCase());
}

import path from "node:path";
import { loadProjectConfig } from "../core/config.mjs";

const SLUG = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function validateHubProject(slug) {
  if (typeof slug !== "string" || !SLUG.test(slug) || /\s/.test(slug)) {
    throw new Error("Invalid Hub project ID. Use up to 64 letters, digits, dots, underscores or hyphens.");
  }
  return slug;
}

export function hubProjectSlug(projectRoot, override = process.env.DUOSHIP_HUB_PROJECT) {
  if (override !== undefined) return validateHubProject(override);
  const name = String(loadProjectConfig(projectRoot).name || path.basename(projectRoot));
  return name.trim().replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[^a-zA-Z0-9]+/, "").slice(0, 64).replace(/\.+$/, "") || "default";
}

export function sanitizeHubConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid project configuration.");
  const { deliveryHooks, adapters, ...config } = raw;
  return config;
}

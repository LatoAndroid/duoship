export function element(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function setText(node, value = "") {
  const text = String(value ?? "");
  if (node.textContent !== text) node.textContent = text;
}

export function button(label, className = "btn btn-secondary") {
  const node = element("button", className, label);
  node.type = "button";
  return node;
}

export function translated(item, key, lang) {
  return (lang === "zh-CN" ? item?.[`${key}Zh`] : item?.[`${key}En`]) || item?.[key] || "";
}

const workbenchBase = new URL("./", import.meta.url);

export function workbenchUrl(pathname) {
  return new URL("." + pathname, workbenchBase);
}

export function artifactUrl(raw, { demo, token, projectId } = {}) {
  if (typeof raw !== "string" || !raw) return "";
  if (demo && /^data:(?:image\/(?:svg\+xml|png|gif|webp|jpeg)|video\/(?:webm|mp4)|audio\/wav)[;,]/i.test(raw)) return raw;
  try {
    const isLocalMedia = (value) => value.startsWith("/api/artifacts/") ||
      /^\/api\/tasks\/[^/]+\/deliverables\/file\//.test(value);
    if (isLocalMedia(raw)) {
      const url = workbenchUrl(raw);
      if (!url.pathname.startsWith(workbenchBase.pathname) ||
          !isLocalMedia(url.pathname.slice(workbenchBase.pathname.length - 1))) return "";
      if (token) url.searchParams.set("token", token);
      if (projectId) url.searchParams.set("project", projectId);
      return url.href;
    }
    if (/^https?:\/\//i.test(raw)) {
      const url = new URL(raw);
      if (!url.username && !url.password) return url.href;
    }
  } catch {
    // 无效地址不显示媒体。
  }
  return "";
}

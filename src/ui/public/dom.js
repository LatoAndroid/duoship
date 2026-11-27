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

export function artifactUrl(raw, { demo, token } = {}) {
  if (typeof raw !== "string" || !raw) return "";
  if (demo && /^data:image\/(?:svg\+xml|png|gif|webp|jpeg)[;,]/i.test(raw)) return raw;
  try {
    const url = new URL(raw, location.href);
    if (raw.startsWith("/api/artifacts/") && url.origin === location.origin && url.pathname.startsWith("/api/artifacts/")) {
      if (token) url.searchParams.set("token", token);
      return url.href;
    }
    if (/^https?:\/\//i.test(raw) && !url.username && !url.password) return url.href;
  } catch {
    // 无效地址不显示媒体。
  }
  return "";
}

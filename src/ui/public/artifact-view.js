import { button, element, setText, translated } from "./dom.js";
import { imageButton } from "./lightbox.js";

export function formatTimecode(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}:${rest}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}

export function createArtifactView(root, { t, lang, isDev, lightbox, mediaUrl, copy }) {
  const heading = element("h3", "section-heading");
  const status = element("p", "artifact-integrity badge-subtle");
  status.setAttribute("role", "status");
  const header = element("div", "artifact-heading");
  header.append(heading, status);
  const content = element("div", "artifact-content");
  root.append(header, content);
  let manifestKey;
  let renderKey;
  let activePlayer;
  let players = new Map();

  function title(item) {
    return translated(item, "title", lang()) || item.id;
  }

  function renderPlayer(item, src, nextPlayers) {
    let player = players.get(item.id);
    if (player?.source !== src) player = null;
    if (!player) {
      const node = element(item.kind, "artifact-player");
      node.controls = true;
      node.preload = "metadata";
      if (item.kind === "video") node.playsInline = true;
      node.src = src;
      player = { node, itemId: item.id, source: src };
      for (const event of ["play", "seeking", "focus", "pointerdown"]) {
        node.addEventListener(event, () => { activePlayer = player; });
      }
    }
    nextPlayers.set(item.id, player);
    const name = title(item);
    player.node.setAttribute("aria-label", name);
    const row = element("div", "artifact-section-title");
    row.append(element("h4", "", name));
    if (item.role) {
      const key = `artifact.role.${item.role}`;
      const label = t(key);
      row.append(element("span", "badge-subtle", label === key ? item.role : label));
    }
    if (Number.isFinite(item.durationSec)) {
      row.append(element("span", "muted tabular", formatTimecode(item.durationSec)));
    }
    const section = element("section", `artifact-section artifact-${item.kind}`);
    section.append(row, player.node);
    if (item.text) section.append(element("p", "artifact-media-description", item.text));
    const error = element("p", "inline-feedback error");
    error.hidden = true;
    error.setAttribute("role", "status");
    player.node.onerror = () => {
      error.hidden = false;
      setText(error, t("artifact.mediaError"));
    };
    section.append(error);
    return section;
  }

  function renderDeck(items) {
    const section = element("section", "artifact-section");
    const header = element("div", "artifact-section-title");
    header.append(element("h4", "", t("artifact.images")));
    const counter = element("span", "muted tabular", `1 / ${items.length}`);
    counter.setAttribute("aria-live", "polite");
    const strip = element("div", "artifact-deck");
    const prev = button("←", "btn btn-secondary btn-xs");
    const next = button("→", "btn btn-secondary btn-xs");
    prev.setAttribute("aria-label", t("gallery.prev"));
    next.setAttribute("aria-label", t("gallery.next"));
    header.append(counter, prev, next);
    const gallery = items.map((item) => ({ src: mediaUrl(item), label: title(item) }));
    let index = 0;
    const thumbs = gallery.map((item, i) => {
      const thumb = imageButton(item, (trigger) => {
        select(i, false);
        lightbox.open(gallery, item, trigger);
      }, t, "artifact-slide");
      thumb.append(element("span", "artifact-slide-label tabular", `${i + 1}. ${item.label}`));
      return thumb;
    });

    function select(i, focus) {
      index = i;
      setText(counter, `${i + 1} / ${thumbs.length}`);
      for (const [position, thumb] of thumbs.entries()) {
        thumb.setAttribute("aria-current", String(position === i));
      }
      if (focus) {
        thumbs[i].scrollIntoView({ block: "nearest", inline: "nearest" });
        thumbs[i].focus({ preventScroll: true });
      }
    }
    const move = (offset) => select((index + offset + thumbs.length) % thumbs.length, true);
    prev.disabled = next.disabled = thumbs.length < 2;
    prev.addEventListener("click", () => move(-1));
    next.addEventListener("click", () => move(1));
    strip.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      move(event.key === "ArrowLeft" ? -1 : 1);
    });
    strip.append(...thumbs);
    select(0, false);
    section.append(header, strip);
    return section;
  }

  function renderCopy(item) {
    const section = element("section", "artifact-section artifact-copy");
    const statusLine = element("p", "inline-feedback");
    statusLine.hidden = true;
    statusLine.setAttribute("role", "status");
    const fields = [
      ["Title", translated(item, "title", lang())], ["Body", item.text], ["Tags", item.tags?.join(" ")],
    ].filter(([, value]) => value);
    const tools = element("div", "action-bar");
    function copyButton(key, value) {
      const label = t(`artifact.copy${key}`);
      const control = button(label, "btn btn-secondary btn-xs");
      control.addEventListener("click", async () => {
        statusLine.hidden = false;
        try {
          await copy(value);
          statusLine.classList.remove("error");
          setText(statusLine, t("toast.copied"));
          setText(control, t("toast.copied"));
          setTimeout(() => setText(control, label), 1500);
        } catch {
          statusLine.classList.add("error");
          setText(statusLine, t("artifact.copyError"));
        }
      });
      return control;
    }
    for (const [key, value] of fields) {
      const row = element("div", "artifact-copy-field");
      row.append(element(key === "Title" ? "h4" : "p", `artifact-copy-${key.toLowerCase()}`, value));
      tools.append(copyButton(key, value));
      section.append(row);
    }
    if (fields.length) {
      tools.append(copyButton("All", fields.map(([, value]) => value).join("\n\n")));
      section.append(tools, statusLine);
    }
    return section;
  }

  return {
    patch(data) {
      setText(heading, t("artifact.title"));
      status.hidden = !isDev() || data?.verified == null;
      setText(status, t(data?.verified ? "artifact.verified" : "artifact.verifyFailed"));
      status.classList.toggle("error", data?.verified === false);
      const digest = data?.manifest?.manifestSha256;
      status.title = digest || "";
      const key = JSON.stringify([digest, lang(), data?.error, Boolean(data)]);
      if (renderKey === key) return;
      renderKey = key;
      if (manifestKey !== digest) {
        players = new Map();
        activePlayer = null;
        manifestKey = digest;
      }
      const items = data?.manifest?.items || [];
      if (!items.length) {
        content.replaceChildren(element("p", "muted", data?.error || t(data ? "artifact.empty" : "artifact.loading")));
        return;
      }
      const images = items.filter((item) => item.kind === "image" && mediaUrl(item));
      const nextPlayers = new Map();
      const sections = [];
      for (const item of items) {
        if (item.kind === "image") {
          if (images.length && item === images[0]) sections.push(renderDeck(images));
        } else if (item.kind === "copy" || item.kind === "markdown") {
          sections.push(renderCopy(item));
        } else {
          const src = mediaUrl(item);
          if (src) sections.push(renderPlayer(item, src, nextPlayers));
        }
      }
      content.replaceChildren(...sections);
      players = nextPlayers;
    },
    hasPlayer() {
      return players.size > 0;
    },
    playbackPosition() {
      const player = activePlayer || players.values().next().value;
      if (!player || !Number.isFinite(player.node.currentTime)) return null;
      return { itemId: player.itemId, timecode: formatTimecode(player.node.currentTime) };
    },
  };
}

import { button, element, setText, translated } from "./dom.js";
import { flowLabel, resolveTaskFlow } from "./flow-state.js";
import { imageButton } from "./lightbox.js";

const ICON = { passed: "✓", failed: "✕", running: "●", info: "–" };

function duration(stage, lang) {
  const start = Date.parse(stage.startedAt);
  const end = stage.status === "running" ? Date.now() : Date.parse(stage.finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "";
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  const [value, unit] = seconds < 60 ? [seconds, "second"]
    : seconds < 3600 ? [Math.floor(seconds / 60), "minute"] : [Math.floor(seconds / 3600), "hour"];
  return new Intl.NumberFormat(lang, { style: "unit", unit, unitDisplay: "narrow" }).format(value);
}

export function patchStepper(list, task, flows, { t, zh, dev, blocked }) {
  const { flow, index: active } = resolveTaskFlow(task, flows);
  list.replaceChildren(...flow.steps.map((definition, i) => {
    const done = i < active || task.status === "shipped";
    const current = i === active && !done;
    const step = element("li", done ? "done" : current ? blocked ? "current blocked" : "current" : "");
    if (current) step.setAttribute("aria-current", "step");
    const mark = element("span", "step-mark", done ? "✓" : String(i + 1));
    mark.setAttribute("aria-hidden", "true");
    const content = element("span", "step-content");
    content.append(element("span", "step-title", flowLabel(definition, "title", zh)));
    if (definition.onFail) {
      const target = flow.steps.find(({ id }) => id === definition.onFail);
      const loop = element("span", "step-loop", "↺");
      loop.title = t("flows.loopBadge").replace("{title}", () => flowLabel(target, "title", zh));
      loop.setAttribute("aria-label", loop.title);
      content.append(loop);
    }
    if (dev && definition.actor) content.append(element("small", "step-actor mono", definition.actor));
    step.append(mark, content);
    return step;
  }));
}

function createStage() {
  const details = element("details", "timeline-stage");
  const header = element("summary", "stage-summary");
  const mark = element("span", "stage-mark");
  const title = element("strong", "stage-title");
  const actor = element("span", "stage-actor");
  const time = element("span", "stage-time tabular");
  const summary = element("span", "stage-conclusion");
  const body = element("div", "stage-body");
  const verdict = element("p", "stage-note stage-verdict");
  const narrative = element("p", "stage-note");
  const events = element("ul", "stage-events");
  const jump = button("", "jump-latest");
  const media = element("div", "stage-media");
  header.append(mark, title, actor, time, summary);
  body.append(verdict, narrative, events, jump, media);
  details.append(header, body);
  jump.hidden = true;
  actor.translate = false;
  events.tabIndex = 0;

  const view = {
    details, mark, title, actor, time, summary, verdict, narrative, events, jump, media,
    eventRows: new Map(), mediaNodes: new Map(), lastSeq: new Map(), pinned: true, manual: false,
  };
  let followTimer;
  const distanceToBottom = () => events.scrollHeight - events.clientHeight - events.scrollTop;
  function syncPinned() {
    if (!details.open || events.hidden) return;
    view.pinned = distanceToBottom() <= 36;
    jump.hidden = view.pinned;
  }
  function stopFollowing() {
    clearTimeout(followTimer);
    followTimer = undefined;
    syncPinned();
  }
  function interruptFollowing() {
    if (followTimer !== undefined) events.scrollTo({ top: events.scrollTop, behavior: "instant" });
    stopFollowing();
  }
  function bottom(smooth = false) {
    if (!details.open || events.hidden) return;
    if (events.scrollHeight <= events.clientHeight + 2 || distanceToBottom() <= 2) {
      stopFollowing();
      return;
    }
    const animate = smooth && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    clearTimeout(followTimer);
    followTimer = animate ? setTimeout(stopFollowing, 500) : undefined;
    events.scrollTo({ top: events.scrollHeight, behavior: animate ? "smooth" : "instant" });
    view.pinned = true;
    jump.hidden = true;
  }
  header.addEventListener("click", () => { view.manual = true; });
  details.addEventListener("toggle", () => {
    if (details.open && view.pinned) bottom();
    else stopFollowing();
  });
  events.addEventListener("scroll", () => {
    if (followTimer === undefined) syncPinned();
  }, { passive: true });
  for (const input of ["wheel", "touchstart", "pointerdown"]) {
    events.addEventListener(input, interruptFollowing, { passive: true });
  }
  events.addEventListener("keydown", (event) => {
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) interruptFollowing();
  });
  events.addEventListener("scrollend", stopFollowing);
  jump.addEventListener("click", () => bottom(true));
  view.bottom = bottom;
  return view;
}

export function createTimelineView(root, { t, lang, formatStep, resolveUrl, openGallery }) {
  const entries = new Map();
  const gallery = element("div", "timeline-previews");
  const galleryTitle = element("h3", "", t("preview.heading"));
  const galleryMedia = element("div", "stage-media");
  const empty = element("p", "muted", t("timeline.empty"));
  gallery.append(galleryTitle, galleryMedia);
  root.append(empty, gallery);
  const previews = new Map();

  function patchMedia(target, nodes, items) {
    const current = new Set();
    for (const item of items) {
      const src = resolveUrl(item.url);
      if (!src || current.has(src)) continue;
      current.add(src);
      const label = translated(item, "label", lang()) || item.name || t("gallery.title");
      const existing = nodes.get(src);
      if (existing) {
        existing.setAttribute("aria-label", item.kind === "video" ? label : `${t("gallery.open")} ${label}`);
        if (item.kind !== "video") {
          existing.dataset.imageLabel = label;
          existing.firstChild.alt = label;
        }
        continue;
      }
      const node = item.kind === "video" ? element("video", "stage-video") : imageButton({ src, label }, openGallery, t);
      if (item.kind === "video") {
        node.src = src;
        node.controls = true;
        node.playsInline = true;
        node.preload = "metadata";
        node.setAttribute("aria-label", label);
      }
      nodes.set(src, node);
      target.append(node);
    }
    for (const [src, node] of nodes) {
      if (current.has(src)) continue;
      node.remove();
      nodes.delete(src);
    }
    target.hidden = !nodes.size;
  }

  return {
    patch({ stages = [], previews: photos = [] } = {}, relabel = false) {
      const active = stages.findLast((stage) => stage.status === "running") || stages.at(-1);
      setText(empty, t("timeline.empty"));
      empty.hidden = stages.length > 0;
      let previous = empty;
      for (const stage of stages) {
        let view = entries.get(stage.id);
        if (!view) {
          view = createStage();
          entries.set(stage.id, view);
          previous.after(view.details);
        } else if (previous.nextElementSibling !== view.details) {
          // 新来源可补入较早的阶段，已有阶段保留节点和展开状态。
          previous.after(view.details);
        }
        previous = view.details;
        const shouldOpen = stage.id === active?.id || (view.details.open && !view.pinned);
        const opening = !view.manual && shouldOpen && !view.details.open;
        if (!view.manual) view.details.open = shouldOpen;
        const label = translated(stage, "title", lang()) || t(`phase.${stage.phase}`);
        const round = stage.round && !/第\s*\d+\s*轮|\bround\s*\d+\b/i.test(label)
          ? t("timeline.round").replace("{round}", stage.round) : "";
        setText(view.title, round ? `${label} · ${round}` : label);
        setText(view.mark, ICON[stage.status] || "–");
        view.details.dataset.status = stage.status;
        view.mark.setAttribute("aria-label", t(`stage.${stage.status}`));
        view.mark.title = t(`stage.${stage.status}`);
        setText(view.actor, [translated(stage, "actor", lang()), stage.model].filter(Boolean).join(" / "));
        view.actor.hidden = !view.actor.textContent;
        setText(view.time, duration(stage, lang()));
        view.time.hidden = !view.time.textContent;
        setText(view.summary, formatStep(translated(stage, "summary", lang())) || t(`stage.summary.${stage.status}`));
        view.summary.title = view.summary.textContent;
        setText(view.verdict, stage.verdict ? t(`review.verdict.${stage.verdict}`) : "");
        view.verdict.hidden = !stage.verdict;
        const narrative = translated(stage, "summary", lang());
        view.narrative.hidden = !narrative || narrative === translated(stage.events?.at(-1), "text", lang());
        setText(view.narrative, formatStep(narrative));
        view.events.setAttribute("aria-label", label);
        setText(view.jump, t("timeline.latest"));

        const fragment = document.createDocumentFragment();
        for (const event of stage.events || []) {
          const source = event.source || "job";
          const key = `${source}:${event.seq}`;
          if (event.seq > (view.lastSeq.get(source) || 0)) {
            const item = element("li", "", formatStep(translated(event, "text", lang())));
            view.eventRows.set(key, item);
            view.lastSeq.set(source, event.seq);
            fragment.append(item);
          } else if (relabel && view.eventRows.has(key)) {
            setText(view.eventRows.get(key), formatStep(translated(event, "text", lang())));
          }
        }
        const added = fragment.childNodes.length > 0;
        view.events.append(fragment);
        view.events.hidden = !view.eventRows.size;
        if (view.details.open && view.pinned && added && !opening) {
          requestAnimationFrame(() => {
            if (view.pinned && view.details.open) view.bottom(true);
          });
        }
        patchMedia(view.media, view.mediaNodes, stage.media || []);
      }
      setText(galleryTitle, t("preview.heading"));
      patchMedia(galleryMedia, previews, photos);
      gallery.hidden = !previews.size;
    },
  };
}

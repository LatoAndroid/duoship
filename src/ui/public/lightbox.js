import { button, element, setText } from "./dom.js";

export function createLightbox(dialog, t) {
  const close = button("✕", "icon-btn");
  const prev = button("←", "btn btn-secondary");
  const next = button("→", "btn btn-secondary");
  const image = element("img");
  const zoom = button("", "lightbox-zoom");
  const caption = element("div", "lightbox-caption");
  const count = element("span", "tabular");
  const controls = element("div", "lightbox-controls");
  const header = element("div", "lightbox-header");
  const viewport = element("div", "lightbox-viewport");
  zoom.append(image);
  viewport.append(zoom);
  controls.append(prev, count, next);
  header.append(caption, controls, close);
  dialog.append(header, viewport);
  count.setAttribute("aria-live", "polite");

  let items = [];
  let index = 0;
  let opener;
  function render() {
    const item = items[index];
    image.src = item.src;
    image.alt = item.label;
    setText(caption, item.label);
    setText(count, `${index + 1} / ${items.length}`);
    dialog.setAttribute("aria-label", t("gallery.title"));
    close.setAttribute("aria-label", t("action.close"));
    prev.setAttribute("aria-label", t("gallery.prev"));
    next.setAttribute("aria-label", t("gallery.next"));
    prev.disabled = next.disabled = items.length < 2;
    zoom.classList.remove("zoomed");
    zoom.setAttribute("aria-pressed", "false");
    zoom.setAttribute("aria-label", t("gallery.zoom"));
    viewport.scrollTo(0, 0);
  }

  function move(offset) {
    index = (index + offset + items.length) % items.length;
    render();
  }

  prev.addEventListener("click", () => move(-1));
  next.addEventListener("click", () => move(1));
  close.addEventListener("click", () => dialog.close());
  zoom.addEventListener("click", () => {
    const enlarged = zoom.classList.toggle("zoomed");
    zoom.setAttribute("aria-pressed", String(enlarged));
    zoom.setAttribute("aria-label", t(enlarged ? "gallery.zoomOut" : "gallery.zoom"));
    if (!enlarged) viewport.scrollTo(0, 0);
  });
  dialog.addEventListener("keydown", (event) => {
    if (items.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      move(event.key === "ArrowLeft" ? -1 : 1);
    }
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = null;
  });

  return {
    open(gallery, current, trigger) {
      items = gallery;
      index = Math.max(0, gallery.indexOf(current));
      if (!items.length) return;
      render();
      if (!dialog.open) {
        opener = trigger;
        dialog.showModal();
      }
      close.focus();
    },
  };
}

export function imageButton(item, openGallery, t, className = "media-thumb") {
  const trigger = button("", className);
  trigger.setAttribute("aria-label", `${t("gallery.open")} ${item.label}`.trim());
  trigger.dataset.fullImage = item.src;
  trigger.dataset.imageLabel = item.label;
  trigger.addEventListener("click", () => openGallery(trigger));
  const img = element("img");
  img.src = item.src;
  img.alt = item.label;
  img.width = 320;
  img.height = 200;
  img.loading = "lazy";
  trigger.append(img);
  return trigger;
}

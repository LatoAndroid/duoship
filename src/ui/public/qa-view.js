import { button, element, setText, translated } from "./dom.js";
import { imageButton } from "./lightbox.js";

export function createQaView(root, { t, lang, resolveUrl, openGallery }) {
  let data;
  let lastKey;
  let targetId;
  let caseId;
  let compareValue = 50;
  const title = element("h3");
  const pills = element("div", "qa-device-pills");
  const body = element("div", "qa-evidence-body");
  root.append(title, pills, body);

  function source(cell, item) {
    return resolveUrl(item.directUrl ? item.path : `${cell.artifactBaseUrl}/${encodeURIComponent(item.path)}`);
  }

  function compare(cell, shot) {
    const before = resolveUrl(cell.baselineUrl);
    const after = source(cell, shot);
    if (!before || !after) return null;
    const wrapper = element("section", "qa-section");
    const label = element("div", "compare-labels");
    label.append(element("span", "", t("compare.before")), element("span", "", t("compare.after")));
    const stage = element("div", "compare-stage workbench-compare");
    const actual = imageButton({ src: after, label: t("compare.after") }, openGallery, t, "compare-image");
    const baseline = imageButton({ src: before, label: t("compare.before") }, openGallery, t, "compare-image compare-before");
    const divider = element("div", "compare-divider");
    const range = element("input", "compare-range");
    Object.assign(range, { type: "range", name: "before-after", min: 0, max: 100, value: compareValue });
    range.setAttribute("aria-label", t("compare.slider"));
    function position() {
      compareValue = Number(range.value);
      stage.style.setProperty("--compare-position", `${compareValue}%`);
      range.setAttribute("aria-valuetext", t("compare.value").replace("{value}", range.value));
    }
    position();
    range.addEventListener("input", position);
    stage.append(actual, baseline, divider, range);
    wrapper.append(element("h4", "", t("compare.title")), label, stage);
    return wrapper;
  }

  function evidence(cell) {
    const media = element("div", "qa-media");
    for (const item of [...(cell.screenshots || []), ...(cell.gifs || [])]) {
      if (item.missing) continue;
      const src = source(cell, item);
      if (!src) continue;
      const label = translated(item, "label", lang()) || t("gallery.title");
      const card = element("figure", "qa-media-card");
      if (/\.(?:mp4|webm)(?:[?#]|$)/i.test(item.path)) {
        const video = element("video");
        Object.assign(video, { src, controls: true, playsInline: true, preload: "metadata" });
        video.setAttribute("aria-label", label);
        card.append(video);
      } else {
        card.append(imageButton({ src, label }, openGallery, t));
      }
      card.append(element("figcaption", "", label));
      media.append(card);
    }
    return media;
  }

  function renderBody() {
    const cases = (data?.cases || []).filter(({ id }) => data.cells?.[id]?.[targetId]);
    caseId = cases.some(({ id }) => id === caseId) ? caseId
      : cases.find(({ id }) => ["fail", "blocked"].includes(data.cells[id][targetId].status))?.id || cases[0]?.id;
    body.replaceChildren();
    if (!caseId) {
      body.append(element("p", "muted", t("qa.empty")));
      return;
    }
    const cell = data.cells[caseId][targetId];
    if (cases.length > 1) {
      const label = element("label", "field", t("qa.case"));
      const select = element("select", "select");
      select.name = "qa-case";
      for (const item of cases) {
        const option = element("option", "", `${translated(item, "title", lang())} · ${t(`qa.status.${data.cells[item.id][targetId].status}`)}`);
        option.value = item.id;
        select.append(option);
      }
      select.value = caseId;
      select.addEventListener("change", () => {
        caseId = select.value;
        compareValue = 50;
        renderBody();
        body.querySelector("select")?.focus();
      });
      label.append(select);
      body.append(label);
    } else {
      body.append(element("h4", "", translated(cell, "title", lang())));
    }
    const outcome = element("p", "qa-outcome", t(`qa.status.${cell.status}`));
    outcome.dataset.status = cell.status;
    const duration = Number(cell.durationMs);
    if (Number.isFinite(duration) && duration > 0) {
      outcome.append(element("span", "muted tabular",
        new Intl.NumberFormat(lang(), { style: "unit", unit: "second", maximumFractionDigits: 1 }).format(duration / 1000)));
    }
    body.append(outcome);
    const summary = translated(cell, "plainStatus", lang());
    if (summary) body.append(element("p", "muted", summary));
    const shot = cell.screenshots?.find((item) => !item.missing);
    const comparison = shot && compare(cell, shot);
    if (comparison) body.append(comparison);
    const media = evidence(cell);
    if (media.children.length) body.append(element("h4", "", t("qa.media")), media);
    if (cell.assertions?.length) {
      const list = element("ul", "assertion-list");
      for (const assertion of cell.assertions) list.append(element("li", "", String(assertion)));
      const checks = element("details", "qa-checks");
      checks.append(element("summary", "", t("qa.assertions")), list);
      body.append(checks);
    }
    if (cell.error || cell.logExcerpt) {
      const errors = element("details", "qa-checks");
      errors.open = cell.status === "fail" || cell.status === "blocked";
      errors.append(element("summary", "", t("qa.errorLog")), element("pre", "code-block", [cell.error, cell.logExcerpt].filter(Boolean).join("\n")));
      body.append(errors);
    }
  }

  return {
    patch(qa) {
      const key = JSON.stringify([lang(), qa]);
      if (key === lastKey) return;
      lastKey = key;
      data = qa;
      setText(title, t("phase.qa"));
      const targets = qa?.targets || [];
      if (!targets.some(({ id }) => id === targetId)) {
        targetId = targets.find((target) => ["fail", "blocked"].includes(target.status))?.id || targets[0]?.id;
      }
      pills.replaceChildren();
      pills.setAttribute("aria-label", t("qa.devices"));
      pills.setAttribute("role", "group");
      for (const target of targets) {
        const pill = button(`${translated(target, "label", lang())} · ${t(`qa.status.${target.status}`)}`, "qa-device-pill");
        pill.dataset.status = target.status;
        pill.setAttribute("aria-pressed", String(target.id === targetId));
        pill.addEventListener("click", () => {
          if (targetId === target.id) return;
          targetId = target.id;
          compareValue = 50;
          for (const node of pills.children) node.setAttribute("aria-pressed", String(node === pill));
          renderBody();
        });
        pills.append(pill);
      }
      renderBody();
    },
  };
}

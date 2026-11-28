import { button, element, setText } from "./dom.js";

export function createProjectSwitcher({ $, t, select, add, read, isHub = () => false }) {
  const trigger = $("project-switcher");
  const popover = $("project-options");
  const list = $("project-options-list");
  const dialog = $("project-add-modal");
  const form = $("project-add-form");
  const error = $("project-add-error");
  const addButton = $("btn-add-project");
  let registry;
  let rendered;
  let busy = false;

  function render(value = registry) {
    registry = value;
    if (!registry) return;
    const projects = registry.projects;
    const active = projects.find(({ id }) => id === registry.activeId);
    setText($("project-subtitle"), active?.name || t("projects.switch"));
    trigger.setAttribute("aria-label", [t("projects.switch"), active?.name].filter(Boolean).join(" · "));
    const key = JSON.stringify([projects.map(({ id, name, path }) => [id, name, path]), registry.activeId, busy]);
    if (key === rendered) return;
    rendered = key;
    const focused = document.activeElement?.dataset.projectId;
    list.replaceChildren(...projects.map((project) => {
      const current = project.id === registry.activeId;
      const option = button("", "project-option");
      const name = element("span", "project-option-name", project.name);
      name.translate = false;
      option.append(name, element("span", "project-option-mark", current ? "✓" : ""));
      option.lastElementChild.setAttribute("aria-hidden", "true");
      option.dataset.projectId = project.id;
      if (project.path) option.title = project.path;
      if (current) option.setAttribute("aria-current", "true");
      option.disabled = busy;
      option.addEventListener("click", async () => {
        if (current) return popover.hidePopover();
        busy = true;
        // 只锁定交互，保留列表和当前项目，直到新看板的数据已返回。
        list.inert = true;
        addButton.disabled = true;
        try {
          await select(project.id);
          popover.hidePopover();
          trigger.focus();
        } catch (err) {
          showError($("project-switch-error"), err.message);
        } finally {
          busy = false;
          list.inert = false;
          addButton.disabled = false;
          render();
        }
      });
      return option;
    }));
    if (focused && popover.matches(":popover-open")) {
      [...list.children].find((node) => node.dataset.projectId === focused)?.focus();
    }
  }

  function showError(node, message = "") {
    setText(node, message);
    node.hidden = !message;
  }

  popover.addEventListener("toggle", async (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    showError($("project-switch-error"));
    // 锚定实际按钮位置，兼容顶栏换行。
    const bounds = trigger.getBoundingClientRect();
    popover.style.setProperty("--project-left", `${bounds.left}px`);
    popover.style.setProperty("--project-top", `${bounds.bottom + 7}px`);
    try {
      render(await read());
    } catch (err) {
      showError($("project-switch-error"), err.message);
    }
  });
  addButton.addEventListener("click", () => {
    popover.hidePopover();
    form.reset();
    const hub = isHub();
    setText($("project-add-title"), t(hub ? "projects.hubTitle" : "projects.addTitle"));
    setText($("project-path-label"), t(hub ? "projects.hubId" : "projects.folder"));
    form.elements.path.placeholder = t(hub ? "projects.hubPlaceholder" : "projects.folderPlaceholder");
    $("project-auto-init").hidden = hub;
    showError(error);
    dialog.showModal();
    form.elements.path.focus({ preventScroll: true });
  });
  $("btn-close-project-add").addEventListener("click", () => dialog.close());
  $("btn-cancel-project-add").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => trigger.focus());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    showError(error);
    try {
      await add({
        path: String(data.get("path") || "").trim(),
        name: String(data.get("name") || "").trim(),
        autoInit: !isHub() && data.has("autoInit"),
        activate: true,
      });
      dialog.close();
    } catch (err) {
      showError(error, err.message);
      form.elements.path.focus({ preventScroll: true });
    } finally {
      submit.disabled = false;
    }
  });
  return { render };
}

import { button, element, setText } from "./dom.js";
import { validateFlowDefinition, MAX_CUSTOM_FLOWS, MAX_FLOW_STEPS } from "./flow-schema.js";
import { flowChain, flowLabel, FLOW_PHASE_BY_KIND } from "./flow-state.js";
import { REASONING_EFFORTS } from "./identifiers.js";

const ACTORS = ["antigravity", "codex", "claude", "opencode", "antigravity-subagent", "custom"];

function nextId(prefix, used, limit = 48) {
  let id = prefix;
  for (let i = 2; used.has(id); i++) {
    const suffix = `-${i}`;
    id = prefix.slice(0, limit - suffix.length) + suffix;
  }
  return id;
}

export function duplicateFlow(flow, flows) {
  const copy = structuredClone(flow);
  delete copy.builtin;
  copy.id = nextId(`${flow.id.slice(0, 43)}-copy`, new Set(flows.map(({ id }) => id)));
  return copy;
}

export function readFlowDraft(raw) {
  let draft;
  try {
    draft = JSON.parse(raw);
  } catch {
    throw new Error("flows.invalidJson");
  }
  const object = (value) => value && typeof value === "object" && !Array.isArray(value);
  if (!object(draft) || !Array.isArray(draft.steps) || !draft.steps.every(object)) {
    throw new Error("flows.invalidShape");
  }
  if (draft.steps.length > MAX_FLOW_STEPS) throw new Error("flows.tooManySteps");
  return draft;
}

export function createFlowEditor({ state, $, t, isZh, apiJson, loadState, renderAll, showToast }) {
  const modal = $("flow-editor-modal");
  const form = $("flow-editor-form");
  const visual = $("flow-visual-editor");
  const json = $("flow-json-editor");
  const error = $("flow-editor-error");
  const deletion = $("flow-delete-modal");
  const deleteError = $("flow-delete-error");
  let draft, mode, editingId, deleting, peerIds = [];
  let draftJson;
  let failureTargets;
  const suspendedLoops = new WeakMap();
  let saving = false;
  let rendered;

  function showError(node, message = "") {
    setText(node, message);
    node.hidden = !message;
  }

  function render() {
    const revision = JSON.stringify([isZh(), state.flows]);
    if (revision === rendered) return;
    rendered = revision;
    for (const [container, builtin] of [[$("flows-custom"), false], [$("flows-builtins"), true]]) {
      const flows = state.flows.filter((flow) => Boolean(flow.builtin) === builtin);
      container.replaceChildren(...flows.map((flow) => {
        const item = element("article", "flow-row");
        const detail = element("div", "flow-row-detail");
        const title = element("h3", "", flowLabel(flow, "name", isZh()));
        const description = flowLabel(flow, "description", isZh());
        detail.append(title);
        if (description) detail.append(element("p", "muted", description));
        detail.append(element("p", "flow-chain", flowChain(flow, isZh())));
        const actions = element("div", "flow-row-actions");
        const edit = button(t(builtin ? "flows.duplicate" : "flows.edit"));
        edit.addEventListener("click", () => open(builtin ? duplicateFlow(flow, state.flows) : structuredClone(flow),
          builtin ? "flows.copyTitle" : "flows.editTitle", builtin ? "" : flow.id));
        actions.append(edit);
        if (!builtin) {
          const remove = button(t("flows.delete"), "btn btn-ghost");
          remove.addEventListener("click", () => {
            deleting = flow;
            showError(deleteError);
            setText($("flow-delete-description"), t("flows.deleteDescription").replace("{name}", () => flowLabel(flow, "name", isZh())));
            deletion.showModal();
          });
          actions.append(remove);
        }
        item.append(detail, actions);
        return item;
      }));
      if (!flows.length && !builtin) container.append(element("p", "muted flow-empty", t("flows.empty")));
    }
  }

  function writeJson() {
    draftJson = json.value = JSON.stringify(draft, null, 2);
  }

  function setDraft(value) {
    draft = value;
    failureTargets = new WeakMap();
    const earlierById = new Map();
    for (const step of draft.steps) {
      const target = earlierById.get(step.onFail);
      if (target) failureTargets.set(step, target);
      if (typeof step.id === "string" && step.id && !earlierById.has(step.id)) earlierById.set(step.id, step);
    }
  }

  function syncFailureLinks() {
    const earlier = new Set();
    for (const step of draft.steps) {
      const target = failureTargets.get(step);
      if (target && !earlier.has(target)) {
        failureTargets.delete(step);
        suspendedLoops.delete(step);
        delete step.onFail;
        delete step.maxLoops;
      } else if (target && !target.id) {
        // 清空 ID 时暂存回跳次数，重填后恢复同一条链接。
        delete step.onFail;
        if (Object.hasOwn(step, "maxLoops")) suspendedLoops.set(step, step.maxLoops);
        delete step.maxLoops;
      } else if (target) {
        step.onFail = target.id;
        if (suspendedLoops.has(step)) {
          step.maxLoops = suspendedLoops.get(step);
          suspendedLoops.delete(step);
        }
      }
      earlier.add(step);
    }
  }

  function primitive(value) {
    return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
  }

  function field(object, key, label, settings = {}) {
    const wrap = element("label", "field");
    const input = element(settings.options ? "select" : settings.multiline ? "textarea" : "input",
      settings.options ? "select" : settings.multiline ? "textarea" : "input");
    input.name = key;
    if (settings.options) {
      input.replaceChildren(...settings.options.map(([value, text]) => new Option(text, value)));
      const value = primitive(object[key]);
      if (value && !settings.options.some(([id]) => id === value)) input.add(new Option(value, value));
    } else if (settings.multiline) input.rows = 2;
    else input.type = settings.type || "text";
    if (settings.limit) input.maxLength = settings.limit;
    if (settings.type === "number") Object.assign(input, { min: 1, max: 5, step: 1 });
    if (settings.readOnly) input.readOnly = true;
    if (settings.list) input.setAttribute("list", settings.list);
    input.value = primitive(object[key] ?? settings.fallback);
    if (settings.selectedIndex !== undefined) input.selectedIndex = settings.selectedIndex;
    input.addEventListener("input", () => {
      const value = settings.type === "number" ? input.valueAsNumber : input.value;
      if ((input.value === "" && !settings.required) || Number.isNaN(value)) delete object[key];
      else object[key] = value;
      settings.changed?.(object[key], input);
      if (!error.hidden) showError(error);
      writeJson();
    });
    if (settings.refresh) input.addEventListener("change", () => renderVisual({ step: settings.step, key }));
    wrap.append(element("span", "", t(label)), input);
    if (settings.hint) wrap.append(element("small", "muted", t(settings.hint)));
    return wrap;
  }

  function setSuggestions(id, values) {
    const list = visual.querySelector(`#${id}`);
    list?.replaceChildren(...values.map(([id, label]) => new Option(label, id)));
  }

  function renderTargets() {
    setSuggestions("flow-target-options", [
      ...["any", "local", "auto"].map((target) => [target, t(`flows.target.${target}`)]),
      ...peerIds.map((id) => [id, id]),
    ]);
  }

  function renderVisual(focus) {
    const type = [["code", t("field.taskKindCode")], ["artifact", t("field.taskKindArtifact")]];
    const metadata = element("div", "flow-fields");
    metadata.append(
      field(draft, "id", "flows.id", { required: true, limit: 48, readOnly: !!editingId }),
      field(draft, "taskKind", "field.taskKind", { options: type, fallback: "code" }),
      field(draft, "name", "flows.name", { required: true, limit: 80 }),
      field(draft, "nameZh", "flows.nameZh", { limit: 80 }),
      field(draft, "description", "flows.description", { limit: 240 }),
      field(draft, "descriptionZh", "flows.descriptionZh", { limit: 240 }),
    );
    const actors = element("datalist");
    actors.id = "flow-actor-options";
    const targets = element("datalist");
    targets.id = "flow-target-options";
    const heading = element("h3", "", t("flows.steps"));
    const steps = element("ol", "flow-builder");
    const optional = (options) => [["", t("flows.default")], ...options];
    draft.steps.forEach((step, index) => {
      const row = element("li", "flow-builder-step");
      const header = element("div", "flow-builder-header");
      const title = element("h4", "", t("flows.step").replace("{index}", index + 1));
      const actions = element("div", "flow-row-actions");
      for (const [key, offset, disabled] of [
        ["moveUp", -1, index === 0], ["moveDown", 1, index === draft.steps.length - 1], ["removeStep", 0, draft.steps.length === 1],
      ]) {
        const control = button(t(`flows.${key}`), "btn btn-ghost btn-sm");
        control.disabled = disabled;
        control.dataset.stepAction = key;
        control.addEventListener("click", () => {
          if (offset) {
            const other = index + offset;
            [draft.steps[index], draft.steps[other]] = [draft.steps[other], draft.steps[index]];
          } else {
            draft.steps.splice(index, 1);
          }
          syncFailureLinks();
          writeJson();
          renderVisual({ step, action: key });
        });
        actions.append(control);
      }
      header.append(title, actions);
      const values = element("div", "flow-fields");
      const earlierSteps = draft.steps.slice(0, index).filter((earlier) => typeof earlier.id === "string" && earlier.id);
      const targetIndex = earlierSteps.indexOf(failureTargets.get(step));
      values.append(
        field(step, "id", "flows.stepId", { required: true, limit: 32, refresh: true, step, changed: syncFailureLinks }),
        field(step, "kind", "flows.kind", { options: Object.keys(FLOW_PHASE_BY_KIND)
          .map((kind) => [kind, t(`flows.kind.${kind}`)]), refresh: true, step, changed() {
          if (step.kind !== "human_gate") delete step.action;
          delete step.phase;
        } }),
        field(step, "title", "flows.stepTitle", { required: true, limit: 80 }),
        field(step, "titleZh", "flows.stepTitleZh", { limit: 80 }),
        field(step, "actor", "flows.actor", { list: actors.id, limit: 48 }),
        field(step, "target", "flows.target", { list: targets.id, hint: "flows.target.hint" }),
        field(step, "onFail", "flows.onFail", { options: [["", t("flows.none")],
          ...earlierSteps.map((earlier) => [earlier.id, primitive(flowLabel(earlier, "title", isZh())) || earlier.id])],
          selectedIndex: targetIndex < 0 ? undefined : targetIndex + 1,
          refresh: true, step, changed(value, input) {
            const target = earlierSteps[input.selectedIndex - 1];
            if (target) {
              failureTargets.set(step, target);
              syncFailureLinks();
            } else {
              failureTargets.delete(step);
              suspendedLoops.delete(step);
              if (!value) delete step.maxLoops;
            }
          } }),
      );
      if (step.onFail) values.append(field(step, "maxLoops", "flows.maxLoops", { type: "number", fallback: 2 }));
      if (step.kind === "human_gate") values.append(field(step, "action", "flows.action", {
        options: optional(["approve", "git_land", "artifact_deliver"].map((action) => [action, t(`flows.action.${action}`)])),
      }));
      const details = element("details", "flow-step-settings");
      const settings = element("div", "flow-fields");
      settings.append(
        field(step, "phase", "flows.phase", { options: optional(["plan", "coding", "review", "qa", "land"]
          .map((phase) => [phase, t(`step.${phase}`)])) }),
        field(step, "sandbox", "flows.sandbox", { options: optional(["read-only", "workspace-write", "danger-full-access"]
          .map((sandbox) => [sandbox, sandbox])) }),
        field(step, "model", "flows.model", { limit: 128 }),
        field(step, "reasoningEffort", "flows.effort", { options: optional(REASONING_EFFORTS.filter(Boolean)
          .map((effort) => [effort, effort])) }),
        field(step, "instructions", "flows.instructions", { multiline: true, limit: 2000 }),
        field(step, "instructionsZh", "flows.instructionsZh", { multiline: true, limit: 2000 }),
        field(step, "allowChallenge", "flows.challenge", { options: optional([["true", t("flows.yes")], ["false", t("flows.no")]]),
          changed(value) { if (value !== undefined) step.allowChallenge = value === "true"; } }),
      );
      details.append(element("summary", "", t("flows.advanced")), settings);
      row.append(header, values, details);
      steps.append(row);
    });
    const add = button(t("flows.addStep"));
    add.id = "btn-add-flow-step";
    add.disabled = draft.steps.length >= MAX_FLOW_STEPS;
    add.addEventListener("click", () => {
      const id = nextId("step", new Set(draft.steps.map((step) => step.id)), 32);
      const step = { id, title: "", kind: "agent" };
      draft.steps.push(step);
      writeJson();
      renderVisual({ step, key: "title" });
    });
    visual.replaceChildren(metadata, actors, targets, heading, steps, add);
    setSuggestions(actors.id, ACTORS.map((actor) => [actor, actor]));
    renderTargets();
    if (focus) {
      const row = steps.children[[...draft.steps].indexOf(focus.step)];
      const input = focus.key ? [...(row?.querySelectorAll("input, select, textarea") || [])]
        .find(({ name }) => name === focus.key) : row?.querySelector(`[data-step-action="${focus.action}"]:not(:disabled)`);
      (input || row?.querySelector("input") || add).focus();
    }
  }

  function readJson() {
    if (json.value === draftJson) return true;
    try {
      setDraft(readFlowDraft(json.value));
      draftJson = json.value;
      return true;
    } catch (problem) {
      showError(error, t(problem.message));
      return false;
    }
  }

  function changeMode(next) {
    if (next === mode) return;
    if (mode === "json" && !readJson()) return;
    mode = next;
    for (const control of form.querySelectorAll("[data-flow-mode]")) {
      control.setAttribute("aria-pressed", String(control.dataset.flowMode === mode));
    }
    visual.hidden = mode !== "visual";
    $("flow-json-panel").hidden = mode !== "json";
    if (mode === "visual") renderVisual();
    else writeJson();
    showError(error);
  }

  function updatePeers(data) {
    peerIds = (data?.nodes || []).filter(({ online, self }) => online && !self).map(({ id }) => id);
    renderTargets();
  }

  function open(raw, title, id = "") {
    setDraft(raw);
    editingId = id;
    mode = undefined;
    setText($("flow-editor-title"), t(title));
    changeMode("visual");
    writeJson();
    showError(error);
    modal.showModal();
    updatePeers(state.nodes);
    if (!state.demoMode) {
      const currentProject = state.projectId;
      void apiJson("/api/nodes").then((data) => {
        if (modal.open && state.projectId === currentProject) updatePeers(data);
      }).catch(() => {});
    }
  }

  $("btn-new-flow").addEventListener("click", () => open({
    id: "", name: "", taskKind: "code", steps: [{ id: "step", title: "", kind: "agent" }],
  }, "flows.newTitle"));
  for (const control of form.querySelectorAll("[data-flow-mode]")) {
    control.addEventListener("click", () => changeMode(control.dataset.flowMode));
  }
  json.addEventListener("input", () => {
    if (!readJson()) return;
    try {
      validateFlowDefinition(draft);
      showError(error);
    } catch (problem) {
      showError(error, isZh() && problem.messageZh ? problem.messageZh : problem.message);
    }
  });
  for (const id of ["btn-close-flow-editor", "btn-cancel-flow"]) {
    $(id).addEventListener("click", () => { if (!saving) modal.close(); });
  }
  modal.addEventListener("cancel", (event) => { if (saving) event.preventDefault(); });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saving || (mode === "json" && !readJson())) return;
    saving = true;
    $("btn-save-flow").disabled = true;
    try {
      if (editingId && editingId !== draft.id) throw new Error(t("flows.fixedId"));
      const value = validateFlowDefinition(draft);
      if (state.demoMode) {
        const flows = state.flows;
        if (!editingId && flows.some(({ id }) => id === value.id)) throw new Error(t("flows.duplicateId"));
        if (!editingId && flows.filter((flow) => !flow.builtin).length >= MAX_CUSTOM_FLOWS) throw new Error(t("flows.limit"));
        state.flows = state.demoBundle.flows = [...flows.filter(({ id }) => id !== editingId), value];
      } else {
        await apiJson(editingId ? `/api/flows/${encodeURIComponent(editingId)}` : "/api/flows", {
          method: editingId ? "PUT" : "POST", body: JSON.stringify(value),
        });
      }
      modal.close();
      if (state.demoMode) renderAll();
      else await loadState();
      showToast(t("flows.saved"));
    } catch (problem) {
      showError(error, isZh() && problem.messageZh ? problem.messageZh : problem.message);
    } finally {
      saving = false;
      $("btn-save-flow").disabled = false;
    }
  });

  $("btn-cancel-flow-delete").addEventListener("click", () => deletion.close());
  $("flow-delete-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const control = $("btn-confirm-flow-delete");
    if (control.disabled || !deleting) return;
    control.disabled = true;
    try {
      if (state.demoMode) state.flows = state.demoBundle.flows = state.flows.filter(({ id }) => id !== deleting.id);
      else await apiJson(`/api/flows/${encodeURIComponent(deleting.id)}`, { method: "DELETE" });
      deletion.close();
      if (state.demoMode) renderAll();
      else await loadState();
      showToast(t("flows.deleted"));
    } catch (problem) {
      showError(deleteError, problem.message);
    } finally {
      control.disabled = false;
    }
  });
  return { render, close() { modal.close(); deletion.close(); } };
}

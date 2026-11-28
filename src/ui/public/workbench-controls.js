const EFFORT_CHOICES = ["", "medium", "high", "xhigh"];
const QA_EFFORT_CHOICES = ["", "low", "medium", "high", "xhigh"];
const ROLE_ADAPTER_OPTIONS = {
  orchestrator: ["antigravity"],
  executor: ["codex", "custom"],
  reviewer: ["antigravity-subagent", "codex", "custom"],
  qaRunner: ["codex", "custom"],
};
const HOST_MANAGED_ADAPTERS = new Set(["antigravity", "antigravity-subagent", "independent-subagent"]);

export function createWorkbenchControls(options) {
  const { state, $, t, isZh, isDevMode, escapeHtml, apiJson, showToast } = options;
  function getRoleProfile(role) {
    const profiles = state.project?.agentProfiles;
    if (profiles && profiles[role]) return profiles[role];
    const fallback = state.project?.agents?.[role] || (role === "orchestrator" ? "antigravity" : "codex");
    const defaultEffort = role === "executor" ? "xhigh" : role === "qaRunner" ? "high" : "";
    return { adapter: fallback, model: "", reasoningEffort: defaultEffort };
  }

  function getCatalogForAdapter(adapter) {
    const catalog = state.project?.modelCatalog || {};
    return Array.isArray(catalog[adapter]) ? catalog[adapter] : [];
  }

  function formatEffectiveModel(adapter, explicitModel) {
    if (HOST_MANAGED_ADAPTERS.has(adapter)) return t("models.hostManagedShort");
    if (explicitModel) return explicitModel;
    const detected = state.detectedDefaults?.[adapter]?.model;
    if (detected) return detected;
    return t("models.cliDefault");
  }

  function updateTopbarModelPill() {
    const exec = getRoleProfile("executor");
    const m = formatEffectiveModel(exec.adapter, exec.model);
    const eff = exec.reasoningEffort ? ` · ${exec.reasoningEffort}` : "";
    $("topbar-model-label").textContent = `${m}${eff}`;
  }

  function openModelsModal() {
    state.modelsModalOpen = true;
    $("models-save-state").textContent = t("models.autoSaveHint");
    $("models-save-state").className = "save-indicator muted";
    renderModelsModal();
    $("models-modal").showModal();
  }

  function closeModelsModal() {
    $("models-modal").close();
  }

  async function persistModelsImmediately() {
    const statusEl = $("models-save-state");
    statusEl.textContent = t("models.saving");
    statusEl.className = "save-indicator muted";

    const roles = {};
    for (const r of ["orchestrator", "executor", "reviewer", "qaRunner"]) {
      const p = getRoleProfile(r);
      roles[r] = { adapter: p.adapter, model: p.model || "", reasoningEffort: p.reasoningEffort || "" };
    }

    if (state.demoMode) {
      state.project.agentProfiles = roles;
      state.project.agents = Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, v.adapter]));
      updateTopbarModelPill();
      statusEl.textContent = t("models.autoSavedDemo");
      statusEl.className = "save-indicator saved";
      return;
    }

    try {
      const saved = await apiJson("/api/settings/models", {
        method: "PUT",
        body: JSON.stringify({ roles }),
      });
      state.project.agentProfiles = saved.roles;
      state.project.agents = saved.agents;
      state.project.modelCatalog = saved.modelCatalog;
      state.detectedDefaults = saved.detectedDefaults || state.detectedDefaults;
      updateTopbarModelPill();
      statusEl.textContent = t("models.autoSaved");
      statusEl.className = "save-indicator saved";
    } catch (err) {
      statusEl.textContent = err.message;
      statusEl.className = "save-indicator";
      statusEl.style.color = "var(--fail)";
    }
  }

  function scheduleModelAutoSave() {
    clearTimeout(state.modelsSaveTimer);
    state.modelsSaveTimer = setTimeout(persistModelsImmediately, 350);
  }

  function renderModelsModal() {
    const exec = getRoleProfile("executor");
    const qa = getRoleProfile("qaRunner");
    const rev = getRoleProfile("reviewer");
    const codexCatalog = getCatalogForAdapter("codex");
    const detectedCodex = state.detectedDefaults?.codex;

    const renderCodexGroup = (role, titleKey, subKey, profile, efforts) => `
      <div class="setting-group">
        <div class="setting-group-head">
          <span class="setting-group-title">${escapeHtml(t(titleKey))}</span>
          <span class="muted">${escapeHtml(t(subKey))}</span>
        </div>
        <label class="field">
          <span>${escapeHtml(t("models.modelLabel"))}</span>
          <input class="input modal-role-model" data-role="${role}" list="datalist-m-${role}" value="${escapeHtml(profile.model || "")}" placeholder="${escapeHtml(t("models.inheritPlaceholder"))}" />
          <datalist id="datalist-m-${role}">
            ${codexCatalog.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("")}
          </datalist>
        </label>
        <div class="field">
          <span>${escapeHtml(t("models.effortLabel"))}</span>
          <div class="effort-pills">
            ${efforts
              .map(
                (ef) =>
                  `<button type="button" class="effort-pill ${(profile.reasoningEffort || "") === ef ? "active" : ""}" data-role="${role}" data-effort="${ef}">${escapeHtml(ef || t("models.effort.default"))}</button>`
              )
              .join("")}
          </div>
        </div>
      </div>
    `;

    const revChoices = [...new Set([...ROLE_ADAPTER_OPTIONS.reviewer, rev.adapter])];
    const revHostManaged = HOST_MANAGED_ADAPTERS.has(rev.adapter);

    $("models-modal-body").innerHTML = `
      ${renderCodexGroup("executor", "models.codingTitle", "models.codingSub", exec, EFFORT_CHOICES)}
      ${renderCodexGroup("qaRunner", "models.qaTitle", "models.qaSub", qa, QA_EFFORT_CHOICES)}
      ${
        detectedCodex?.model
          ? `<div class="muted">${escapeHtml(t("models.detectedFrom"))} <span class="mono">${escapeHtml(detectedCodex.model)}</span> (${escapeHtml(detectedCodex.source)})</div>`
          : ""
      }
      <div class="host-note">${escapeHtml(t("models.hostNote"))}</div>
      <details class="dev-accordion">
        <summary>${escapeHtml(t("models.advanced"))}</summary>
        <div class="dev-accordion-body">
          <label class="field">
            <span>${escapeHtml(t("models.reviewerLabel"))}</span>
            <select id="modal-rev-adapter" class="select">
              ${revChoices.map((ad) => `<option value="${escapeHtml(ad)}" ${ad === rev.adapter ? "selected" : ""}>${escapeHtml(ad)}</option>`).join("")}
            </select>
          </label>
          ${
            !revHostManaged
              ? `<label class="field">
                   <span>${escapeHtml(t("models.modelLabel"))}</span>
                   <input class="input modal-role-model" data-role="reviewer" list="datalist-m-executor" value="${escapeHtml(rev.model || "")}" placeholder="${escapeHtml(t("models.inheritPlaceholder"))}" />
                 </label>`
              : ""
          }
        </div>
      </details>
    `;

    $("models-modal-body").querySelectorAll(".effort-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const role = btn.dataset.role;
        const effort = btn.dataset.effort;
        if (!state.project.agentProfiles) state.project.agentProfiles = {};
        state.project.agentProfiles[role] = { ...getRoleProfile(role), reasoningEffort: effort };
        renderModelsModal();
        persistModelsImmediately();
      });
    });

    $("models-modal-body").querySelectorAll(".modal-role-model").forEach((inp) => {
      inp.addEventListener("input", () => {
        const role = inp.dataset.role;
        if (!state.project.agentProfiles) state.project.agentProfiles = {};
        state.project.agentProfiles[role] = { ...getRoleProfile(role), model: inp.value.trim() };
        scheduleModelAutoSave();
      });
    });

    const revSel = $("modal-rev-adapter");
    if (revSel) {
      revSel.addEventListener("change", () => {
        const next = revSel.value;
        if (!state.project.agentProfiles) state.project.agentProfiles = {};
        state.project.agentProfiles.reviewer = {
          adapter: next,
          model: HOST_MANAGED_ADAPTERS.has(next) ? "" : getRoleProfile("reviewer").model,
          reasoningEffort: HOST_MANAGED_ADAPTERS.has(next) ? "" : "high",
        };
        renderModelsModal();
        persistModelsImmediately();
      });
    }
  }

  /* ==================== TASK DRAWER ==================== */

  async function renderNodesView() {
    let payload = state.nodes;
    let failed = false;
    if (!state.demoMode) {
      try {
        payload = await apiJson("/api/nodes");
        state.nodes = payload;
      } catch {
        failed = true;
      }
    }
    const nodes = payload?.nodes || [];
    const grid = $("nodes-grid");
    const mode = payload?.mode || state.connectionMode;
    $("nodes-connection-mode").textContent = mode ? t(`nodes.mode.${mode}`) : "";
    const transport = payload?.transport?.code;
    const peers = nodes.filter((node) => !node.self);
    const guidance = failed ? "nodes.loadError"
      : transport === "relay_config" ? "nodes.relayConfig"
      : transport === "relay_unreachable" ? "nodes.relayUnreachable"
      : mode && !peers.length ? `nodes.empty.${mode}`
      : mode && peers.some((peer) => !peer.online) ? `nodes.offline.${mode}`
      : "";

    grid.innerHTML =
      (guidance ? `<div class="panel muted" style="grid-column:1/-1;" role="status">${escapeHtml(t(guidance))}</div>` : "") +
      nodes
        .map((n) => {
          const vmItems = (n.vms || [])
            .map((vm) => `<div class="vm-item"><span>${escapeHtml(vm)}</span><span class="badge-subtle">VM</span></div>`)
            .join("");
          const queueCount = Number.isFinite(Number(n.queueLength)) ? Number(n.queueLength) : 0;
          const statusBadge = n.self
            ? isZh() && !isDevMode()
              ? "当前主力电脑"
              : "CONTROLLER (SELF)"
            : n.online
              ? n.busy
                ? isZh() && !isDevMode()
                  ? `忙碌（排队 ${queueCount}）`
                  : `BUSY (Q:${queueCount})`
                : isZh() && !isDevMode()
                  ? "在线可用"
                  : "ONLINE"
              : isZh() && !isDevMode()
                ? "离线"
                : "OFFLINE";
          const modelLine = `${n.defaultAdapter || "codex"}${n.defaultModel ? ` · ${n.defaultModel}` : ""}`;
          return `
            <div class="node-card">
              <div class="node-head">
                <strong><span class="dot ${n.online ? "online" : "offline"}"></span>${escapeHtml(n.id)}</strong>
                <span class="badge-subtle">${escapeHtml(statusBadge)}</span>
              </div>
              <div class="mono muted">${escapeHtml(n.platform || "")}/${escapeHtml(n.arch || "")} · ${escapeHtml(modelLine)}</div>
              <div class="tags-row">${(n.tags || []).map((tg) => `<span class="tag">${escapeHtml(tg)}</span>`).join("")}</div>
              ${vmItems ? `<div class="vm-list">${vmItems}</div>` : ""}
            </div>
          `;
        })
        .join("");
  }

  /* ==================== NEW TASK MODAL ==================== */

  function populateModalModelSelect(selectEl, datalistEl, role, defaultAdapter) {
    const roleChoices = ROLE_ADAPTER_OPTIONS[role] || ["codex", "custom"];
    const options = ["", ...new Set([...roleChoices, defaultAdapter].filter(Boolean))];
    selectEl.innerHTML = options
      .map(
        (ad) => `<option value="${escapeHtml(ad)}">${escapeHtml(ad || `${t("models.cliDefault")} (${defaultAdapter})`)}</option>`
      )
      .join("");
    const fillList = () => {
      const chosen = selectEl.value || defaultAdapter;
      const items = getCatalogForAdapter(chosen);
      datalistEl.innerHTML = items.map((m) => `<option value="${escapeHtml(m)}"></option>`).join("");
    };
    fillList();
    selectEl.onchange = fillList;
  }

  function updateTaskKind() {
    const artifact = $("new-task-form").elements.taskKind.value === "artifact";
    $("modal-repos-field").hidden = artifact;
    $("modal-artifact-options").hidden = !artifact;
    const title = $("modal-task-title-label");
    title.dataset.i18n = artifact ? "field.artifactTitle" : "field.title";
    title.textContent = t(title.dataset.i18n);
    const input = $("new-task-form").elements.title;
    input.dataset.i18nPlaceholder = artifact ? "field.artifactTitlePlaceholder" : "field.titlePlaceholder";
    input.placeholder = t(input.dataset.i18nPlaceholder);
    const hook = $("modal-delivery-hook");
    const previous = hook.value;
    hook.replaceChildren(new Option(t("artifact.markShipped"), ""), ...Object.entries(state.project?.deliveryHooks || {})
      .map(([id, action]) => new Option(isZh() ? action.labelZh || action.label : action.label, id)));
    hook.value = [...hook.options].some((option) => option.value === previous) ? previous : "";
  }
  $("new-task-form").addEventListener("change", (event) => {
    if (event.target.name === "taskKind") updateTaskKind();
  });

  function openNewTaskModal() {
    const repos = state.project?.repos || [];
    $("modal-repos-checks").innerHTML = repos.length
      ? repos
          .map(
            (r) => `<label class="chip-check"><input type="checkbox" name="repos" value="${escapeHtml(r.id)}"/>${escapeHtml(r.id)}</label>`
          )
          .join("")
      : `<span class="muted">${escapeHtml(t("modal.singleRepo"))}</span>`;

    const targets = state.qaMatrixCfg?.targets || [];
    $("modal-targets-checks").innerHTML = targets
      .map((tg) => {
        const label = isZh() ? tg.labelZh || tg.label : tg.label;
        return `<label class="chip-check"><input type="checkbox" name="qaTargets" value="${escapeHtml(tg.id)}" ${tg.defaultEnabled ? "checked" : ""}/>${escapeHtml(label)}</label>`;
      })
      .join("");

    populateModalModelSelect(
      $("modal-executor-adapter"),
      $("datalist-modal-executor"),
      "executor",
      getRoleProfile("executor").adapter
    );
    populateModalModelSelect(
      $("modal-reviewer-adapter"),
      $("datalist-modal-reviewer"),
      "reviewer",
      getRoleProfile("reviewer").adapter
    );

    $("modal-dev-options").open = isDevMode();
    updateTaskKind();
    $("new-task-modal").showModal();
  }

  function closeNewTaskModal() {
    $("new-task-modal").close();
  }

  return { updateTopbarModelPill, openModelsModal, closeModelsModal, renderNodesView, openNewTaskModal, closeNewTaskModal, updateTaskKind };
}

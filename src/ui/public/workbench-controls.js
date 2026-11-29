import { BUILTIN_FLOWS, defaultFlowId, flowChain, flowLabel } from "./flow-state.js";
const EFFORT_CHOICES = ["", "medium", "high", "xhigh"];
const QA_EFFORT_CHOICES = ["", "low", "medium", "high", "xhigh"];
const ROLE_ADAPTER_OPTIONS = {
  orchestrator: ["antigravity"],
  executor: ["codex", "claude", "gemini", "custom"],
  reviewer: ["antigravity-subagent", "codex", "claude", "gemini", "custom"],
  qaRunner: ["codex", "claude", "gemini", "custom"],
};
const HOST_MANAGED_ADAPTERS = new Set(["antigravity", "antigravity-subagent", "independent-subagent"]);

export function createWorkbenchControls(options) {
  const { state, $, t, isZh, isDevMode, escapeHtml, apiJson, showToast, copyText } = options;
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

  let deviceRequest = 0;
  let inviteRequest = 0;
  let inviteTimer;

  function relativePresence(time) {
    const age = Math.max(0, Math.round((Date.now() - Date.parse(time)) / 1000));
    if (!Number.isFinite(age)) return "";
    const [unit, scale] = age < 60 ? ["second", 1] : age < 3600 ? ["minute", 60]
      : age < 86400 ? ["hour", 3600] : ["day", 86400];
    return new Intl.RelativeTimeFormat(state.lang, { numeric: "auto" }).format(-Math.round(age / scale), unit);
  }

  function bindDeviceControls(relayUrl, confirmRemoval = (message) => window.confirm(message)) {
    const dialog = $("device-invite-modal");
    const form = $("device-invite-form");
    const error = $("device-invite-error");
    const result = $("device-invite-result");
    const commandNode = $("device-invite-command");
    const generate = $("btn-generate-device-invite");
    function clearInvite() {
      clearTimeout(inviteTimer);
      result.hidden = true;
      commandNode.textContent = "";
      $("btn-copy-device-command").disabled = false;
      $("btn-copy-device-prompt").disabled = false;
    }

    $("btn-add-device").addEventListener("click", () => {
      form.reset();
      error.hidden = true;
      clearInvite();
      dialog.showModal();
    });
    $("btn-close-device-invite").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      inviteRequest++;
      generate.disabled = false;
      clearInvite();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const request = ++inviteRequest;
      clearInvite();
      error.hidden = true;
      generate.disabled = true;
      const data = new FormData(form);
      const tags = String(data.get("tags") || "").split(",").map((tag) => tag.trim()).filter(Boolean);
      try {
        const invite = await apiJson("/api/nodes/invite", { method: "POST", body: JSON.stringify({
          peerId: data.get("peerId").trim(), ...(tags.length ? { tags } : {}), rotate: data.has("rotate"),
        }) });
        if (request !== inviteRequest) return;
        const url = new URL(invite.relay || relayUrl());
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
            !/^[\w-]{43}$/.test(invite.inviteCode)) throw new Error();
        const sandboxSuffix = data.has("qaFullAccess") ? " --sandbox danger-full-access" : "";
        commandNode.textContent = `duoship join --relay "${url.href.replace(/\/$/, "")}" --code ${invite.inviteCode}${sandboxSuffix}`;
        const expires = new Date(invite.expiresAt);
        const time = new Intl.DateTimeFormat(state.lang, { hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(expires);
        $("device-invite-expiry").textContent = t("devices.expires").replace("{time}", time);
        result.hidden = false;
        inviteTimer = setTimeout(() => {
          $("device-invite-expiry").textContent = t("devices.expired");
          commandNode.textContent = "";
          $("btn-copy-device-command").disabled = true;
          $("btn-copy-device-prompt").disabled = true;
        }, Math.max(0, expires.getTime() - Date.now()));
      } catch {
        if (request !== inviteRequest) return;
        error.textContent = t("devices.inviteFailed");
        error.hidden = false;
      } finally {
        if (request === inviteRequest) generate.disabled = false;
      }
    });
    const copy = (prompt) => {
      if (!commandNode.textContent) return;
      const text = prompt ? t("devices.prompt").replace("{command}", commandNode.textContent) : commandNode.textContent;
      void copyText(text).catch((error) => showToast(error.message));
    };
    $("btn-copy-device-command").addEventListener("click", () => copy(false));
    $("btn-copy-device-prompt").addEventListener("click", () => copy(true));

    const opsDialog = $("device-ops-modal");
    let opsPeerId = "";
    let opsBusy = false;

    function setOpsFeedback(text = "", failed = false) {
      const node = $("device-ops-feedback");
      if (!node) return;
      node.hidden = !text;
      node.classList?.toggle("error", failed);
      node.textContent = text;
    }

    function setOpsButtonsDisabled(disabled, canUpdate = true) {
      for (const id of ["btn-device-ops-refresh", "btn-device-ops-restart"]) {
        const el = $(id);
        if (el) el.disabled = disabled;
      }
      const upd = $("btn-device-ops-update");
      if (upd) upd.disabled = disabled || !canUpdate;
    }

    async function loadDeviceOps(id) {
      if (!id) return;
      opsPeerId = id;
      opsBusy = true;
      setOpsButtonsDisabled(true, false);
      setOpsFeedback();
      $("device-ops-title").textContent = `${t("devices.opsTitle")} · ${id}`;
      $("device-ops-summary").innerHTML = `<p class="muted">${escapeHtml(t("devices.opsLoading"))}</p>`;
      $("device-ops-logs").textContent = "";
      let canUpdate = false;
      try {
        const [doc, logs] = await Promise.all([
          apiJson(`/api/nodes/${encodeURIComponent(id)}/doctor`),
          apiJson(`/api/nodes/${encodeURIComponent(id)}/logs?lines=120`),
        ]);
        if (opsPeerId !== id) return;
        canUpdate = Boolean(doc.install?.canSelfUpdate);
        const clis = Object.entries(doc.aiClis || {})
          .map(([name, info]) => `<span class="tag ${info?.available ? "ok" : ""}">${escapeHtml(name)} ${info?.available ? "✓" : "—"}</span>`)
          .join("");
        const issues = (doc.issues || [])
          .map((item) => `<p class="node-diagnostic warning">${escapeHtml(isZh() ? item.messageZh || item.message : item.message)}</p>`)
          .join("");
        const gitSummary = doc.install?.isGit
          ? `${doc.install.branch || "detached"}@${doc.install.commit || "?"}${doc.install.dirty ? " (dirty)" : ""}`
          : t("devices.opsNoGit");
        $("device-ops-summary").innerHTML = `
          <div class="device-ops-grid">
            <div class="device-ops-kv"><span class="muted">Version</span><strong class="mono">${escapeHtml(doc.duoshipVersion || "—")}</strong></div>
            <div class="device-ops-kv"><span class="muted">Sandbox</span><strong class="mono">${escapeHtml(doc.defaultSandbox || "—")}</strong></div>
            <div class="device-ops-kv"><span class="muted">Node / OS</span><strong class="mono">${escapeHtml(`${doc.nodeVersion || ""} · ${doc.platform || ""}/${doc.arch || ""}`)}</strong></div>
            <div class="device-ops-kv"><span class="muted">Git</span><strong class="mono">${escapeHtml(gitSummary)}</strong></div>
          </div>
          <div class="tags-row">${clis}</div>
          ${issues || `<p class="muted">${escapeHtml(t("devices.opsHealthy"))}</p>`}
        `;
        const logBlocks = [
          ...(logs.recentEvents?.length ? ["=== Events ===", ...logs.recentEvents] : []),
          ...(logs.errLog?.length ? ["=== Stderr ===", ...logs.errLog] : []),
          ...(logs.outLog?.length ? ["=== Stdout ===", ...logs.outLog] : []),
        ];
        $("device-ops-logs").textContent = logBlocks.length ? logBlocks.join("\n") : t("devices.opsLogsEmpty");
      } catch (err) {
        if (opsPeerId === id) {
          setOpsFeedback(err.message, true);
          $("device-ops-summary").innerHTML = "";
        }
      } finally {
        if (opsPeerId === id) {
          opsBusy = false;
          setOpsButtonsDisabled(false, canUpdate);
        }
      }
    }

    async function runDeviceOp(action) {
      if (!opsPeerId || opsBusy) return;
      opsBusy = true;
      setOpsButtonsDisabled(true, false);
      setOpsFeedback();
      try {
        const res = await apiJson(`/api/nodes/${encodeURIComponent(opsPeerId)}/ops/${action}`, {
          method: "POST",
          body: JSON.stringify({ restart: true }),
        });
        if (action === "restart") {
          setOpsFeedback(res.restarting ? t("devices.opsRestarted") : t("devices.opsNoService"), !res.restarting);
        } else if (res.updated) {
          setOpsFeedback(t("devices.opsUpdated").replace("{commit}", res.afterCommit || ""));
        } else {
          setOpsFeedback(t("devices.opsUpToDate").replace("{commit}", res.afterCommit || ""));
        }
        setTimeout(() => { void renderNodesView(); }, res.restarting ? 2500 : 300);
      } catch (err) {
        setOpsFeedback(err.message, true);
      } finally {
        opsBusy = false;
        setOpsButtonsDisabled(false, true);
      }
    }

    $("btn-close-device-ops")?.addEventListener("click", () => opsDialog?.close());
    $("btn-device-ops-refresh")?.addEventListener("click", () => void loadDeviceOps(opsPeerId));
    $("btn-device-ops-update")?.addEventListener("click", () => void runDeviceOp("update"));
    $("btn-device-ops-restart")?.addEventListener("click", () => void runDeviceOp("restart"));
    opsDialog?.addEventListener("close", () => { opsPeerId = ""; setOpsFeedback(); });

    $("nodes-grid").addEventListener("click", async (event) => {
      const inspectBtn = event.target?.closest?.("[data-inspect-device]");
      if (inspectBtn?.dataset?.inspectDevice) {
        const id = inspectBtn.dataset.inspectDevice;
        opsDialog?.showModal();
        void loadDeviceOps(id);
        return;
      }
      const button = event.target.closest("[data-remove-device]");
      if (!button) return;
      const id = button.dataset.removeDevice;
      if (!confirmRemoval(t("devices.confirmRemove").replace("{id}", id))) return;
      button.disabled = true;
      try {
        await apiJson(`/api/nodes/${encodeURIComponent(id)}`, { method: "DELETE" });
        showToast(t("devices.removed"));
        await renderNodesView();
      } catch {
        showToast(t("devices.removeFailed"));
      } finally {
        button.disabled = false;
      }
    });
  }

  async function renderNodesView() {
    const request = ++deviceRequest;
    let payload = state.nodes;
    let failed = false;
    if (!state.demoMode) {
      try {
        payload = await apiJson("/api/nodes");
        if (request !== deviceRequest) return;
        state.nodes = payload;
      } catch {
        failed = true;
      }
    }
    if (request !== deviceRequest) return;
    const nodes = payload?.nodes || [];
    const grid = $("nodes-grid");
    const mode = payload?.mode || state.connectionMode;
    $("nodes-connection-mode").textContent = payload?.hub ? t("devices.hub") : mode ? t(`nodes.mode.${mode}`) : "";
    const canManage = mode === "relay" && !state.demoMode;
    $("btn-add-device").hidden = !canManage;
    const transport = payload?.transport?.code;
    const peers = nodes.filter((node) => !node.self);
    const guidance = failed ? "nodes.loadError"
      : transport === "relay_config" ? "nodes.relayConfig"
      : transport === "relay_unreachable" ? "nodes.relayUnreachable"
      : mode && !peers.length ? `nodes.empty.${mode}`
      : mode && peers.some((peer) => !peer.online && !peer.disconnectReason) ? `nodes.offline.${mode}`
      : "";

    const expectedVersion = payload?.duoshipVersion || nodes.find((node) => node.self)?.duoshipVersion || "";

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
          const platform = [n.platform, n.arch].filter(Boolean).join("/");
          const model = [n.defaultAdapter, n.defaultModel].filter(Boolean).join(" · ");
          const version = n.duoshipVersion ? `v${n.duoshipVersion}` : "";
          const metadata = [platform, model, version].filter(Boolean).join(" · ");
          const diagnostic = !n.online && mode === "relay" && n.disconnectReason ? t(`devices.${n.disconnectReason}`) : "";
          const lastSeen = diagnostic && n.lastSeenAt ? relativePresence(n.lastSeenAt) : "";
          const warnings = [];
          if (n.online && !n.self) {
            if (n.defaultSandbox && n.defaultSandbox !== "danger-full-access") {
              warnings.push(t("devices.sandboxRestricted").replace("{sandbox}", n.defaultSandbox));
            }
            if (expectedVersion && n.duoshipVersion !== expectedVersion) {
              warnings.push(
                n.duoshipVersion
                  ? t("devices.versionMismatch").replace("{version}", n.duoshipVersion).replace("{expected}", expectedVersion)
                  : t("devices.versionUnknown").replace("{expected}", expectedVersion)
              );
            }
          }
          const warningHtml = warnings
            .map((text) => `<p class="node-diagnostic warning">${escapeHtml(text)}</p>`)
            .join("");
          return `
            <div class="node-card">
              <div class="node-head">
                <strong><span class="dot ${n.online ? "online" : "offline"}"></span>${escapeHtml(n.id)}</strong>
                <span class="badge-subtle">${escapeHtml(statusBadge)}</span>
              </div>
              ${metadata ? `<div class="mono muted">${escapeHtml(metadata)}</div>` : ""}
              ${diagnostic ? `<p class="node-diagnostic muted">${escapeHtml(diagnostic)}${lastSeen ? " " + escapeHtml(t("devices.lastSeen").replace("{time}", lastSeen)) : ""}</p>` : ""}
              ${warningHtml}
              <div class="tags-row">${(n.tags || []).map((tg) => `<span class="tag">${escapeHtml(tg)}</span>`).join("")}</div>
              ${vmItems ? `<div class="vm-list">${vmItems}</div>` : ""}
              ${(n.online && !state.demoMode) || (canManage && !n.self)
                ? `<div class="device-card-actions">${n.online && !state.demoMode ? `<button type="button" class="btn btn-secondary btn-xs" data-inspect-device="${escapeHtml(n.id)}">${escapeHtml(t("devices.inspect"))}</button>` : ""}${canManage && !n.self ? `<button type="button" class="btn btn-ghost btn-xs node-remove" data-remove-device="${escapeHtml(n.id)}">${escapeHtml(t("devices.remove"))}</button>` : ""}</div>`
                : ""}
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

  function patchFlowPreview() {
    const flow = (state.flows ?? BUILTIN_FLOWS).find(({ id }) => id === $("modal-flow-select").value);
    $("modal-flow-preview").textContent = flowChain(flow, isZh());
  }

  function updateFlowPicker() {
    const kind = $("new-task-form").elements.taskKind.value;
    const select = $("modal-flow-select");
    const previous = select.value;
    const flows = (state.flows ?? BUILTIN_FLOWS).filter(({ taskKind }) => taskKind === kind);
    select.replaceChildren(...flows.map((flow) => new Option(flowLabel(flow, "name", isZh()), flow.id)));
    select.value = flows.some(({ id }) => id === previous) ? previous : defaultFlowId(kind);
    patchFlowPreview();
  }

  function updateTaskKind() {
    const { elements } = $("new-task-form");
    const artifact = elements.taskKind.value === "artifact";
    updateFlowPicker();
    const hub = Boolean(state.hub);
    $("modal-repos-field").hidden = artifact;
    $("modal-artifact-options").hidden = !artifact;
    $("modal-artifact-dir-field").hidden = hub;
    elements.artifactDir.disabled = hub;
    const title = $("modal-task-title-label");
    title.dataset.i18n = artifact ? "field.artifactTitle" : "field.title";
    title.textContent = t(title.dataset.i18n);
    const input = elements.title;
    input.dataset.i18nPlaceholder = artifact ? "field.artifactTitlePlaceholder" : "field.titlePlaceholder";
    input.placeholder = t(input.dataset.i18nPlaceholder);
    const hook = $("modal-delivery-hook");
    const previous = hook.value;
    hook.replaceChildren(new Option(t("artifact.markShipped"), ""), ...Object.entries(state.project?.deliveryHooks || {})
      .map(([id, action]) => new Option(isZh() ? action.labelZh || action.label : action.label, id)));
    hook.value = [...hook.options].some((option) => option.value === previous) ? previous : "";
  }
  $("modal-flow-select").addEventListener("change", patchFlowPreview);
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
    $("modal-flow-select").value = "";
    updateTaskKind();
    $("new-task-modal").showModal();
  }

  function closeNewTaskModal() {
    $("new-task-modal").close();
  }

  return { updateTopbarModelPill, openModelsModal, closeModelsModal, renderNodesView, bindDeviceControls, openNewTaskModal, closeNewTaskModal, updateTaskKind, updateFlowPicker };
}

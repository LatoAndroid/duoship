import { createDemoBundle } from "./demo-data.js";
import { DICT } from "./i18n.js";

const LANES = ["backlog", "coding", "review", "needs_human", "testing", "shipped"];
const EFFORT_CHOICES = ["", "medium", "high", "xhigh"];
const QA_EFFORT_CHOICES = ["", "low", "medium", "high", "xhigh"];
const ROLE_ADAPTER_OPTIONS = {
  orchestrator: ["antigravity"],
  executor: ["codex", "custom"],
  reviewer: ["antigravity-subagent", "codex", "custom"],
  qaRunner: ["codex", "custom"],
};
const HOST_MANAGED_ADAPTERS = new Set(["antigravity", "antigravity-subagent", "independent-subagent"]);

const state = {
  lang: localStorage.getItem("duoship_lang") || (navigator.language.startsWith("zh") ? "zh-CN" : "en-US"),
  viewMode: localStorage.getItem("duoship_view_mode") || "simple",
  tab: "board",
  showArchive: false,
  demoMode: false,
  project: null,
  qaMatrixCfg: null,
  detectedDefaults: {},
  availableAdapters: ["codex", "custom"],
  tasks: [],
  archivedTasks: [],
  liveJobs: [],
  worktrees: [],
  nodes: null,
  selectedTaskId: null,
  drawerRenderSeq: 0,
  selectedQaTaskId: null,
  selectedCell: null,
  qaDataCache: new Map(),
  demoBundle: null,
  search: "",
  dateFilter: "all",
  priorityFilter: "all",
  modelsModalOpen: false,
  modelsSaveTimer: null,
};

const $ = (id) => document.getElementById(id);

function isDevMode() {
  return state.viewMode === "dev";
}

function isZh() {
  return state.lang === "zh-CN";
}

function t(key) {
  if (isDevMode()) {
    const devKey = `${key}.dev`;
    if (DICT[state.lang]?.[devKey]) return DICT[state.lang][devKey];
    if (DICT["en-US"]?.[devKey]) return DICT["en-US"][devKey];
  }
  return DICT[state.lang]?.[key] || DICT["en-US"][key] || key;
}

function laneLabel(lane) {
  if (isDevMode()) {
    return DICT[state.lang]?.[`lane.dev.${lane}`] || DICT["en-US"]?.[`lane.dev.${lane}`] || lane;
  }
  return t(`lane.${lane}`);
}

function taskTitle(task) {
  if (!isZh() && task.titleEn) return task.titleEn;
  return task.title || task.id;
}

function taskPlainSummary(task) {
  if (!isZh() && task.plainSummaryEn) return task.plainSummaryEn;
  if (task.plainSummary) return task.plainSummary;
  const firstLine = String(task.body || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#") && !l.startsWith("- ["));
  return firstLine || "";
}

function formatStepText(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (isZh()) {
    if (s.startsWith("file.change:")) return `修改文件：${s.slice(12).trim()}`;
    if (s.startsWith("cmd.start:")) return `执行命令：${s.slice(10).trim()}`;
    if (s.startsWith("cmd.done")) return `命令完成：${s.replace(/^cmd\.done[^:]*:/, "").trim()}`;
    if (s.startsWith("thinking:")) return `思考中：${s.slice(9).trim()}`;
    if (s.startsWith("agent:")) return `进展：${s.slice(6).trim()}`;
    if (s.startsWith("tool.")) return `调用工具：${s.replace(/^tool\.[^:]*:/, "").trim()}`;
    if (s === "turn.started") return "开始新一轮处理";
    if (s === "turn.completed") return "本轮执行已完成";
    if (s === "thread.started") return "已建立 AI 会话";
  } else {
    if (s.startsWith("file.change:")) return `Editing: ${s.slice(12).trim()}`;
    if (s.startsWith("cmd.start:")) return `Running: ${s.slice(10).trim()}`;
    if (s.startsWith("cmd.done")) return `Finished: ${s.replace(/^cmd\.done[^:]*:/, "").trim()}`;
    if (s.startsWith("thinking:")) return `Thinking: ${s.slice(9).trim()}`;
    if (s.startsWith("agent:")) return s.slice(6).trim();
  }
  return s;
}

function formatShortDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add("hidden"), 3000);
}

function showFeedbackBanner(kind, message, durationMs = 9000) {
  const el = $("feedback-banner");
  el.className = `feedback-banner ${kind}`;
  $("feedback-banner-text").textContent = message;
  el.classList.remove("hidden");
  clearTimeout(showFeedbackBanner._timer);
  if (durationMs > 0) {
    showFeedbackBanner._timer = setTimeout(() => el.classList.add("hidden"), durationMs);
  }
}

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

function latestJobForTask(taskId) {
  return (state.liveJobs || []).find((j) => j.taskId === taskId) || null;
}

function applyViewMode() {
  const shell = $("app");
  shell.classList.toggle("mode-simple", !isDevMode());
  shell.classList.toggle("mode-dev", isDevMode());
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.viewMode === state.viewMode);
  });
}

function updateTopbarModelPill() {
  const exec = getRoleProfile("executor");
  const m = formatEffectiveModel(exec.adapter, exec.model);
  const eff = exec.reasoningEffort ? ` · ${exec.reasoningEffort}` : "";
  $("topbar-model-label").textContent = `${m}${eff}`;
}

function applyI18n() {
  document.documentElement.lang = state.lang;
  $("btn-lang").textContent = isZh() ? "EN" : "中文";
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.setAttribute("placeholder", t(el.dataset.i18nPlaceholder));
  });
  if (state.demoMode) {
    $("mode-badge").textContent = t("status.demo");
    $("live-indicator").innerHTML = `● ${escapeHtml(t("status.demo"))}`;
  }
  updateTopbarModelPill();
}

function getUiToken() {
  const urlToken = new URLSearchParams(window.location.search).get("token");
  if (urlToken) {
    localStorage.setItem("duoship_ui_token", urlToken);
    return urlToken;
  }
  return localStorage.getItem("duoship_ui_token") || "";
}

async function apiJson(url, opts = {}) {
  const token = getUiToken();
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const resp = await fetch(url, { ...opts, headers });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

async function loadState() {
  const forceDemo =
    window.location.protocol === "file:" ||
    new URLSearchParams(window.location.search).get("demo") === "1";

  if (!forceDemo) {
    try {
      const data = await apiJson("/api/state");
      if (data.demo) {
        enableDemoMode();
        return;
      }
      state.demoMode = false;
      // Never clobber in-progress model edits while user has the Models modal open.
      if (!state.modelsModalOpen) {
        state.project = data.project;
      } else if (state.project) {
        state.project.repos = data.project?.repos || state.project.repos;
      }
      state.qaMatrixCfg = data.qaMatrix;
      state.detectedDefaults = data.detectedDefaults || {};
      state.availableAdapters = data.availableAdapters || state.availableAdapters;
      state.tasks = data.tasks || [];
      state.archivedTasks = data.archivedTasks || [];
      state.liveJobs = data.liveJobs || [];
      state.worktrees = data.worktrees || [];
      $("demo-banner").classList.add("hidden");
      $("mode-badge").textContent = data.project?.mode || "single";
      $("project-subtitle").textContent = `${data.project?.name || "DuoShip"} · ${data.meshSelf || "local"}`;
      if (!state.selectedQaTaskId && state.tasks.length) {
        state.selectedQaTaskId = state.tasks[0].id;
      }
      renderAll();
      return;
    } catch {
      // Fallback gracefully to Demo Mode (e.g. GitHub Pages static deployment)
    }
  }
  enableDemoMode();
}

function enableDemoMode() {
  if (!state.demoBundle) state.demoBundle = createDemoBundle();
  state.demoMode = true;
  state.project = state.demoBundle.project;
  state.qaMatrixCfg = state.demoBundle.qaMatrix;
  state.detectedDefaults = state.demoBundle.detectedDefaults || {};
  state.availableAdapters = state.demoBundle.availableAdapters || state.availableAdapters;
  state.tasks = state.demoBundle.tasks;
  state.archivedTasks = state.demoBundle.archivedTasks || [];
  state.liveJobs = state.demoBundle.liveJobs || [];
  state.nodes = state.demoBundle.nodes;
  for (const [k, v] of Object.entries(state.demoBundle.qaReports)) {
    state.qaDataCache.set(k, v);
  }
  if (!state.selectedQaTaskId) {
    state.selectedQaTaskId = state.tasks[0]?.id || null;
  }
  $("demo-banner").classList.remove("hidden");
  $("mode-badge").textContent = t("status.demo");
  $("project-subtitle").textContent = state.project.name;
  $("live-indicator").innerHTML = `● ${escapeHtml(t("status.demo"))}`;
  renderAll();
}

function connectSse() {
  if (state.demoMode || window.location.protocol === "file:") return;
  try {
    const token = getUiToken();
    const sseUrl = token ? `/api/events?token=${encodeURIComponent(token)}` : "/api/events";
    const es = new EventSource(sseUrl);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "refresh") {
          loadState();
          if (state.tab === "qa" && state.selectedQaTaskId) loadQaForTask(state.selectedQaTaskId);
        }
      } catch {
        // ignore
      }
    };
  } catch {
    // ignore
  }
}

function renderAll() {
  applyViewMode();
  applyI18n();
  renderBoard();
  renderQaTaskOptions();
  if (state.tab === "qa") renderQaView();
  if (state.tab === "nodes") renderNodesView();
  if (state.selectedTaskId) renderDrawer(state.selectedTaskId);
}

/* ==================== BOARD VIEW ==================== */

function matchesDateFilter(task) {
  if (state.dateFilter === "all") return true;
  const raw = task.updatedAt || task.createdAt;
  if (!raw) return true;
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return true;
  const now = new Date();
  if (state.dateFilter === "today") {
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return ts >= startOfDay;
  }
  const days = state.dateFilter === "7d" ? 7 : 30;
  return ts >= Date.now() - days * 86400 * 1000;
}

function renderLiveActivityBanner() {
  const banner = $("live-activity-banner");
  const running = (state.liveJobs || []).find((j) => j.status === "running");
  if (!running) {
    banner.classList.add("hidden");
    return;
  }
  const task = state.tasks.find((x) => x.id === running.taskId);
  const step = formatStepText(running.currentStep || running.tailEvents?.slice(-1)[0] || "turn.started");
  const modelText = running.model || state.detectedDefaults?.[running.adapter]?.model || running.adapter;
  banner.classList.remove("hidden");
  banner.innerHTML = `
    <div class="live-activity-left">
      <span class="pulse-dot"></span>
      <div>
        <strong>${escapeHtml(t("stream.liveRunning"))}</strong>
        ${task ? `<span> · ${escapeHtml(taskTitle(task))}</span>` : ""}
        <div class="muted">${escapeHtml(step)} <span class="mono">(${escapeHtml(modelText)}${running.reasoningEffort ? ` · ${escapeHtml(running.reasoningEffort)}` : ""})</span></div>
      </div>
    </div>
    ${task ? `<button type="button" id="btn-live-open" class="btn btn-secondary btn-sm">${escapeHtml(t("stream.viewTask"))}</button>` : ""}
  `;
  const btn = $("btn-live-open");
  if (btn && task) btn.addEventListener("click", () => openDrawer(task.id));
}

function renderBoard() {
  const archCount = (state.archivedTasks || []).length;
  $("btn-toggle-archive").textContent = state.showArchive
    ? t("action.backToBoard")
    : `${t("archive.toggle")} (${archCount})`;

  renderLiveActivityBanner();

  const needsCount = state.tasks.filter((x) => x.status === "needs_human").length;
  const activeCount = state.tasks.filter((x) => ["coding", "review", "testing"].includes(x.status)).length;
  const shippedCount = state.tasks.filter((x) => x.status === "shipped").length;

  $("board-kpis").innerHTML = `
    <span class="kpi ${needsCount ? "warn" : ""}">${escapeHtml(laneLabel("needs_human"))}: ${needsCount}</span>
    <span class="kpi">${escapeHtml(isZh() ? "进行中" : "In Progress")}: ${activeCount}</span>
    <span class="kpi ok">${escapeHtml(laneLabel("shipped"))}: ${shippedCount}</span>
  `;

  if (state.showArchive) {
    $("kanban-grid").classList.add("hidden");
    $("archive-view").classList.remove("hidden");
    renderArchiveView();
    return;
  }

  $("kanban-grid").classList.remove("hidden");
  $("archive-view").classList.add("hidden");

  const query = state.search.trim().toLowerCase();
  const filtered = state.tasks.filter((task) => {
    if (state.priorityFilter !== "all" && task.priority !== state.priorityFilter) return false;
    if (!matchesDateFilter(task)) return false;
    if (!query) return true;
    const hay = `${task.id} ${task.title} ${task.titleEn || ""} ${task.executorModel || ""} ${(task.repos || []).join(" ")}`.toLowerCase();
    return hay.includes(query);
  });

  const grid = $("kanban-grid");
  grid.innerHTML = LANES.map((lane) => {
    const cards = filtered.filter((x) => x.status === lane);
    const attention = lane === "needs_human" && cards.length > 0 ? "lane-attention" : "";
    const archiveBtn =
      lane === "shipped" && cards.length > 0
        ? `<button type="button" id="btn-archive-shipped" class="btn btn-ghost btn-xs">${escapeHtml(t("action.archive"))}</button>`
        : "";
    return `
      <div class="lane ${attention}" data-lane="${lane}">
        <div class="lane-header">
          <span class="lane-title"><span class="lane-dot ${lane}"></span>${escapeHtml(laneLabel(lane))}</span>
          <div class="lane-header-right">
            ${archiveBtn}
            <span class="lane-count">${cards.length}</span>
          </div>
        </div>
        ${cards.length ? cards.map(renderCardHtml).join("") : `<div class="lane-empty">${escapeHtml(t("lane.empty"))}</div>`}
      </div>
    `;
  }).join("");

  const archAllBtn = $("btn-archive-shipped");
  if (archAllBtn) {
    archAllBtn.addEventListener("click", async () => {
      if (state.demoMode) {
        const moved = state.tasks.filter((x) => x.status === "shipped");
        state.archivedTasks.unshift(...moved.map((x) => ({ ...x, archived: true })));
        state.tasks = state.tasks.filter((x) => x.status !== "shipped");
        showToast(t("toast.archived"));
        renderAll();
        return;
      }
      const res = await apiJson("/api/tasks/archive-shipped", {
        method: "POST",
        body: JSON.stringify({ lang: state.lang }),
      });
      showFeedbackBanner("info", isZh() ? `已归档 ${res.count} 个已完成任务。` : `Archived ${res.count} shipped task(s).`, 5000);
      await loadState();
    });
  }

  grid.querySelectorAll(".task-card").forEach((card) => {
    card.addEventListener("click", () => openDrawer(card.dataset.id));
    card.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", card.dataset.id);
    });
  });

  grid.querySelectorAll(".lane").forEach((laneEl) => {
    laneEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      laneEl.classList.add("drag-over");
    });
    laneEl.addEventListener("dragleave", () => laneEl.classList.remove("drag-over"));
    laneEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      laneEl.classList.remove("drag-over");
      const taskId = e.dataTransfer.getData("text/plain");
      const nextStatus = laneEl.dataset.lane;
      if (taskId && nextStatus) await patchTask(taskId, { status: nextStatus });
    });
  });
}

function renderCardHtml(task) {
  const qaLevel = task.qaLevel || "L1";
  const levelText = isDevMode() ? qaLevel : t(`qaLevel.short.${qaLevel}`);
  const challengeTag = task.challengeActive
    ? `<span class="tag challenge">${escapeHtml(isDevMode() ? t("card.challengeDev") : t("card.challengeSimple"))}</span>`
    : "";
  const repoTags = isDevMode()
    ? (task.repos || []).slice(0, 3).map((r) => `<span class="tag">${escapeHtml(r)}</span>`).join("")
    : "";
  const job = latestJobForTask(task.id);
  const liveStepHtml =
    job && job.status === "running"
      ? `<div class="card-live-step"><span class="pulse-dot"></span><span>${escapeHtml(formatStepText(job.currentStep || job.tailEvents?.slice(-1)[0] || "turn.started"))}</span></div>`
      : "";
  const ctaHint =
    !isDevMode() && task.status === "needs_human" && !task.challengeActive
      ? `<div class="card-cta-hint">${escapeHtml(t("card.needsYouCta"))}</div>`
      : "";

  const execProfile = getRoleProfile("executor");
  const execAdapter = task.executorAdapter || execProfile.adapter;
  const execModel = task.executorModel || (execAdapter === execProfile.adapter ? execProfile.model : "");
  const modelText = execModel ? `${execAdapter} · ${execModel}` : execAdapter;
  const summary = !isDevMode() && !liveStepHtml ? taskPlainSummary(task) : "";
  const dateText = formatShortDate(task.updatedAt || task.createdAt);

  return `
    <article class="task-card ${task.challengeActive ? "has-challenge" : ""}" draggable="true" data-id="${escapeHtml(task.id)}">
      <div class="card-top">
        <span class="tag ${escapeHtml(task.priority)}">${escapeHtml(t(`priority.${task.priority}`))}</span>
        <span class="tag level">${escapeHtml(levelText)}</span>
      </div>
      <div class="card-title">${escapeHtml(taskTitle(task))}</div>
      ${liveStepHtml}
      ${ctaHint}
      ${summary ? `<div class="card-plain-desc">${escapeHtml(summary)}</div>` : ""}
      ${challengeTag || repoTags ? `<div class="tags-row">${challengeTag}${repoTags}</div>` : ""}
      <div class="card-footer">
        <span class="mono">${escapeHtml(isDevMode() ? `${modelText} · R${task.reviewRound || 0}/${task.maxReviewRounds || 2}` : modelText)}</span>
        <span>${escapeHtml(dateText)}</span>
      </div>
    </article>
  `;
}

function renderArchiveView() {
  const container = $("archive-view");
  const list = state.archivedTasks || [];
  if (!list.length) {
    container.innerHTML = `
      <div class="panel-header">
        <h2>${escapeHtml(t("archive.title"))}</h2>
      </div>
      <p class="muted">${escapeHtml(t("archive.empty"))}</p>
    `;
    return;
  }
  container.innerHTML = `
    <div class="panel-header">
      <h2>${escapeHtml(t("archive.title"))} (${list.length})</h2>
    </div>
    <div class="archive-list">
      ${list
        .map(
          (item) => `
          <div class="archive-row">
            <div>
              <strong>${escapeHtml(taskTitle(item))}</strong>
              <div class="muted mono">${escapeHtml(item.id)} · ${escapeHtml(formatShortDate(item.updatedAt || item.createdAt))}</div>
            </div>
            <div class="action-bar">
              <button type="button" class="btn btn-secondary btn-sm btn-restore-archive" data-id="${escapeHtml(item.id)}">${escapeHtml(t("action.restore"))}</button>
            </div>
          </div>`
        )
        .join("")}
    </div>
  `;
  container.querySelectorAll(".btn-restore-archive").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      if (state.demoMode) {
        const idx = state.archivedTasks.findIndex((x) => x.id === id);
        if (idx >= 0) {
          const [restored] = state.archivedTasks.splice(idx, 1);
          state.tasks.unshift({ ...restored, archived: false });
        }
        showToast(t("toast.restored"));
        renderAll();
        return;
      }
      await apiJson(`/api/tasks/${encodeURIComponent(id)}/restore`, {
        method: "POST",
        body: JSON.stringify({ lang: state.lang }),
      });
      showToast(t("toast.restored"));
      await loadState();
    });
  });
}

async function patchTask(taskId, patch) {
  if (state.demoMode) {
    const idx = state.tasks.findIndex((x) => x.id === taskId);
    if (idx >= 0) state.tasks[idx] = { ...state.tasks[idx], ...patch };
    renderAll();
    return;
  }
  await apiJson(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: JSON.stringify({ ...patch, lang: state.lang }),
  });
  await loadState();
}

/* ==================== COMPACT AUTO-SAVING MODEL SETTINGS MODAL ==================== */

function openModelsModal() {
  state.modelsModalOpen = true;
  $("models-save-state").textContent = t("models.autoSaveHint");
  $("models-save-state").className = "save-indicator muted";
  renderModelsModal();
  $("models-backdrop").classList.remove("hidden");
  $("models-modal").classList.remove("hidden");
}

function closeModelsModal() {
  state.modelsModalOpen = false;
  $("models-backdrop").classList.add("hidden");
  $("models-modal").classList.add("hidden");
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

async function openDrawer(taskId) {
  state.selectedTaskId = taskId;
  $("drawer-backdrop").classList.remove("hidden");
  $("task-drawer").classList.remove("hidden");
  $("task-drawer").setAttribute("aria-hidden", "false");
  await renderDrawer(taskId);
}

function closeDrawer() {
  state.selectedTaskId = null;
  $("drawer-backdrop").classList.add("hidden");
  $("task-drawer").classList.add("hidden");
  $("task-drawer").setAttribute("aria-hidden", "true");
}

async function renderDrawer(taskId) {
  const task = state.tasks.find((x) => x.id === taskId);
  if (!task) return;
  const seq = ++state.drawerRenderSeq;
  const qaLevel = task.qaLevel || "L1";
  $("drawer-task-id").textContent = isDevMode()
    ? `${task.id} · ${qaLevel} · Review ${task.reviewRound || 0}/${task.maxReviewRounds || 2}`
    : `${laneLabel(task.status)} · ${t(`qaLevel.short.${qaLevel}`)} · ${formatShortDate(task.updatedAt || task.createdAt)}`;
  $("drawer-title").textContent = taskTitle(task);
  $("drawer-body").innerHTML = `<div class="muted">${isZh() ? "加载中..." : "Loading..."}</div>`;

  const allTargets = state.qaMatrixCfg?.targets || [];
  const selectedSet = new Set(task.qaTargets || []);
  const targetsHtml = allTargets
    .map((tg) => {
      const label = isZh() ? tg.labelZh || tg.label : tg.label;
      return `<label class="chip-check"><input type="checkbox" class="drawer-target-cb" value="${escapeHtml(tg.id)}" ${selectedSet.has(tg.id) ? "checked" : ""}/>${escapeHtml(label)}</label>`;
    })
    .join("");

  let diffHtml = `<div class="muted">${isZh() ? "当前无活跃隔离工作区。" : "No active worktree yet."}</div>`;
  let previews = [];
  if (!state.demoMode) {
    try {
      const diffData = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/diff`);
      if (seq !== state.drawerRenderSeq || state.selectedTaskId !== taskId) return;
      previews = diffData.previews || [];
      if (diffData.repos?.length) {
        diffHtml = diffData.repos
          .map(
            (r) => `<div style="margin-bottom:8px;"><strong>${escapeHtml(r.repoId)}</strong> <span class="mono muted">${escapeHtml(r.baseBranch)} → ${escapeHtml(r.taskBranch)}</span><pre class="code-block">${escapeHtml(r.stat || r.status || "(clean)")}</pre></div>`
          )
          .join("");
      }
      if (diffData.unexpectedSiblingChanges?.length) {
        diffHtml += `<div class="challenge-box" style="margin-top:8px;"><strong>⚠ ${isZh() ? "非目标兄弟仓被修改" : "Untouched sibling repo modified"}:</strong> ${escapeHtml(diffData.unexpectedSiblingChanges.map((x) => x.repoId).join(", "))}</div>`;
      }
    } catch {
      if (seq !== state.drawerRenderSeq || state.selectedTaskId !== taskId) return;
    }
  } else {
    diffHtml = `<pre class="code-block">export-engine/src/print-theme.css | 26 +++++++++++++++++++---\ndesktop-shell/src/pdf-bridge.ts   | 14 +++++++++++-\n2 files changed, 36 insertions(+), 4 deletions(-)</pre>`;
  }

  if (seq !== state.drawerRenderSeq || state.selectedTaskId !== taskId) return;

  const job = latestJobForTask(taskId);
  const events = (job?.tailEvents || []).map(formatStepText).filter(Boolean).slice(-8);
  const streamHtml = job
    ? `<div class="stream-panel">
         <div class="stream-head">
           <span>${job.status === "running" ? `<span class="pulse-dot" style="display:inline-block;margin-right:6px;"></span>` : ""}${escapeHtml(t("stream.recentTitle"))}</span>
           <span class="badge-subtle">${escapeHtml(job.status === "running" ? t("stream.runningBadge") : t("stream.doneBadge"))}</span>
         </div>
         ${events.length ? `<ul class="stream-list">${events.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : `<div class="muted">${escapeHtml(job.lastMessage?.slice(0, 140) || "...")}</div>`}
       </div>`
    : "";

  const previewsHtml = previews.length
    ? `<div class="evidence-section">
         <h3>${escapeHtml(t("preview.heading"))}</h3>
         <div class="media-grid">
           ${previews
             .map(
               (p) => `<div class="media-card"><img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.name)}" class="zoomable" data-cap="${escapeHtml(p.name)}"/><div class="media-caption"><span>${escapeHtml(p.name)}</span></div></div>`
             )
             .join("")}
         </div>
       </div>`
    : "";

  const execProf = getRoleProfile("executor");
  const revProf = getRoleProfile("reviewer");
  const execAdapter = task.executorAdapter || execProf.adapter;
  const execModel = task.executorModel || (execAdapter === execProf.adapter ? execProf.model : "");
  const revAdapter = task.reviewerAdapter || revProf.adapter;
  const revModel = task.reviewerModel || (revAdapter === revProf.adapter ? revProf.model : "");

  const orchestratorPrompt = isZh()
    ? `请使用 duoship-orchestrator 执行任务「${task.id}」（${task.title}），全程用中文汇报。涉及仓库：${(task.repos || []).join(", ") || "自动"}；验收设备：${(task.qaTargets || []).join(", ") || "自动"}。`
    : `Use duoship-orchestrator to execute DuoShip board task "${task.id}" (${task.title}). Respond in English. Affected repos: ${(task.repos || []).join(", ") || "auto"}. QA targets: ${(task.qaTargets || []).join(", ") || "auto"}.`;

  const plainSummary = taskPlainSummary(task);
  const canLand = task.status !== "shipped";
  const canArchive = task.status === "shipped";

  $("drawer-body").innerHTML = `
    ${task.challengeActive ? `<div class="challenge-box"><strong>⚠ ${escapeHtml(t("drawer.challengeTitle"))}</strong></div>` : ""}
    ${plainSummary ? `<div class="plain-callout">${escapeHtml(plainSummary)}</div>` : ""}
    ${streamHtml}
    ${previewsHtml}

    <div class="action-bar">
      <button id="btn-drawer-qa" class="btn ${canLand ? "btn-secondary" : "btn-primary"}">${escapeHtml(t("action.openQa"))}</button>
      ${canLand ? `<button id="btn-drawer-land" class="btn btn-primary">${escapeHtml(t("action.land"))}</button>` : ""}
      ${canLand ? `<button id="btn-drawer-rework" class="btn btn-danger">${escapeHtml(t("action.rework"))}</button>` : ""}
      ${canArchive ? `<button id="btn-drawer-archive" class="btn btn-secondary">${escapeHtml(t("action.archive"))}</button>` : ""}
      <button id="btn-drawer-copy" class="btn btn-ghost dev-only">${escapeHtml(t("action.copyPrompt"))}</button>
    </div>

    <div>
      <div class="field" style="margin-bottom:8px;">${escapeHtml(t("drawer.modelsAssigned"))}</div>
      <div class="models-pills">
        <span class="model-pill"><strong>${isZh() ? "编码" : "Coding"}</strong><span>${escapeHtml(execAdapter)}</span><span class="model-id">${escapeHtml(formatEffectiveModel(execAdapter, execModel))}${execProf.reasoningEffort ? ` · ${escapeHtml(execProf.reasoningEffort)}` : ""}</span></span>
        <span class="model-pill"><strong>${isZh() ? "审校" : "Review"}</strong><span>${escapeHtml(revAdapter)}</span><span class="model-id">${escapeHtml(formatEffectiveModel(revAdapter, revModel))}</span></span>
      </div>
    </div>

    <div>
      <div class="field" style="margin-bottom:8px;">${escapeHtml(t("drawer.qaTargets"))}</div>
      <div class="chip-checks">${targetsHtml || `<span class="muted">local</span>`}</div>
    </div>

    <details class="dev-accordion" ${isDevMode() ? "open" : ""}>
      <summary>${escapeHtml(t("drawer.devDetails"))}</summary>
      <div class="dev-accordion-body">
        <div>
          <div class="field" style="margin-bottom:6px;">${escapeHtml(t("drawer.gitDiff"))}</div>
          ${diffHtml}
        </div>
        <div>
          <div class="field" style="margin-bottom:6px;">${escapeHtml(t("drawer.spec"))}</div>
          <pre class="code-block">${escapeHtml(task.body || "")}</pre>
        </div>
      </div>
    </details>
  `;

  $("drawer-body").querySelectorAll(".zoomable").forEach((img) => {
    img.addEventListener("click", () => {
      $("lightbox-img").src = img.src;
      $("lightbox-cap").textContent = img.dataset.cap || "";
      $("lightbox").classList.remove("hidden");
    });
  });

  $("drawer-body").querySelectorAll(".drawer-target-cb").forEach((cb) => {
    cb.addEventListener("change", async () => {
      const next = [...$("drawer-body").querySelectorAll(".drawer-target-cb:checked")].map((x) => x.value);
      await patchTask(taskId, { qaTargets: next });
    });
  });

  $("btn-drawer-qa").addEventListener("click", () => {
    state.selectedQaTaskId = taskId;
    closeDrawer();
    switchTab("qa");
  });

  const copyBtn = $("btn-drawer-copy");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      await navigator.clipboard.writeText(orchestratorPrompt).catch(() => {});
      showToast(t("toast.copied"));
    });
  }

  const landBtn = $("btn-drawer-land");
  if (landBtn) {
    landBtn.addEventListener("click", async () => {
      landBtn.disabled = true;
      landBtn.textContent = t("action.landing");
      if (state.demoMode) {
        await patchTask(taskId, { status: "shipped", challengeActive: false });
        showFeedbackBanner("ok", `${t("banner.landed")} · ${taskTitle(task)}`);
        closeDrawer();
        return;
      }
      try {
        const res = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/land`, {
          method: "POST",
          body: JSON.stringify({ push: false, lang: state.lang }),
        });
        const detail = (res.landed || []).map((l) => `${l.repoId}@${l.baseBranch} (${l.commit})`).join(", ");
        showFeedbackBanner("ok", `${t("banner.landed")}${detail ? `：${detail}` : ""}`);
        closeDrawer();
        await loadState();
      } catch (err) {
        landBtn.disabled = false;
        landBtn.textContent = t("action.land");
        showFeedbackBanner("fail", `${t("banner.landFailed")}${err.message}`, 12000);
      }
    });
  }

  const reworkBtn = $("btn-drawer-rework");
  if (reworkBtn) {
    reworkBtn.addEventListener("click", async () => {
      const placeholder = isZh() ? "请说明希望 AI 调整的地方：" : "Describe what you want AI to revise:";
      const note = window.prompt(placeholder, "");
      if (!note) return;
      if (state.demoMode) {
        await patchTask(taskId, { status: "coding", challengeActive: false, reviewRound: (task.reviewRound || 0) + 1 });
        showFeedbackBanner("info", t("toast.reworkSent"), 5000);
        return;
      }
      try {
        await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/rework`, {
          method: "POST",
          body: JSON.stringify({ note, lang: state.lang }),
        });
        showFeedbackBanner("info", t("toast.reworkSent"), 5000);
        await loadState();
      } catch (err) {
        showFeedbackBanner("fail", err.message, 10000);
      }
    });
  }

  const archBtn = $("btn-drawer-archive");
  if (archBtn) {
    archBtn.addEventListener("click", async () => {
      if (state.demoMode) {
        const idx = state.tasks.findIndex((x) => x.id === taskId);
        if (idx >= 0) {
          const [removed] = state.tasks.splice(idx, 1);
          state.archivedTasks.unshift({ ...removed, archived: true });
        }
        closeDrawer();
        showToast(t("toast.archived"));
        renderAll();
        return;
      }
      await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/archive`, {
        method: "POST",
        body: JSON.stringify({ lang: state.lang }),
      });
      closeDrawer();
      showFeedbackBanner("info", `${t("toast.archived")} · ${taskTitle(task)}`, 5000);
      await loadState();
    });
  }
}

/* ==================== QA MATRIX VIEW ==================== */

function renderQaTaskOptions() {
  const select = $("qa-task-select");
  const all = [...state.tasks, ...(state.archivedTasks || [])];
  select.innerHTML = all
    .map((task) => {
      const label = isDevMode() ? `${taskTitle(task)} (${task.id})` : taskTitle(task);
      return `<option value="${escapeHtml(task.id)}" ${task.id === state.selectedQaTaskId ? "selected" : ""}>${escapeHtml(label)}</option>`;
    })
    .join("");
}

async function loadQaForTask(taskId) {
  if (!taskId) return null;
  if (state.demoMode) {
    return state.qaDataCache.get(taskId) || { taskId, targets: [], cases: [], cells: {}, summary: { pass: 0, fail: 0, blocked: 0, skipped: 0 } };
  }
  const data = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/qa`);
  state.qaDataCache.set(taskId, data);
  return data;
}

function statusPillLabel(status, durationMs) {
  const sec = isDevMode() && durationMs ? ` ${(durationMs / 1000).toFixed(1)}s` : "";
  if (isDevMode()) return `${status.toUpperCase()}${sec}`;
  return `${t(`qa.status.${status}`)}${sec}`;
}

async function renderQaView() {
  const taskId = state.selectedQaTaskId || state.tasks[0]?.id || state.archivedTasks?.[0]?.id;
  if (!taskId) {
    $("qa-matrix-table").innerHTML = `<p class="muted">${escapeHtml(t("qa.empty"))}</p>`;
    return;
  }
  state.selectedQaTaskId = taskId;
  const qa = await loadQaForTask(taskId);
  const s = qa.summary || { pass: 0, fail: 0, blocked: 0, skipped: 0 };

  $("qa-kpis").innerHTML = `
    <span class="kpi ok">${escapeHtml(t("qa.status.pass"))} ${s.pass}</span>
    <span class="kpi ${s.fail ? "fail" : ""}">${escapeHtml(t("qa.status.fail"))} ${s.fail}</span>
    <span class="kpi warn">${escapeHtml(t("qa.status.skipped"))} ${s.skipped + s.blocked}</span>
  `;

  if (!qa.targets?.length) {
    $("qa-matrix-hint").textContent = "";
    $("qa-matrix-table").innerHTML = `<p class="muted" style="padding:12px 0;">${escapeHtml(t("qa.empty"))}</p>`;
    $("qa-inspector-body").innerHTML = `<p class="muted">${escapeHtml(t("qa.clickHint"))}</p>`;
    $("qa-cell-badge").innerHTML = "";
    return;
  }

  $("qa-matrix-hint").textContent = isZh()
    ? `${qa.targets.length} 台设备 × ${qa.cases.length} 项检查`
    : `${qa.targets.length} device(s) × ${qa.cases.length} check(s)`;

  let html = `<table class="matrix-table"><thead><tr><th>${isZh() ? "检查项" : "Check"}</th>`;
  for (const tg of qa.targets) {
    const label = isZh() ? tg.labelZh || tg.label : tg.label;
    html += `<th>${escapeHtml(label)}${isDevMode() ? `<div class="muted">${escapeHtml(tg.os || "")} ${escapeHtml(tg.arch || "")}</div>` : ""}</th>`;
  }
  html += `</tr></thead><tbody>`;

  let firstPick = null;
  for (const c of qa.cases) {
    html += `<tr><td><strong>${escapeHtml(c.title)}</strong>${isDevMode() ? `<div class="mono muted">${escapeHtml(c.id)}</div>` : ""}</td>`;
    for (const tg of qa.targets) {
      const cell = qa.cells?.[c.id]?.[tg.id];
      if (!cell) {
        html += `<td class="muted">—</td>`;
        continue;
      }
      if (!firstPick || cell.status === "fail") {
        if (!firstPick || firstPick.status !== "fail") firstPick = { caseId: c.id, targetId: tg.id, status: cell.status };
      }
      const isSelected = state.selectedCell?.caseId === c.id && state.selectedCell?.targetId === tg.id;
      html += `<td><button class="cell-btn ${escapeHtml(cell.status)} ${isSelected ? "active" : ""}" data-case="${escapeHtml(c.id)}" data-target="${escapeHtml(tg.id)}">${escapeHtml(statusPillLabel(cell.status, cell.durationMs))}</button></td>`;
    }
    html += `</tr>`;
  }
  html += `</tbody></table>`;
  $("qa-matrix-table").innerHTML = html;

  $("qa-matrix-table").querySelectorAll(".cell-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedCell = { caseId: btn.dataset.case, targetId: btn.dataset.target };
      renderQaView();
    });
  });

  if (!state.selectedCell || !qa.cells?.[state.selectedCell.caseId]?.[state.selectedCell.targetId]) {
    state.selectedCell = firstPick ? { caseId: firstPick.caseId, targetId: firstPick.targetId } : null;
  }
  if (state.selectedCell) {
    renderInspector(qa, state.selectedCell.caseId, state.selectedCell.targetId);
  }
}

function mediaUrl(cell, item) {
  if (item.directUrl || String(item.path).startsWith("data:") || String(item.path).startsWith("http")) {
    return item.path;
  }
  return `${cell.artifactBaseUrl}/${encodeURIComponent(item.path)}`;
}

function renderInspector(qa, caseId, targetId) {
  const cell = qa.cells?.[caseId]?.[targetId];
  if (!cell) return;
  const targetMeta = (qa.targets || []).find((x) => x.id === targetId);
  const targetLabel = targetMeta
    ? isZh()
      ? targetMeta.labelZh || targetMeta.label
      : targetMeta.label
    : targetId;

  $("qa-cell-badge").innerHTML = `<span class="cell-btn ${escapeHtml(cell.status)}">${escapeHtml(statusPillLabel(cell.status, cell.durationMs))}</span>`;

  const plainText = !isZh() && cell.plainStatusEn ? cell.plainStatusEn : cell.plainStatus;
  const plainBox = plainText
    ? `<div class="plain-callout ${cell.status === "fail" ? "fail" : cell.status === "pass" ? "pass" : ""}">${escapeHtml(plainText)}</div>`
    : "";

  const sendBackBtn =
    cell.status === "fail" || cell.status === "blocked"
      ? `<div><button id="btn-qa-send-back" class="btn btn-danger">${escapeHtml(t("qa.sendBack"))}</button></div>`
      : "";

  const gifsHtml = (cell.gifs || []).length
    ? `<div class="evidence-section">
        <h3>${escapeHtml(t("qa.gifs"))}</h3>
        <div class="media-grid">
          ${cell.gifs
            .map((g) => {
              const src = mediaUrl(cell, g);
              const isVideo = /\.(webm|mp4)$/i.test(src) || src.startsWith("data:video/");
              const mediaTag = isVideo
                ? `<video controls autoplay loop muted src="${escapeHtml(src)}"></video>`
                : `<img src="${escapeHtml(src)}" alt="${escapeHtml(g.label)}" class="zoomable" data-cap="${escapeHtml(g.label)}"/>`;
              return `<div class="media-card">${mediaTag}<div class="media-caption"><span>${escapeHtml(g.label)}</span><span class="gif-badge">GIF/REC</span></div></div>`;
            })
            .join("")}
        </div>
      </div>`
    : "";

  const actualShot = (cell.screenshots || []).find((s) => !s.missing);
  const compareHtml =
    cell.baselineUrl && actualShot
      ? `<div class="evidence-section">
          <h3>${escapeHtml(t("qa.baselineCompare"))}</h3>
          <div class="compare-box">
            <div class="compare-labels"><span>${isZh() ? "旧版基线" : "Baseline"}</span><span>${isZh() ? `本次实测 (${targetLabel})` : `Actual (${targetLabel})`}</span></div>
            <div class="compare-stage">
              <img src="${escapeHtml(mediaUrl(cell, actualShot))}" alt="Actual" />
              <img id="compare-baseline" class="compare-baseline" src="${escapeHtml(cell.baselineUrl)}" alt="Baseline" />
              <div id="compare-divider" class="compare-divider"></div>
            </div>
            <input id="compare-range" class="compare-range" type="range" min="0" max="100" value="50" />
          </div>
        </div>`
      : "";

  const shotsHtml = (cell.screenshots || []).length
    ? `<div class="evidence-section">
        <h3>${escapeHtml(t("qa.screenshots"))}</h3>
        <div class="media-grid">
          ${cell.screenshots
            .filter((s) => !s.missing)
            .map((s) => {
              const src = mediaUrl(cell, s);
              return `<div class="media-card"><img src="${escapeHtml(src)}" alt="${escapeHtml(s.label)}" class="zoomable" data-cap="${escapeHtml(s.label)}"/><div class="media-caption"><span>${escapeHtml(s.label)}</span></div></div>`;
            })
            .join("")}
        </div>
      </div>`
    : "";

  const assertionsHtml = (cell.assertions || []).length
    ? `<div class="evidence-section"><h3>${escapeHtml(t("qa.assertions"))}</h3><ul class="assertion-list">${cell.assertions.map((a) => `<li>${escapeHtml(a)}</li>`).join("")}</ul></div>`
    : "";

  const rawErrorText = [cell.error, cell.logExcerpt].filter(Boolean).join("\n\n");
  const errorHtml = rawErrorText
    ? `<details class="dev-accordion" ${isDevMode() ? "open" : ""}>
        <summary>${escapeHtml(t("qa.errorLog"))}</summary>
        <div class="dev-accordion-body"><pre class="code-block">${escapeHtml(rawErrorText)}</pre></div>
      </details>`
    : "";

  $("qa-inspector-body").innerHTML = `
    <div><strong>${escapeHtml(cell.title)}</strong> <span class="muted">(${escapeHtml(targetLabel)})</span></div>
    ${plainBox}
    ${sendBackBtn}
    ${compareHtml}
    ${gifsHtml}
    ${shotsHtml}
    ${assertionsHtml}
    ${errorHtml}
  `;

  const range = $("compare-range");
  if (range) {
    range.addEventListener("input", () => {
      const pct = Number(range.value);
      $("compare-baseline").style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
      $("compare-divider").style.left = `${pct}%`;
    });
  }

  $("qa-inspector-body").querySelectorAll(".zoomable").forEach((img) => {
    img.addEventListener("click", () => {
      $("lightbox-img").src = img.src;
      $("lightbox-cap").textContent = img.dataset.cap || "";
      $("lightbox").classList.remove("hidden");
    });
  });

  const sb = $("btn-qa-send-back");
  if (sb) {
    sb.addEventListener("click", async () => {
      const note = isZh()
        ? `[验收未通过 ${targetLabel} / ${caseId}] ${cell.error || "请查看对比截图修复"}`
        : `[QA FAIL on ${targetId} / ${caseId}] ${cell.error || "See screenshot/GIF evidence"}`;
      if (state.demoMode) {
        await patchTask(qa.taskId, { status: "coding" });
        showFeedbackBanner("info", t("toast.reworkSent"), 5000);
        return;
      }
      await apiJson(`/api/tasks/${encodeURIComponent(qa.taskId)}/rework`, {
        method: "POST",
        body: JSON.stringify({ note, lang: state.lang }),
      });
      showFeedbackBanner("info", t("toast.reworkSent"), 5000);
      await loadState();
    });
  }
}

/* ==================== PEER MESH & DEVICES VIEW ==================== */

async function renderNodesView() {
  let payload = state.nodes;
  if (!state.demoMode) {
    try {
      payload = await apiJson("/api/nodes");
      state.nodes = payload;
    } catch {
      payload = { self: "local", nodes: [] };
    }
  }
  const nodes = payload?.nodes || [];
  const grid = $("nodes-grid");

  const singleBanner =
    nodes.length <= 1
      ? `<div class="panel" style="grid-column:1/-1;"><div class="muted">${escapeHtml(t("nodes.singleTip"))}</div></div>`
      : "";

  grid.innerHTML =
    singleBanner +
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
            ${n.error ? `<div class="muted" style="color:var(--fail)">${escapeHtml(n.error)}</div>` : ""}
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

function openNewTaskModal() {
  const repos = state.project?.repos || [];
  $("modal-repos-checks").innerHTML = repos.length
    ? repos
        .map(
          (r) => `<label class="chip-check"><input type="checkbox" name="repos" value="${escapeHtml(r.id)}"/>${escapeHtml(r.id)}</label>`
        )
        .join("")
    : `<span class="muted">Single repo (auto)</span>`;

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
  $("modal-backdrop").classList.remove("hidden");
  $("new-task-modal").classList.remove("hidden");
}

function closeNewTaskModal() {
  $("modal-backdrop").classList.add("hidden");
  $("new-task-modal").classList.add("hidden");
  $("new-task-form").reset();
}

/* ==================== NAVIGATION & EVENTS ==================== */

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".tab").forEach((el) => el.classList.toggle("active", el.dataset.tab === tab));
  document.querySelectorAll(".view").forEach((el) => el.classList.add("hidden"));
  $(`view-${tab}`).classList.remove("hidden");
  if (tab === "qa") renderQaView();
  if (tab === "nodes") renderNodesView();
}

function bindEvents() {
  document.querySelectorAll(".tab").forEach((el) => {
    el.addEventListener("click", () => switchTab(el.dataset.tab));
  });

  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.viewMode = btn.dataset.viewMode;
      localStorage.setItem("duoship_view_mode", state.viewMode);
      renderAll();
    });
  });

  $("btn-lang").addEventListener("click", () => {
    state.lang = isZh() ? "en-US" : "zh-CN";
    localStorage.setItem("duoship_lang", state.lang);
    renderAll();
  });

  $("btn-close-feedback").addEventListener("click", () => $("feedback-banner").classList.add("hidden"));
  $("btn-open-models").addEventListener("click", openModelsModal);
  $("btn-close-models").addEventListener("click", closeModelsModal);
  $("models-backdrop").addEventListener("click", closeModelsModal);

  $("btn-toggle-archive").addEventListener("click", () => {
    state.showArchive = !state.showArchive;
    renderBoard();
  });

  $("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderBoard();
  });
  $("date-filter").addEventListener("change", (e) => {
    state.dateFilter = e.target.value;
    renderBoard();
  });
  $("priority-filter").addEventListener("change", (e) => {
    state.priorityFilter = e.target.value;
    renderBoard();
  });

  $("qa-task-select").addEventListener("change", (e) => {
    state.selectedQaTaskId = e.target.value;
    state.selectedCell = null;
    renderQaView();
  });

  $("btn-export-html").addEventListener("click", async () => {
    const taskId = state.selectedQaTaskId;
    if (!taskId) return;
    if (state.demoMode) {
      showToast(t("toast.exported") + " (Demo)");
      return;
    }
    try {
      const res = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/export`, { method: "POST" });
      showFeedbackBanner("ok", t("toast.exported"), 5000);
      if (res.downloadUrl) window.open(res.downloadUrl, "_blank");
    } catch (err) {
      showFeedbackBanner("fail", err.message, 8000);
    }
  });

  $("btn-refresh-nodes").addEventListener("click", () => renderNodesView());
  $("btn-new-task").addEventListener("click", openNewTaskModal);
  $("btn-close-modal").addEventListener("click", closeNewTaskModal);
  $("btn-cancel-modal").addEventListener("click", closeNewTaskModal);
  $("modal-backdrop").addEventListener("click", closeNewTaskModal);
  $("btn-close-drawer").addEventListener("click", closeDrawer);
  $("drawer-backdrop").addEventListener("click", closeDrawer);
  $("btn-close-lightbox").addEventListener("click", () => $("lightbox").classList.add("hidden"));
  $("lightbox").addEventListener("click", (e) => {
    if (e.target.id === "lightbox") $("lightbox").classList.add("hidden");
  });

  $("new-task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const payload = {
      title: form.title.value.trim(),
      description: form.description.value.trim(),
      priority: form.priority.value,
      qaLevel: form.qaLevel.value,
      executorAdapter: form.executorAdapter.value.trim(),
      executorModel: form.executorModel.value.trim(),
      reviewerAdapter: form.reviewerAdapter.value.trim(),
      reviewerModel: form.reviewerModel.value.trim(),
      repos: [...form.querySelectorAll('input[name="repos"]:checked')].map((x) => x.value),
      qaTargets: [...form.querySelectorAll('input[name="qaTargets"]:checked')].map((x) => x.value),
      lang: state.lang,
    };
    if (state.demoMode) {
      state.tasks.unshift({
        id: `demo-${Date.now().toString(36)}`,
        status: "backlog",
        reviewRound: 0,
        maxReviewRounds: 2,
        challengeActive: false,
        updatedAt: new Date().toISOString(),
        plainSummary: payload.description || payload.title,
        body: isZh() ? `## 目标\n${payload.description || payload.title}` : `## Objective\n${payload.description || payload.title}`,
        ...payload,
      });
      closeNewTaskModal();
      renderAll();
      return;
    }
    await apiJson("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
    closeNewTaskModal();
    await loadState();
  });
}

bindEvents();
loadState().then(connectSse);

import { createDemoWorkspaces } from "./demo-data.js";
import { DICT } from "./i18n.js";
import { createFlowEditor } from "./flow-editor.js";
import { BUILTIN_FLOWS, flowPrompt, needsShipGate, resolveTaskFlow, stepStatus } from "./flow-state.js";

import { artifactUrl, setText, workbenchUrl } from "./dom.js";
import { ACTIVE_STATUSES, createBoardView } from "./board-view.js";
import { createLightbox } from "./lightbox.js";
import { createWorkbenchControls } from "./workbench-controls.js";
import { createProjectSwitcher } from "./project-switcher.js";
import { createTaskSheet } from "./task-sheet.js";
const requestedTab = new URLSearchParams(location.search).get("tab");
const state = {
  lang: localStorage.getItem("duoship_lang") || (navigator.language.startsWith("zh") ? "zh-CN" : "en-US"),
  viewMode: localStorage.getItem("duoship_view_mode") || "simple",
  tab: ["nodes", "flows"].includes(requestedTab) ? requestedTab : "board",
  layout: localStorage.getItem("duoship_layout") === "list" ? "list" : "board",
  activity: new Map(),
  showArchive: false,
  demoMode: false,
  relay: Boolean(document.querySelector('meta[name="duoship-relay"]')),
  hub: false,
  project: null,
  qaMatrixCfg: null,
  detectedDefaults: {},
  availableAdapters: ["codex", "custom"],
  tasks: [],
  flows: [...BUILTIN_FLOWS],
  archivedTasks: [],
  liveJobs: [],
  nodes: null,
  connectionMode: "",
  demoBundle: null,
  demoWorkspaces: null,
  projectId: "",
  projectChangePending: false,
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
  return new Intl.DateTimeFormat(state.lang, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(d);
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

function showFeedbackBanner(kind, message, durationMs = 9000, launchTask = null) {
  const el = $("feedback-banner");
  el.className = `feedback-banner ${kind}`;
  $("feedback-banner-text").textContent = message;
  const copy = $("btn-copy-feedback");
  copy.hidden = !launchTask;
  copy.onclick = launchTask ? () => copyText(launchPrompt(launchTask)).catch((error) => showToast(error.message)) : null;
  el.classList.remove("hidden");
  clearTimeout(showFeedbackBanner._timer);
  if (durationMs > 0) {
    showFeedbackBanner._timer = setTimeout(() => el.classList.add("hidden"), durationMs);
  }
}

function applyViewMode() {
  const shell = $("app");
  shell.classList.toggle("mode-simple", !isDevMode());
  shell.classList.toggle("mode-dev", isDevMode());
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    const active = btn.dataset.viewMode === state.viewMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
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
  document.querySelectorAll("[data-i18n-label]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nLabel));
  });
  if (state.demoMode) {
    setText($("live-sync-label"), t("status.demo"));
  }
  updateTopbarModelPill();
  projectSwitcher.render();
}

function getUiToken() {
  if (state.relay) return "";
  const urlToken = new URLSearchParams(window.location.search).get("token");
  if (urlToken) {
    localStorage.setItem("duoship_ui_token", urlToken);
    return urlToken;
  }
  return localStorage.getItem("duoship_ui_token") || "";
}

let relayLoginRequired = false;
function detectRelay(response) {
  if (response.headers.get("X-DuoShip-Relay") !== "1") return;
  state.relay = true;
  $("relay-sign-out").hidden = false;
  if (response.status === 401 && !relayLoginRequired) {
    relayLoginRequired = true;
    location.replace(workbenchUrl("/login"));
  }
}

async function apiJson(url, opts = {}) {
  const token = getUiToken();
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (state.projectId && !url.startsWith("/api/state") && !url.startsWith("/api/projects")) {
    headers["X-DuoShip-Project"] = state.projectId;
  }
  const resp = await fetch(workbenchUrl(url), { ...opts, headers });
  detectRelay(resp);
  const data = await resp.json();
  if (state.relay && resp.status === 503 && data.bridgeConnected === false && !state.project) {
    location.replace(workbenchUrl("/"));
  }
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

let boardRequest = 0;
let jobsRequest = 0;

function resetProjectView() {
  closeDrawer();
  if (sheet) finishDrawerClose();
  if ($("new-task-modal").open) closeNewTaskModal();
  flowEditor.close();
  if ($("models-modal").open) closeModelsModal();
  state.modelsModalOpen = false;
  clearTimeout(state.modelsSaveTimer);
  state.activity.clear();
  state.showArchive = false;
  state.nodes = null;
  timelineRequests.clear();
  ++jobsRequest;
  $("feedback-banner").classList.add("hidden");
}

async function loadState(initial = false, requestedProject = null) {
  const forceDemo = location.protocol === "file:" || new URLSearchParams(location.search).get("demo") === "1";
  if (!forceDemo) {
    const request = ++boardRequest;
    try {
      const data = await apiJson("/api/state?summary=1");
      if (request !== boardRequest) return;
      if (data.demo) return enableDemoMode();
      const switched = state.projectId && state.projectId !== data.projectId;
      if (switched) resetProjectView();
      state.projectId = data.projectId;
      state.connectionMode = data.connectionMode;
      state.hub = Boolean(data.hub);
      projectSwitcher.render(data.projects || requestedProject);
      state.demoMode = false;
      if (!state.modelsModalOpen) state.project = data.project;
      else if (state.project) state.project.repos = data.project?.repos || state.project.repos;
      state.qaMatrixCfg = data.qaMatrix;
      state.detectedDefaults = data.detectedDefaults || {};
      state.availableAdapters = data.availableAdapters || state.availableAdapters;
      state.tasks = data.tasks || [];
      state.flows = data.flows || [...BUILTIN_FLOWS];
      state.archivedTasks = data.archivedTasks || [];
      if (initial || switched) state.liveJobs = data.liveJobs || [];
      $("demo-banner").classList.add("hidden");
      $("mode-badge").textContent = data.project?.mode || "single";
      renderAll();
      if (initial || switched) void refreshTimelines(null, false);
      return;
    } catch (error) {
      if (requestedProject) throw error;
      if (!initial) {
        showToast(error.message);
        return;
      }
      if (state.relay) showToast(error.message);
    }
  }
  if (state.relay && !forceDemo) return;
  if (forceDemo && location.protocol !== "file:") {
    // 演示模式无需读取工作台数据，仍保留中继登录态的退出入口。
    void fetch(workbenchUrl("/"), { method: "HEAD" }).then(detectRelay).catch(() => {});
  }
  enableDemoMode();
}

function enableDemoMode(id) {
  if (!state.demoWorkspaces) state.demoWorkspaces = createDemoWorkspaces();
  const workspaces = state.demoWorkspaces;
  if (id && workspaces.bundles.has(id) && id !== workspaces.activeId) {
    state.demoBundle.tasks = state.tasks;
    state.demoBundle.archivedTasks = state.archivedTasks;
    resetProjectView();
    workspaces.activeId = id;
  }
  state.demoBundle = workspaces.bundles.get(workspaces.activeId);
  state.demoMode = true;
  state.project = state.demoBundle.project;
  state.qaMatrixCfg = state.demoBundle.qaMatrix;
  state.detectedDefaults = state.demoBundle.detectedDefaults || {};
  state.availableAdapters = state.demoBundle.availableAdapters || state.availableAdapters;
  state.tasks = state.demoBundle.tasks;
  state.flows = state.demoBundle.flows ||= [...BUILTIN_FLOWS];
  state.archivedTasks = state.demoBundle.archivedTasks || [];
  state.liveJobs = state.demoBundle.liveJobs || [];
  state.nodes = state.demoBundle.nodes;
  for (const task of state.tasks) state.activity.set(task.id, demoTimeline(task.id));
  $("demo-banner").classList.remove("hidden");
  $("mode-badge").textContent = state.project.mode;
  projectSwitcher.render(workspaces);
  renderAll();
}

let hasConnectedSse = false;
async function reconnectRelaySse() {
  if (relayLoginRequired) return;
  const response = await fetch(workbenchUrl("/api/state?summary=1")).catch(() => null);
  if (response) detectRelay(response);
  if (relayLoginRequired) return;
  if (response?.status === 200) connectSse();
  else setTimeout(reconnectRelaySse, 3000);
}

function connectSse() {
  if (state.demoMode || relayLoginRequired) return;
  const token = getUiToken();
  const url = workbenchUrl("/api/events");
  if (token) url.searchParams.set("token", token);
  const source = new EventSource(url);
  source.onopen = () => {
    $("live-indicator").classList.remove("is-offline");
    setText($("live-sync-label"), t("status.live"));
    if (hasConnectedSse || (state.relay && !state.project)) {
      void loadState();
      void refreshJobs();
      void refreshTimelines(null);
    }
    hasConnectedSse = true;
  };
  source.onerror = () => {
    $("live-indicator").classList.add("is-offline");
    setText($("live-sync-label"), t("live.offline"));
    if (state.relay && source.readyState === EventSource.CLOSED) {
      // 完全关闭的连接只启动一轮探测，以区分会话失效与桥接离线。
      source.onerror = null;
      void reconnectRelaySse();
    }
  };
  source.addEventListener("nodes_changed", () => {
    if (state.tab === "nodes") void renderNodesView();
    if (state.hub && sheet && findSheetTask(sheet)?.worktreeNode) void refreshDiff(sheet);
  });
  source.addEventListener("job_delta", (event) => {
    void refreshJobs();
    const { taskIds, projectId } = JSON.parse(event.data);
    if (projectId && projectId !== state.projectId) return;
    if (sheet && (!taskIds || taskIds.includes(sheet.id))) void refreshTimeline(sheet.id);
  });
  source.addEventListener("timeline_delta", (event) => {
    const { taskIds, projectId } = JSON.parse(event.data);
    if (projectId && projectId !== state.projectId) return;
    void refreshTimelines(taskIds);
    if (sheet && (!taskIds || taskIds.includes(sheet.id))) void refreshDeliverables(sheet);
  });
  source.addEventListener("board_changed", async (event) => {
    const { projectId } = JSON.parse(event.data);
    if (state.hub && projectId && projectId !== state.projectId) return;
    if (state.projectChangePending) return;
    await loadState();
    void refreshTimelines(null);
    if (sheet) {
      void refreshDeliverables(sheet);
      if (state.hub && findSheetTask(sheet)?.worktreeNode) void refreshDiff(sheet);
    }
  });
}

async function refreshJobs() {
  const request = ++jobsRequest;
  try {
    const { jobs } = await apiJson("/api/jobs?active=1");
    if (request !== jobsRequest) return;
    state.liveJobs = jobs;
    renderLiveActivityBanner();
  } catch (error) {
    showToast(error.message);
  }
}

function refreshTimelines(ids, includeSheet = true) {
  const candidates = new Set(state.tasks.filter((task) => ACTIVE_STATUSES.includes(task.status)).map((task) => task.id));
  if (includeSheet && sheet) candidates.add(sheet.id);
  return Promise.all([...candidates].filter((id) => !ids || ids.includes(id)).map(refreshTimeline));
}

function renderAll() {
  applyViewMode();
  applyI18n();
  renderBoard();
  if (state.tab === "flows") flowEditor.render();
  if ($("new-task-modal").open) updateFlowPicker();
  if (state.tab === "nodes") void renderNodesView();
  if (sheet) {
    renderCurrentSheet();
    if (sheet?.timeline) sheet.view.patchTimeline(sheet.timeline, true);
    if (sheet?.diff) sheet.view.patchDiff(sheet.diff);
  }
}

async function patchTask(taskId, patch) {
  if (state.demoMode) {
    const idx = state.tasks.findIndex((x) => x.id === taskId);
    if (idx >= 0) {
      const task = state.tasks[idx];
      const next = { ...task, ...patch };
      if (task.currentStepId && patch.currentStepId === undefined && patch.status && patch.status !== task.status) {
        next.currentStepId = patch.status === "backlog" ? undefined :
          resolveTaskFlow({ ...next, currentStepId: undefined }, state.flows).step.id;
      }
      state.tasks[idx] = next;
    }
    state.demoBundle.tasks = state.tasks;
    renderAll();
    return;
  }
  await apiJson(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: JSON.stringify({ ...patch, lang: state.lang }),
  });
  await loadState();
}

const lightbox = createLightbox($("lightbox"), t);
let sheet;
const timelineRequests = new Map();

function launchPrompt(task, resume = false) {
  return `${launchBrief(task, resume)}\n\n${flowPrompt(task, state.flows, isZh())}`;
}

function launchBrief(task, resume) {
  if (task.taskKind === "artifact") {
    return isZh()
      ? `请用 duoship-orchestrator ${resume ? "继续" : "启动"}内容产物任务「${task.id}」（${task.title}）。请用中文汇报，按任务要求制作、登记和盲审产物。`
      : `${resume ? "Resume" : "Run"} the artifact task "${task.id}" (${task.title}) with duoship-orchestrator. Create, register, and review the deliverables using the task brief.`;
  }
  if (isZh()) {
    return `请用 duoship-orchestrator ${resume ? "继续" : "启动"}工作台任务「${task.id}」（${task.title}），全程用中文汇报。涉及仓库：${task.repos?.join("、") || "自动确定"}。验收设备：${task.qaTargets?.join("、") || "自动确定"}。`;
  }
  return `${resume ? "Resume" : "Run"} DuoShip workbench task "${task.id}" (${task.title}) using duoship-orchestrator. Respond in English. Repos: ${task.repos?.join(", ") || "auto"}. QA targets: ${task.qaTargets?.join(", ") || "auto"}.`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    throw new Error(t("workbench.copyError"));
  }
  showToast(t("toast.copied"));
}

function demoTimeline(id) {
  return {
    stages: state.demoBundle.timelines[id] || [{
      id: "plan", phase: "plan", status: "passed",
    }],
    qa: state.demoBundle.qaReports[id],
  };
}

function renderCurrentSheet() {
  if (!sheet) return;
  const task = [...state.tasks, ...state.archivedTasks].find(({ id }) => id === sheet.id);
  if (!task) {
    closeDrawer();
    return;
  }
  sheet.view.patchTask(task, state.qaMatrixCfg?.targets || [], taskPlainSummary(task));
}

function openDrawer(id) {
  if (sheet?.id === id) return;
  sheet = { id, opener: document.activeElement };
  sheet.view = createTaskSheet($("drawer-body"), {
    t, lang: () => state.lang, isDev: isDevMode, lightbox, taskTitle, formatStep: formatStepText, formatDate: formatShortDate,
    resolveUrl: (raw) => artifactUrl(raw, { demo: state.demoMode, token: getUiToken(), projectId: state.projectId }),
    artifactMediaUrl: (task, item) => {
      if (state.demoMode) return artifactUrl(item.url, { demo: true });
      if (!item.path) return "";
      const name = item.path.split("/").map(encodeURIComponent).join("/");
      return artifactUrl(`/api/tasks/${encodeURIComponent(task.id)}/deliverables/file/${name}`, {
        token: getUiToken(), projectId: state.projectId,
      });
    },
    hooks: () => state.project?.deliveryHooks || {},
    flows: () => state.flows,
    onAction: sheetAction, onTargets: (qaTargets) => patchTask(id, { qaTargets }),
    onMove: (status) => patchTask(id, { status }),
    title: $("drawer-title"), meta: $("drawer-task-id"), stepper: $("pipeline-progress"),
  });
  renderCurrentSheet();
  if (!sheet) return;
  if (!$("task-drawer").open) $("task-drawer").showModal();
  $("btn-close-drawer").focus();
  void refreshTimeline(id);
  if (findSheetTask(sheet)?.taskKind === "artifact") void refreshDeliverables(sheet);
  else void refreshDiff(sheet);
}

function closeDrawer() {
  if ($("task-drawer").open) $("task-drawer").close();
}

function finishDrawerClose() {
  const old = sheet;
  sheet = null;
  $("drawer-body").replaceChildren();
  const card = old?.opener?.isConnected ? old.opener
    : [...document.querySelectorAll("[data-id]")].find((item) => item.dataset.id === old?.id);
  (card?.querySelector?.(".card-open") || card)?.focus?.();
}

async function refreshTimeline(id) {
  const current = sheet?.id === id ? sheet : null;
  const ticket = Symbol(id);
  timelineRequests.set(id, ticket);
  try {
    const data = state.demoMode ? demoTimeline(id) : await apiJson(`/api/tasks/${encodeURIComponent(id)}/timeline`);
    if (timelineRequests.get(id) !== ticket) return;
    state.activity.set(id, data);
    renderLiveActivityBanner();
    if (!current || sheet !== current) return;
    const changed = current.revision !== undefined && current.revision !== data.diffRevision;
    current.revision = data.diffRevision;
    current.timeline = data;
    current.view.patchTimeline(data);
    if (changed && findSheetTask(current)?.taskKind !== "artifact") void refreshDiff(current);
  } catch (error) {
    if (current && sheet === current && timelineRequests.get(id) === ticket) current.view.setFeedback(error.message, true);
  } finally {
    if (timelineRequests.get(id) === ticket) timelineRequests.delete(id);
  }
}

async function refreshDiff(current) {
  const ticket = Symbol();
  current.diffTicket = ticket;
  try {
    const data = state.demoMode ? state.demoBundle.diffs?.[current.id] || { repos: [] }
      : await apiJson(`/api/tasks/${encodeURIComponent(current.id)}/diff?full=1`);
    if (sheet === current && current.diffTicket === ticket) {
      current.diff = data;
      current.view.patchDiff(data);
    }
  } catch (error) {
    if (sheet === current && current.diffTicket === ticket) current.view.setFeedback(error.message, true);
  }
}

function findSheetTask(current) {
  return [...state.tasks, ...state.archivedTasks].find(({ id }) => id === current?.id);
}

async function refreshDeliverables(current) {
  if (findSheetTask(current)?.taskKind !== "artifact") return;
  const ticket = Symbol();
  current.deliverablesTicket = ticket;
  try {
    const data = state.demoMode ? state.demoBundle.deliverables?.[current.id] || { manifest: null }
      : await apiJson(`/api/tasks/${encodeURIComponent(current.id)}/deliverables?verify=${isDevMode() ? "1" : "0"}`);
    if (sheet === current && current.deliverablesTicket === ticket) current.view.patchDeliverables(data);
  } catch (error) {
    if (sheet === current && current.deliverablesTicket === ticket) {
      current.view.patchDeliverables({ error: `${t("artifact.loadError")} ${error.message}` });
    }
  }
}

async function sheetAction(action, task, value) {
  if (action === "launch" || action === "resume") return copyText(launchPrompt(task, action === "resume"));
  if (action === "copy") return copyText(value);
  const base = `/api/tasks/${encodeURIComponent(task.id)}`;
  if (state.demoMode) {
    if (action === "flow") {
      const { flow, index, step } = resolveTaskFlow(task, state.flows);
      const following = flow.steps[index + 1];
      if (!following && needsShipGate(task, flow)) {
        throw new Error(t("flows.useShippingGate"));
      }
      const stages = state.demoBundle.timelines[task.id] ||= [];
      stages.push({ id: `flow-${stages.length}`, stepId: step.id, phase: step.phase, status: "passed",
        title: step.title, titleZh: step.titleZh });
      await patchTask(task.id, { flowId: flow.id, currentStepId: following?.id || step.id,
        status: following ? stepStatus(following) : "shipped" });
      await refreshTimeline(task.id);
      return;
    }
    if (action === "archive" || action === "restore") {
      const from = action === "archive" ? state.tasks : state.archivedTasks;
      const to = action === "archive" ? state.archivedTasks : state.tasks;
      const idx = from.findIndex((item) => item.id === task.id);
      if (idx >= 0) from.splice(idx, 1);
      to.unshift({ ...task, archived: action === "archive" });
      closeDrawer();
      showToast(t(action === "archive" ? "toast.archived" : "toast.restored"));
    }
    if (action === "complete") {
      const stages = state.demoBundle.timelines[task.id] ||= [];
      stages.push({ id: `complete-${stages.length}`, phase: "land", status: "passed",
        summaryZh: "已确认完成并标记为已上线。", summary: "Marked shipped after confirmation." });
      await patchTask(task.id, { status: "shipped", challengeActive: false, worktreeDir: "" });
      await refreshTimeline(task.id);
      showToast(t("toast.shipped"));
      return;
    }
    if (["land", "deliver", "revision"].includes(action)) {
      const note = typeof value === "string" ? value : [value?.timecode && `[${value.timecode}]`, value?.note].filter(Boolean).join(" ");
      const shipping = action !== "revision";
      const content = action === "deliver";
      const stages = state.demoBundle.timelines[task.id] ||= [];
      stages.push(shipping
        ? { id: "land-demo", phase: "land", status: "passed",
          summaryZh: content ? "交付完成。" : "已合入通过验收的改动。", summary: content ? "Delivery complete." : "Merged the approved changes." }
        : { id: `revision-${stages.length}`, phase: "review", status: "info", titleZh: "已提出修改意见",
          title: "Revision requested", summary: note, events: [{ seq: 1, text: note }] });
      if (!shipping && state.demoBundle.deliverables?.[task.id]) state.demoBundle.deliverables[task.id].reviewPassed = false;
      await patchTask(task.id, shipping ? { status: "shipped" }
        : { status: "coding", challengeActive: false, reviewRound: (task.reviewRound || 0) + 1 });
      await refreshTimeline(task.id);
      if (sheet) await refreshDeliverables(sheet);
      return { reworkPrompt: action === "revision" ? `${launchPrompt(task, true)}\n${note}` : "" };
    }
    if (action === "export") return downloadDemo(task);
    renderAll();
    return;
  }
  const result = await apiJson(`${base}/${action === "revision" ? "rework" : action}`, {
    method: "POST",
    body: JSON.stringify({ ...(typeof value === "object" ? value : { note: value }), lang: state.lang, requireReady: ["land", "deliver"].includes(action) }),
  });
  if (action === "export") {
    const url = artifactUrl(result.downloadUrl, { token: getUiToken() });
    if (!url) throw new Error(t("workbench.exportError"));
    download(url, `${task.id}-report.html`);
    return result;
  }
  if (action === "archive" || action === "restore") closeDrawer();
  if (action === "archive") showToast(t("toast.archived"));
  if (action === "restore") showToast(t("toast.restored"));
  if (action === "complete") showToast(t("toast.shipped"));
  await loadState();
  if (sheet?.id === task.id) {
    await refreshTimeline(task.id);
    await refreshDeliverables(sheet);
  }
  return result;
}

function download(url, filename) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
}

function downloadDemo(task) {
  const report = state.demoBundle.qaReports[task.id];
  const title = escapeHtml(taskTitle(task));
  const rows = report.targets.map((target) => `<li>${escapeHtml(target.label)} · ${escapeHtml(t(`qa.status.${target.status}`))}</li>`).join("");
  const url = URL.createObjectURL(new Blob([`<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1><ul>${rows}</ul>`], { type: "text/html" }));
  download(url, `${task.id}-report.html`);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".tab").forEach((el) => {
    const active = el.dataset.tab === tab;
    el.classList.toggle("active", active);
    el.setAttribute("aria-pressed", String(active));
  });
  const url = new URL(location.href);
  if (tab === "board") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  if (location.protocol !== "file:") history.replaceState(null, "", url);
  document.querySelectorAll(".view").forEach((el) => el.classList.add("hidden"));
  $(`view-${tab}`).classList.remove("hidden");
  if (tab === "nodes") renderNodesView();
  if (tab === "flows") flowEditor.render();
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
      if (sheet) void refreshDeliverables(sheet);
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
  $("models-modal").addEventListener("close", () => { state.modelsModalOpen = false; });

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

  for (const option of $("layout-switch").querySelectorAll("button")) {
    option.addEventListener("click", () => {
      state.layout = option.dataset.layout;
      localStorage.setItem("duoship_layout", state.layout);
      renderBoard();
    });
  }

  bindDeviceControls(() => workbenchUrl("/").href);
  $("btn-refresh-nodes").addEventListener("click", () => renderNodesView());
  $("btn-new-task").addEventListener("click", openNewTaskModal);
  $("btn-close-modal").addEventListener("click", closeNewTaskModal);
  $("btn-cancel-modal").addEventListener("click", closeNewTaskModal);
  $("new-task-modal").addEventListener("close", () => {
    $("new-task-form").reset();
    $("new-task-error").hidden = true;
  });
  $("btn-close-drawer").addEventListener("click", closeDrawer);
  $("task-drawer").addEventListener("close", finishDrawerClose);
  $("task-drawer").addEventListener("click", (event) => {
    if (event.target === $("task-drawer")) closeDrawer();
  });

  $("new-task-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = new FormData(form);
    const payload = Object.fromEntries(["title", "description", "priority", "qaLevel", "executorAdapter",
      "executorModel", "reviewerAdapter", "reviewerModel"].map((key) => [key, String(data.get(key) || "").trim()]));
    payload.taskKind = data.get("taskKind") || "code";
    payload.flowId = data.get("flowId");
    Object.assign(payload, { repos: payload.taskKind === "code" ? data.getAll("repos") : [],
      qaTargets: data.getAll("qaTargets"), lang: state.lang });
    if (payload.taskKind === "artifact") {
      payload.artifactDir = String(data.get("artifactDir") || "").trim();
      payload.deliveryHook = String(data.get("deliveryHook") || "");
    }
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const task = state.demoMode ? {
        id: `demo-${Date.now().toString(36)}`, status: "backlog", reviewRound: 0, maxReviewRounds: 2,
        updatedAt: new Date().toISOString(), plainSummary: payload.description || payload.title,
        body: payload.description, ...payload,
      } : await apiJson("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
      closeNewTaskModal();
      if (state.demoMode) {
        state.tasks.unshift(task);
        renderAll();
      } else {
        await loadState();
      }
      showFeedbackBanner("ok", t("workbench.created").replace("{title}", taskTitle(task)), 0, task);
    } catch (error) {
      const feedback = $("new-task-error");
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally {
      submit.disabled = false;
    }
  });
}

const { renderBoard, renderLiveActivityBanner } = createBoardView({
  state, $, t, isZh, isDevMode, taskTitle, taskPlainSummary, formatStepText, formatShortDate,
  escapeHtml, apiJson, openDrawer, patchTask, onCardAction: sheetAction, showToast, showFeedbackBanner, loadState, renderAll,
});
const { updateTopbarModelPill, openModelsModal, closeModelsModal, renderNodesView, bindDeviceControls, openNewTaskModal, closeNewTaskModal, updateFlowPicker } =
  createWorkbenchControls({ state, $, t, isZh, isDevMode, escapeHtml, apiJson, showToast, copyText });

const flowEditor = createFlowEditor({ state, $, t, isZh, apiJson, loadState, renderAll, showToast });

async function switchLiveProject(url, method, body) {
  state.projectChangePending = true;
  try {
    const registry = await apiJson(url, { method, body: JSON.stringify(body) });
    await loadState(false, registry);
  } finally {
    state.projectChangePending = false;
  }
}

const projectSwitcher = createProjectSwitcher({
  $, t, isHub: () => state.hub,
  read: () => state.demoMode ? state.demoWorkspaces : apiJson("/api/projects"),
  select: (id) => state.demoMode ? enableDemoMode(id) : switchLiveProject("/api/projects/active", "PUT", { id }),
  add: (input) => {
    if (!state.demoMode) return switchLiveProject("/api/projects", "POST", input);
    if (!input.path) throw new Error(t("projects.folderRequired"));
    const workspaces = state.demoWorkspaces;
    const registered = workspaces.projects.find(({ path }) => path === input.path);
    if (registered) return enableDemoMode(registered.id);
    const id = `demo-${Date.now().toString(36)}`;
    const name = input.name || input.path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || t("projects.defaultName");
    workspaces.projects.push({ id, name, path: input.path });
    workspaces.bundles.set(id, { ...workspaces.bundles.get("demo-content"), project: { name, mode: "polyrepo" },
      flows: [...BUILTIN_FLOWS], tasks: [], archivedTasks: [], timelines: {}, deliverables: {} });
    enableDemoMode(id);
  },
});

bindEvents();
switchTab(state.tab);
loadState(true).then(connectSse);

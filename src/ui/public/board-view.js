import { setText, translated } from "./dom.js";
import { defaultFlowId, flowLabel, needsShipGate, resolveTaskFlow } from "./flow-state.js";

export const ACTIVE_STATUSES = ["coding", "review", "testing"];
export const BOARD_LANES = ["backlog", "coding", "needs_human", "shipped"];

export function taskLane(status) {
  return ACTIVE_STATUSES.includes(status) ? "coding" : status;
}

export function createBoardView(options) {
  const { state, $, t, isZh, isDevMode, taskTitle, taskPlainSummary, formatStepText, formatShortDate,
    escapeHtml, apiJson, openDrawer, patchTask, onCardAction, showToast, showFeedbackBanner, loadState, renderAll } = options;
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

  function taskActivity(task) {
    if (!ACTIVE_STATUSES.includes(task.status)) return null;
    const { step } = resolveTaskFlow(task, state.flows);
    const { phase } = step;
    const job = state.liveJobs.find((item) => item.taskId === task.id && item.status === "running" &&
      (!item.stagePhase || item.stagePhase === phase));
    const latest = state.activity.get(task.id)?.stages?.findLast((item) => item.phase === phase &&
      (!item.stepId || item.stepId === step.id) && item.status !== "info");
    const stage = latest?.status === "running" ? latest : null;
    if (!job && !stage) return null;
    const event = stage?.events?.at(-1);
    return {
      step: job?.currentStep || job?.tailEvents?.at(-1) ||
        (isZh() ? event?.textZh || event?.text || stage?.summaryZh : event?.text) || stage?.summary || "",
      actor: job?.model || stage?.model || translated(stage, "actor", state.lang) || job?.adapter || "",
    };
  }

  let liveTaskId;
  function renderLiveActivityBanner() {
    const banner = $("live-activity-banner");
    liveTaskId = null;
    for (const card of $("kanban-grid").querySelectorAll("[data-live-task]")) {
      const task = state.tasks.find(({ id }) => id === card.dataset.liveTask);
      const activity = task && taskActivity(task);
      const line = task && ACTIVE_STATUSES.includes(task.status) ? formatStepText(activity?.step) : "";
      setText(card.querySelector(".card-live-text"), line);
      card.hidden = !line;
    }
    for (const task of state.tasks) {
      const activity = taskActivity(task);
      if (!activity) continue;
      liveTaskId = task.id;
      setText($("live-task-label"), taskTitle(task));
      setText($("live-step-label"), formatStepText(activity.step) || t(`board.status.${task.status}`));
      setText($("live-actor-label"), activity.actor);
      $("live-actor-label").hidden = !activity.actor;
      break;
    }
    banner.classList.toggle("hidden", !liveTaskId);
  }

  const archiveActions = new Map();
  function bindArchiveAction(button, id, action) {
    if (archiveActions.has(id)) {
      button.disabled = true;
      archiveActions.set(id, button);
    }
    button.addEventListener("click", async () => {
      if (archiveActions.has(id)) return;
      button.disabled = true;
      archiveActions.set(id, button);
      try {
        await action();
      } catch (error) {
        showToast(error.message);
      } finally {
        archiveActions.get(id).disabled = false;
        archiveActions.delete(id);
      }
    });
  }

  let archivingShipped = false;
  async function triggerArchiveShipped() {
    if (archivingShipped) return;
    archivingShipped = true;
    const setDisabled = (disabled) => {
      for (const id of ["btn-toolbar-archive-shipped", "btn-archive-shipped"]) {
        const el = $(id);
        if (el) el.disabled = disabled;
      }
    };
    setDisabled(true);
    try {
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
    } catch (error) {
      showToast(error.message);
    } finally {
      archivingShipped = false;
      setDisabled(false);
    }
  }
  $("btn-toolbar-archive-shipped")?.addEventListener("click", triggerArchiveShipped);

  function renderBoard() {
    const archCount = (state.archivedTasks || []).length;
    $("btn-toggle-archive").textContent = state.showArchive
      ? t("action.backToBoard")
      : `${t("archive.toggle")} (${archCount})`;

    const shippedCount = state.tasks.filter((task) => task.status === "shipped").length;
    const toolbarArchBtn = $("btn-toolbar-archive-shipped");
    if (toolbarArchBtn) {
      toolbarArchBtn.hidden = state.showArchive || shippedCount === 0;
      toolbarArchBtn.disabled = archivingShipped;
      toolbarArchBtn.textContent = `${t("action.archiveShipped")} (${shippedCount})`;
    }

    const layoutSwitch = $("layout-switch");
    layoutSwitch.hidden = state.showArchive;
    for (const option of layoutSwitch.querySelectorAll("button")) {
      option.setAttribute("aria-pressed", String(option.dataset.layout === state.layout));
    }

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
    grid.classList.toggle("list-layout", state.layout === "list");
    grid.innerHTML = BOARD_LANES.map((lane) => {
      const cards = filtered.filter((task) => taskLane(task.status) === lane);
      const attention = lane === "needs_human" && cards.length > 0 ? "lane-attention" : "";
      const archiveBtn =
        lane === "shipped" && cards.length > 0
          ? `<button type="button" id="btn-archive-shipped" class="btn btn-secondary btn-xs">${escapeHtml(t("action.archiveLane"))}</button>`
          : "";
      return `
        <div class="lane ${attention}" data-lane="${lane}">
          <div class="lane-header">
            <h2 class="lane-title">${escapeHtml(t(`board.lane.${lane}`))}</h2>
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
      archAllBtn.disabled = archivingShipped;
      archAllBtn.addEventListener("click", triggerArchiveShipped);
    }

    renderLiveActivityBanner();
    grid.querySelectorAll(".card-open").forEach((btn) => {
      btn.addEventListener("click", () => openDrawer(btn.dataset.openTask));
    });
    grid.querySelectorAll("[data-card-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!onCardAction) return;
        const task = state.tasks.find(({ id }) => id === btn.dataset.taskId);
        if (!task) return;
        const group = btn.closest(".card-actions");
        const buttons = group ? [...group.querySelectorAll("button")] : [btn];
        if (buttons.some((item) => item.disabled)) return;
        for (const item of buttons) item.disabled = true;
        try {
          const action = btn.dataset.cardAction;
          if (action === "approve") await onCardAction("flow", task, { action: "pass", stepId: btn.dataset.stepId });
          else await onCardAction(action, task);
        } catch (error) {
          showToast(error.message);
        } finally {
          for (const item of buttons) item.disabled = false;
        }
      });
    });
    grid.querySelectorAll(".task-card").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", card.dataset.id);
        e.dataTransfer.effectAllowed = "move";
      });
    });

    if (!isDevMode()) return;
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
        const task = state.tasks.find(({ id }) => id === taskId);
        if (task && taskLane(task.status) !== nextStatus) {
          try {
            await patchTask(taskId, { status: nextStatus });
          } catch (error) {
            showToast(error.message);
          }
        }
      });
    });
  }

  function renderCardHtml(task) {
    const { flow, step, index: active } = resolveTaskFlow(task, state.flows);
    const flowBadge = flow.id !== defaultFlowId(task.taskKind)
      ? `<span class="tag card-flow-badge">${escapeHtml(flowLabel(flow, "name", isZh()))}</span>` : "";
    const challenge = task.challengeActive ? `<span class="tag challenge">${escapeHtml(t("card.challengeSimple"))}</span>` : "";
    const artifact = task.taskKind === "artifact" ? `<span class="tag artifact-tag">${escapeHtml(t("artifact.badge"))}</span>` : "";
    const summary = taskPlainSummary(task);
    const date = formatShortDate(task.updatedAt || task.createdAt);
    const progress = t("flows.progress").replace("{index}", active + 1).replace("{total}", flow.steps.length)
      .replace("{title}", () => flowLabel(step, "title", isZh()));
    const stage = ["backlog", "shipped"].includes(task.status) ? "" : `<span class="card-phase">
        <span class="phase-dots" aria-hidden="true">${flow.steps.map((_, index) =>
          `<i class="${index < active ? "done" : index === active ? "current" : ""}"></i>`).join("")}</span>
        <span>${escapeHtml(progress)}</span>
      </span>`;
    const meta = isDevMode() ? [task.executorModel, ...(task.repos || [])].filter(Boolean).join(" / ") : "";
    const approveStep = task.status === "needs_human" &&
      step.kind === "human_gate" && (!step.action || step.action === "approve") &&
      (active < flow.steps.length - 1 || !needsShipGate(task, flow));
    const cardActions = [];
    if (task.status === "needs_human") {
      if (approveStep) {
        cardActions.push(`<button type="button" class="btn btn-primary btn-xs" data-card-action="approve" data-task-id="${escapeHtml(task.id)}" data-step-id="${escapeHtml(step.id)}">${escapeHtml(t("flows.approve"))}</button>`);
      } else if (task.taskKind !== "artifact") {
        cardActions.push(`<button type="button" class="btn btn-secondary btn-xs" data-card-action="complete" data-task-id="${escapeHtml(task.id)}">${escapeHtml(t("action.markShipped"))}</button>`);
      }
      cardActions.push(`<button type="button" class="btn btn-ghost btn-xs" data-card-action="archive" data-task-id="${escapeHtml(task.id)}">${escapeHtml(t("action.archiveOne"))}</button>`);
    } else if (task.status === "shipped") {
      cardActions.push(`<button type="button" class="btn btn-ghost btn-xs" data-card-action="archive" data-task-id="${escapeHtml(task.id)}">${escapeHtml(t("action.archiveOne"))}</button>`);
    }
    return `
      <article class="task-card${task.challengeActive ? " has-challenge" : ""}"
          draggable="${isDevMode()}" data-id="${escapeHtml(task.id)}">
        <button type="button" class="card-open" data-open-task="${escapeHtml(task.id)}">
          <span class="card-top"><span class="tag">${escapeHtml(t(`priority.${task.priority}`))}</span>${artifact}${flowBadge}${challenge}</span>
          <strong class="card-title">${escapeHtml(taskTitle(task))}</strong>
          ${stage}
          ${summary ? `<span class="card-plain-desc">${escapeHtml(summary)}</span>` : ""}
          <span class="card-live-step" data-live-task="${escapeHtml(task.id)}" hidden>
            <span class="pulse-dot" aria-hidden="true"></span><span class="card-live-text"></span>
          </span>
          <span class="card-footer">
            ${meta ? `<span class="mono" translate="no">${escapeHtml(meta)}</span>` : ""}
            <time class="tabular">${escapeHtml(date)}</time>
          </span>
        </button>
        ${cardActions.length ? `<div class="card-actions">${cardActions.join("")}</div>` : ""}
      </article>`;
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
                <button type="button" class="btn btn-ghost archive-task-title" data-id="${escapeHtml(item.id)}">${escapeHtml(taskTitle(item))}</button>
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
    container.querySelectorAll(".archive-task-title").forEach((btn) => {
      btn.addEventListener("click", () => openDrawer(btn.dataset.id));
    });
    container.querySelectorAll(".btn-restore-archive").forEach((btn) => {
      const id = btn.dataset.id;
      bindArchiveAction(btn, id, async () => {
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


  $("btn-live-open").addEventListener("click", () => { if (liveTaskId) openDrawer(liveTaskId); });
  return { renderBoard, renderLiveActivityBanner };
}

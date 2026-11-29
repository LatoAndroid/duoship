import { createArtifactView } from "./artifact-view.js";
import { button, element, setText } from "./dom.js";
import { BOARD_LANES, taskLane } from "./board-view.js";
import { needsShipGate, resolveTaskFlow } from "./flow-state.js";
import { taskBlockers } from "./task-state.js";
import { createQaView } from "./qa-view.js";
import { createTimelineView, patchStepper } from "./timeline-view.js";

export function createTaskSheet(root, options) {
  const { t, lang, isDev, resolveUrl, lightbox, formatStep, formatDate, onAction, onTargets, onMove } = options;
  const left = element("section", "workbench-timeline");
  const right = element("section", "workbench-sidebar");
  const timelineHeading = element("h3", "section-heading");
  const timelineRoot = element("div", "timeline-list");
  left.append(timelineHeading, timelineRoot);

  const actions = element("section", "workbench-panel task-actions");
  const description = element("p", "task-description");
  const notice = element("p", "task-notice");
  const toolbar = element("div", "action-bar");
  const quickActions = element("div", "task-quick-actions");
  quickActions.hidden = true;
  const feedback = element("p", "inline-feedback");
  feedback.setAttribute("role", "status");
  const revision = element("form", "revision-form");
  const noteLabel = element("label", "field");
  const noteText = element("span");
  const note = element("textarea", "textarea");
  Object.assign(note, { name: "revision", rows: 4, required: true, autocomplete: "off" });
  noteLabel.append(noteText, note);
  const timing = element("div", "revision-timing");
  const timeLabel = element("label", "field");
  const timeLabelText = element("span");
  const time = element("input", "input tabular");
  Object.assign(time, { name: "timecode", type: "text", autocomplete: "off", spellcheck: false, placeholder: "0:06" });
  timeLabel.append(timeLabelText, time);
  const insert = button("", "btn btn-secondary");
  timing.append(timeLabel, insert);
  timing.hidden = true;
  const revisionActions = element("div", "action-bar");
  const submit = button("", "btn btn-primary");
  submit.type = "submit";
  const cancel = button("", "btn btn-dismiss");
  revisionActions.append(submit, cancel);
  revision.append(noteLabel, timing, revisionActions);
  revision.hidden = true;
  feedback.hidden = true;
  actions.append(description, notice, toolbar, quickActions, revision, feedback);

  const evidence = element("section", "workbench-panel");
  const artifacts = element("section", "workbench-panel artifact-panel");
  artifacts.hidden = true;
  const technical = element("details", "workbench-panel technical-details");
  technical.open = isDev();
  const technicalTitle = element("summary");
  const diff = element("div", "tech-diff");
  const targetsTitle = element("div", "field");
  const targets = element("div", "chip-checks");
  const contractTitle = element("h4");
  const contract = element("pre", "code-block");
  contract.translate = false;
  const move = element("label", "field");
  const moveText = element("span");
  const moveSelect = element("select", "select");
  moveSelect.name = "board-lane";
  move.append(moveText, moveSelect);
  technical.append(technicalTitle, targetsTitle, targets, move, contractTitle, contract, diff);
  right.append(actions, artifacts, evidence, technical);
  root.replaceChildren(left, right);

  let task;
  let timeline;
  let deliverables;
  let itemId = "";
  let busy = false;
  let revisionOpen = false;
  let continuation = "";
  let actionsKey;
  let targetsKey;
  let diffKey;
  let moveLang;

  function gallery(trigger) {
    const group = trigger.closest(".stage-media, .qa-media, .compare-stage");
    const images = new Map();
    for (const node of group?.querySelectorAll("[data-full-image]") || [trigger]) {
      if (node !== trigger && node.closest("[hidden], .hidden, details:not([open])")) continue;
      const { fullImage: src, imageLabel: label } = node.dataset;
      if (!images.has(src) || node === trigger) images.set(src, { src, label });
    }
    lightbox.open([...images.values()], images.get(trigger.dataset.fullImage), trigger);
  }

  const viewOptions = { t, lang, formatStep, resolveUrl, openGallery: gallery };
  const timelineView = createTimelineView(timelineRoot, viewOptions);
  const qaView = createQaView(evidence, viewOptions);
  const artifactView = createArtifactView(artifacts, {
    t, lang, isDev, lightbox, mediaUrl: (item) => options.artifactMediaUrl(task, item),
    copy: (text) => onAction("copy", task, text),
  });
  insert.addEventListener("click", () => {
    const position = artifactView.playbackPosition();
    if (!position) return;
    time.value = position.timecode;
    itemId = position.itemId;
    time.focus();
  });

  function setFeedback(text = "", failed = false) {
    feedback.hidden = !text;
    feedback.classList.toggle("error", failed);
    setText(feedback, text);
  }

  async function act(action, text) {
    if (busy) return;
    busy = true;
    setFeedback();
    patchActions();
    try {
      const result = await onAction(action, task, text);
      if (["launch", "resume", "copy"].includes(action)) setFeedback(t("toast.copied"));
      if (action === "deliver") setFeedback(t("artifact.delivered"));
      if (action === "complete") setFeedback(t("toast.shipped"));
      if (action === "revision") {
        revisionOpen = false;
        note.value = "";
        time.value = "";
        itemId = "";
        continuation = result?.reworkPrompt || "";
        setFeedback(t("workbench.revisionSaved"));
      }
    } catch (error) {
      setFeedback(error.message, true);
    } finally {
      busy = false;
      patchActions();
    }
  }

  function patchActions() {
    if (!task) return;
    const { status, challengeActive } = task;
    const artifact = task.taskKind === "artifact";
    const hook = artifact && options.hooks?.()[task.deliveryHook];
    const hookLabel = lang() === "zh-CN" ? hook?.labelZh || hook?.label : hook?.label;
    const qa = timeline?.qa;
    const { failedQa, failedReview } = taskBlockers(task, timeline);
    const deliveryBlocked = artifact && (!deliverables?.reviewPassed || deliverables.verified === false);
    const accepting = status === "needs_human";
    const flows = options.flows?.();
    const { step, flow, index } = resolveTaskFlow(task, flows);
    const approveStep = step.kind === "human_gate" && (!step.action || step.action === "approve") &&
      (index < flow.steps.length - 1 || !needsShipGate(task, flow));
    const stepBlocked = challengeActive || failedQa || (!approveStep && (artifact ? deliveryBlocked : failedReview));
    const limitReached = artifact && task.reviewRound >= 2;
    const canRevise = !limitReached && (accepting || (artifact && status === "review") ||
      (challengeActive && ["coding", "review", "testing"].includes(status)));
    const key = JSON.stringify([status, challengeActive, failedQa, failedReview, !!timeline, !!qa?.targets?.length,
      busy, revisionOpen, continuation, lang(), isDev(), task.archived, artifact, deliveryBlocked, hookLabel, limitReached,
      step.id, approveStep, task.worktreeDir, task.worktreeNode]);
    if (key !== actionsKey) {
      actionsKey = key;
      toolbar.replaceChildren();
      const append = (name, style, click, pressed) => {
        const node = button(t(name), `btn btn-${style}`);
        if (pressed !== undefined) node.setAttribute("aria-expanded", String(pressed));
        node.disabled = busy;
        node.addEventListener("click", click);
        toolbar.append(node);
      };
      const hasWorktree = Boolean(task.worktreeDir || task.worktreeNode);
      let primaryMarkedShipped = false;
      if (task.archived) {
        append("action.restore", "secondary", () => act("restore"));
        if (qa?.targets?.length) append("workbench.export", "ghost", () => act("export"));
      } else if (status === "backlog") {
        append("workbench.copyLaunch", "primary", () => act("launch"));
      } else if (accepting && (approveStep || timeline)) {
        if (!stepBlocked) {
          if (approveStep) append("flows.approve", "primary", () => act("flow", { action: "pass", stepId: step.id }));
          else if (artifact) {
            if (hookLabel) append(hookLabel, "primary", () => act("deliver", { mode: "hook", hookId: task.deliveryHook }));
            append("artifact.markShipped", hookLabel ? "secondary" : "primary", () => act("deliver", { mode: "mark_shipped" }));
          } else if (hasWorktree) {
            append("action.land", "primary", () => act("land"));
          } else {
            append("action.markShipped", "primary", () => act("complete"));
            primaryMarkedShipped = true;
          }
        }
        if (canRevise && !revisionOpen) {
          append(stepBlocked ? "workbench.requestChange" : "workbench.revise", stepBlocked ? "primary" : "secondary", showRevision, false);
        }
      } else if (status === "shipped") {
        append("workbench.archive", "secondary", () => act("archive"));
        if (qa?.targets?.length) append("workbench.export", "ghost", () => act("export"));
      } else if (canRevise && !revisionOpen) {
        append("workbench.respond", "secondary", showRevision, false);
      } else if (continuation && status === "coding" && !challengeActive) {
        append("workbench.copyResume", "secondary", () => act("copy", continuation));
      } else if (isDev() && status !== "needs_human" && !revisionOpen) {
        append("workbench.copyResume", "ghost", () => act("resume"));
      }

      // 兜底操作区：避免任务在对话中已拍板或出现阻断时抽屉里没有可用按钮。
      quickActions.replaceChildren();
      const appendQuick = (name, style, click) => {
        const node = button(t(name), `btn btn-${style} btn-sm`);
        node.disabled = busy;
        node.addEventListener("click", click);
        quickActions.append(node);
      };
      if (!task.archived && status !== "shipped") {
        if (accepting && !artifact && !primaryMarkedShipped) {
          appendQuick("workbench.markShippedDirect", "secondary", () => act("complete"));
        }
        appendQuick("workbench.archive", "ghost", () => act("archive"));
      }
      quickActions.hidden = !quickActions.children.length;

      const message = task.archived || status === "backlog" || status === "shipped" || (accepting && approveStep && !stepBlocked) ? ""
        : challengeActive ? t("workbench.challenge") : accepting && failedQa ? t("workbench.blockedQa")
          : accepting && deliveryBlocked ? t(limitReached ? "artifact.reviewLimit" : "artifact.awaitingReview")
            : accepting && failedReview && !artifact ? t("workbench.blockedReview") : accepting && !timeline ? t("workbench.checking")
            : accepting && artifact ? t("artifact.ready") : t(`workbench.status.${status}`);
      notice.hidden = !message;
      notice.classList.toggle("warning", stepBlocked && (accepting || challengeActive));
      setText(notice, message);
      revision.hidden = !revisionOpen || !canRevise;
      setText(noteText, t(challengeActive ? "workbench.responseLabel" : "workbench.revisionLabel"));
      note.placeholder = t("workbench.revisionPlaceholder");
      setText(timeLabelText, t("artifact.timecode"));
      setText(insert, t("artifact.insertTime"));
      setText(submit, t(busy ? "workbench.saving" : "workbench.sendRevision"));
      setText(cancel, t("action.cancel"));
      submit.disabled = cancel.disabled = busy;
      submit.classList.toggle("btn-primary", stepBlocked || !accepting);
      submit.classList.toggle("btn-secondary", !stepBlocked && accepting);
    }
    timing.hidden = !artifact;
    insert.hidden = !artifactView.hasPlayer();
    patchStepper(options.stepper, task, flows, {
      t, zh: lang() === "zh-CN", dev: isDev(), blocked: challengeActive || (accepting && stepBlocked),
    });
  }

  function showRevision() {
    revisionOpen = true;
    patchActions();
    note.focus({ preventScroll: true });
  }
  cancel.addEventListener("click", () => {
    revisionOpen = false;
    patchActions();
    toolbar.querySelector("[aria-expanded]")?.focus();
  });
  moveSelect.addEventListener("change", async () => {
    try {
      moveSelect.disabled = true;
      await onMove(moveSelect.value);
    } catch (error) {
      moveSelect.value = taskLane(task.status);
      setFeedback(error.message, true);
    } finally {
      moveSelect.disabled = false;
    }
  });
  revision.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!note.value.trim()) {
      note.focus();
      return;
    }
    const text = note.value.trim();
    act("revision", task.taskKind === "artifact"
      ? { note: text, timecode: time.value.trim(), ...(itemId ? { itemId } : {}) } : text);
  });

  return {
    patchTask(updated, configTargets, plainSummary) {
      task = updated;
      setText(options.title, options.taskTitle(task));
      const date = formatDate(task.updatedAt || task.createdAt);
      setText(options.meta, isDev() ? task.id : [t(`board.status.${task.status}`), date].filter(Boolean).join(" · "));
      options.meta.translate = !isDev();
      setText(timelineHeading, t("timeline.title"));
      setText(description, plainSummary);
      description.hidden = !plainSummary;
      setText(technicalTitle, t("workbench.technical"));
      setText(targetsTitle, t("drawer.qaTargets"));
      setText(contractTitle, t("drawer.spec"));
      setText(contract, task.body);
      const artifact = task.taskKind === "artifact";
      artifacts.hidden = !artifact;
      evidence.hidden = artifact;
      diff.hidden = artifact;
      move.hidden = task.archived || !isDev() || artifact;
      if (artifact) artifactView.patch(deliverables);
      if (moveLang !== lang()) {
        moveLang = lang();
        setText(moveText, t("workbench.move"));
        moveSelect.replaceChildren(...BOARD_LANES.map((lane) => {
          const item = element("option", "", t(`board.lane.${lane}`));
          item.value = lane;
          return item;
        }));
      }
      moveSelect.value = taskLane(task.status);
      const targetKey = JSON.stringify([lang(), configTargets, task.qaTargets, task.archived]);
      if (targetsKey !== targetKey) {
        targetsKey = targetKey;
        targets.replaceChildren();
        targetsTitle.hidden = !configTargets.length;
        targets.hidden = !configTargets.length;
        for (const target of configTargets) {
          const label = element("label", "chip-check");
          const checkbox = element("input");
          Object.assign(checkbox, { type: "checkbox", name: "qa-target", value: target.id,
            checked: task.qaTargets?.includes(target.id), disabled: Boolean(task.archived) });
          label.append(checkbox, lang() === "zh-CN" ? target.labelZh || target.label : target.label);
          checkbox.addEventListener("change", async () => {
            try {
              await onTargets([...targets.querySelectorAll(":checked")].map((input) => input.value));
            } catch (error) {
              checkbox.checked = !checkbox.checked;
              setFeedback(error.message, true);
            }
          });
          targets.append(label);
        }
      }
      patchActions();
    },
    patchTimeline(data, relabel = false) {
      timeline = data;
      timelineView.patch(data, relabel);
      if (task?.taskKind !== "artifact") qaView.patch(data.qa);
      patchActions();
    },
    patchDeliverables(data) {
      deliverables = data;
      artifactView.patch(data);
      patchActions();
    },
    patchDiff(data) {
      const key = JSON.stringify([lang(), data]);
      if (key === diffKey) return;
      diffKey = key;
      diff.replaceChildren(element("h4", "", t("workbench.diff")));
      for (const repo of data?.repos || []) {
        const id = element("strong", "", repo.repoId);
        const code = element("pre", "code-block", repo.diff || repo.stat || repo.status || t("workbench.clean"));
        id.translate = code.translate = false;
        diff.append(id, code);
      }
      if (!data?.repos?.length) diff.append(element("p", "muted", t("workbench.noDiff")));
      if (data?.unexpectedSiblingChanges?.length) {
        diff.append(element("p", "task-notice warning", t("workbench.sibling") + " " + data.unexpectedSiblingChanges.map((repo) => repo.repoId).join(", ")));
      }
    },
    setFeedback,
  };
}

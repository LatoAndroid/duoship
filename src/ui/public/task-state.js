export function taskBlockers(task, timeline) {
  const qa = timeline?.qa;
  const lastQa = timeline?.stages?.findLast((stage) => stage.phase === "qa" && stage.status !== "info");
  const review = timeline?.stages?.findLast((stage) => stage.verdict);
  return {
    challenge: Boolean(task.challengeActive),
    failedQa: Boolean(lastQa?.status === "failed" || qa?.summary?.fail || qa?.summary?.blocked ||
      qa?.targets?.some(({ status }) => status === "fail" || status === "blocked")),
    failedReview: Boolean(review && review.verdict !== "PASS"),
  };
}

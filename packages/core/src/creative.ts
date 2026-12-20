import type { EffectiveConfig } from "./config";
import type { EpisodePlan, EvidenceStore } from "./schemas";
import type { QaIssue } from "./schemas/common";

export function validateEpisodePlan(
  plan: EpisodePlan,
  evidence: EvidenceStore,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const optionIds = new Set<string>();

  for (const option of plan.options) {
    if (optionIds.has(option.id)) {
      issues.push({
        code: "duplicate_option_id",
        severity: "error",
        message: `选题编号重复: ${option.id}`,
        stage: "plan"
      });
    }
    optionIds.add(option.id);

    if (
      option.estimatedSeconds < config.video.targetMinSeconds ||
      option.estimatedSeconds > config.video.targetMaxSeconds
    ) {
      issues.push({
        code: "duration_out_of_range",
        severity: "error",
        message: `选题 ${option.id} 预计时长 ${option.estimatedSeconds} 秒不在目标范围`,
        stage: "plan"
      });
    }

    for (const evidenceId of option.evidenceIds) {
      const item = evidenceById.get(evidenceId);
      if (!item) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `选题 ${option.id} 引用了不存在的证据 ${evidenceId}`,
          stage: "plan"
        });
      } else if (item.status !== "verified") {
        issues.push({
          code: "evidence_not_verified",
          severity: "error",
          message: `选题 ${option.id} 引用了未核实证据 ${evidenceId}`,
          stage: "plan"
        });
      }
    }
  }

  if (plan.selectedOptionId !== null && !optionIds.has(plan.selectedOptionId)) {
    issues.push({
      code: "invalid_selected_option",
      severity: "error",
      message: `已选选题 ${plan.selectedOptionId} 不存在`,
      stage: "plan"
    });
  }
  return issues;
}

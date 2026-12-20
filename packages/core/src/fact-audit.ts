import type { EffectiveConfig } from "./config";
import type { EvidenceStore, Script } from "./schemas";
import type { QaIssue } from "./schemas/common";

export function auditScript(
  script: Script,
  evidence: EvidenceStore,
  config: EffectiveConfig
): { passed: boolean; issues: QaIssue[] } {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const beatIds = new Set<string>();
  const orderIds = new Set<number>();
  let totalSeconds = 0;

  for (const beat of script.beats) {
    if (beatIds.has(beat.id)) {
      issues.push({
        code: "duplicate_beat_id",
        severity: "error",
        message: `脚本段编号重复: ${beat.id}`,
        stage: "script"
      });
    }
    if (orderIds.has(beat.order)) {
      issues.push({
        code: "duplicate_beat_order",
        severity: "error",
        message: `脚本段顺序重复: ${beat.order}`,
        stage: "script"
      });
    }
    beatIds.add(beat.id);
    orderIds.add(beat.order);
    totalSeconds += beat.plannedSeconds;

    for (const evidenceId of beat.evidenceIds) {
      const item = evidenceById.get(evidenceId);
      if (!item) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `脚本段 ${beat.id} 引用了不存在的证据 ${evidenceId}`,
          stage: "script"
        });
      } else if (beat.claimType === "factual" && item.status !== "verified") {
        issues.push({
          code: "unverified_evidence",
          severity: "error",
          message: `事实段 ${beat.id} 引用了未核实证据 ${evidenceId}`,
          stage: "script"
        });
      }
    }
  }

  if (
    totalSeconds < config.video.targetMinSeconds ||
    totalSeconds > config.video.targetMaxSeconds
  ) {
    issues.push({
      code: "duration_out_of_range",
      severity: "error",
      message: `脚本预计总时长 ${totalSeconds} 秒不在目标范围`,
      stage: "script"
    });
  }

  return { passed: issues.every((issue) => issue.severity !== "error"), issues };
}

import type { EffectiveConfig } from "./config";
import { validateNarrativeCoverage } from "./creative";
import { resolveDurationWindow } from "./duration";
import type { EpisodePlan, EvidenceStore, Script } from "./schemas";
import type { QaIssue } from "./schemas/common";

export type AuditScriptOptions = {
  expectedDurationSeconds?: number;
  plan?: EpisodePlan;
};

export function normalizeClaimText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLowerCase();
}

export function auditScript(
  script: Script,
  evidence: EvidenceStore,
  config: EffectiveConfig,
  options: AuditScriptOptions = {}
): { passed: boolean; issues: QaIssue[] } {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const beatIds = new Set<string>();
  const orderIds = new Set<number>();
  const selectedOption = options.plan?.options.find(
    (option) => option.id === options.plan?.selectedOptionId
  );
  const expectedDurationSeconds =
    options.expectedDurationSeconds ?? selectedOption?.estimatedSeconds;
  const durationWindow = resolveDurationWindow(config, expectedDurationSeconds);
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

    if (beat.claimType === "factual") {
      const checks = beat.claimChecks ?? [];
      if (config.factAudit.requireClaimChecks && checks.length === 0) {
        issues.push({
          code: "claim_check_missing",
          severity: "error",
          message: `事实段 ${beat.id} 缺少语义级 claimChecks`,
          stage: "script"
        });
      }
      const checkById = new Map(checks.map((check) => [check.evidenceId, check]));
      for (const evidenceId of beat.evidenceIds) {
        if (!checkById.has(evidenceId)) {
          issues.push({
            code: "claim_check_missing_evidence",
            severity: "error",
            message: `事实段 ${beat.id} 的证据 ${evidenceId} 缺少对应 claimCheck`,
            stage: "script"
          });
        }
      }
      for (const check of checks) {
        if (!beat.evidenceIds.includes(check.evidenceId)) {
          issues.push({
            code: "claim_evidence_mismatch",
            severity: "error",
            message: `事实段 ${beat.id} 的 claimCheck 引用了未绑定到该段的证据 ${check.evidenceId}`,
            stage: "script"
          });
        }
        if (check.support === "unsupported") {
          issues.push({
            code: "unsupported_claim",
            severity: "error",
            message: `事实段 ${beat.id} 的表述被标记为无证据支持`,
            stage: "script"
          });
        }
        if (check.support === "inference" && !config.factAudit.allowInferenceInFactual) {
          issues.push({
            code: "inference_marked_factual",
            severity: "error",
            message: `事实段 ${beat.id} 含推断，必须改成 opinion 或补充直接证据`,
            stage: "script"
          });
        }

        const locatorQuotes = (evidenceById.get(check.evidenceId)?.locators ?? [])
          .map((locator) => locator.quote)
          .filter((quote): quote is string => quote !== undefined);
        if (config.factAudit.requireQuoteMatch && locatorQuotes.length > 0) {
          if (!check.quote) {
            issues.push({
              code: "claim_quote_missing",
              severity: "error",
              message: `事实段 ${beat.id} 的证据 ${check.evidenceId} 带有原文引文，claimCheck 必须提供可匹配 quote`,
              stage: "script"
            });
          } else {
            const normalizedClaimQuote = normalizeClaimText(check.quote);
            const matches = locatorQuotes.some((locatorQuote) =>
              normalizeClaimText(locatorQuote).includes(normalizedClaimQuote)
            );
            if (!matches) {
              issues.push({
                code: "claim_quote_mismatch",
                severity: "error",
                message: `事实段 ${beat.id} 的 claimCheck 引文无法在证据 ${check.evidenceId} 的 locator quote 中找到`,
                stage: "script"
              });
            }
          }
        } else if (
          config.factAudit.requireQuoteMatch &&
          check.quote &&
          locatorQuotes.length === 0
        ) {
          issues.push({
            code: "claim_quote_unverified",
            severity: "error",
            message: `事实段 ${beat.id} 的 claimCheck 提供了引文，但证据 ${check.evidenceId} 没有 locator quote 可核对`,
            stage: "script"
          });
        }
      }
    }
  }

  if (
    totalSeconds < durationWindow.targetMinSeconds ||
    totalSeconds > durationWindow.targetMaxSeconds
  ) {
    issues.push({
      code: "duration_out_of_range",
      severity: "error",
      message: `脚本预计总时长 ${totalSeconds} 秒不在目标范围 ${durationWindow.targetMinSeconds}–${durationWindow.targetMaxSeconds} 秒`,
      stage: "script"
    });
  }

  if (options.plan) {
    issues.push(...validateNarrativeCoverage(script, options.plan, config));
  }

  return { passed: issues.every((issue) => issue.severity !== "error"), issues };
}

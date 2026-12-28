import type { EffectiveConfig } from "./config";
import { optionDurationRange } from "./duration";
import type {
  EpisodePlan,
  EvidenceStore,
  Script,
  SourceManifest
} from "./schemas";
import type { QaIssue } from "./schemas/common";

function duplicateIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  return [...duplicates];
}

function validateNarrativeOption(
  option: EpisodePlan["options"][number],
  evidenceById: Map<string, EvidenceStore["items"][number]>,
  config: EffectiveConfig,
  issues: QaIssue[]
): void {
  const push = (code: string, message: string) => {
    issues.push({ code, severity: "error", message, stage: "plan" });
  };
  const characterArcs = option.characterArcs ?? [];
  const audienceQuestions = option.audienceQuestions ?? [];
  const causalChains = option.causalChains ?? [];

  if (config.narrative.requireCoreTheme && !option.coreTheme?.trim()) {
    push("missing_core_theme", `选题 ${option.id} 缺少故事内核 coreTheme`);
  }
  if (config.narrative.requireCharacterArcs && characterArcs.length === 0) {
    push("missing_character_arcs", `选题 ${option.id} 缺少人物弧光 characterArcs`);
  }
  if (config.narrative.requireAudienceQuestions && audienceQuestions.length === 0) {
    push("missing_audience_questions", `选题 ${option.id} 缺少观众问题 audienceQuestions`);
  }
  if (config.narrative.requireCausalChains && causalChains.length === 0) {
    push("missing_causal_chains", `选题 ${option.id} 缺少因果链 causalChains`);
  }

  for (const [label, ids] of [
    ["人物弧光", characterArcs.map((item) => item.id)],
    ["观众问题", audienceQuestions.map((item) => item.id)],
    ["因果链", causalChains.map((item) => item.id)]
  ] as const) {
    for (const duplicate of duplicateIds([...ids])) {
      push("duplicate_narrative_id", `选题 ${option.id} 的${label}编号重复: ${duplicate}`);
    }
  }

  for (const chain of causalChains) {
    for (const evidenceId of chain.evidenceIds) {
      const item = evidenceById.get(evidenceId);
      if (!item) {
        push(
          "unknown_evidence",
          `选题 ${option.id} 的因果链 ${chain.id} 引用了不存在的证据 ${evidenceId}`
        );
      } else if (item.status !== "verified") {
        push(
          "evidence_not_verified",
          `选题 ${option.id} 的因果链 ${chain.id} 引用了未核实证据 ${evidenceId}`
        );
      }
    }
  }
}

export function validateEpisodePlan(
  plan: EpisodePlan,
  evidence: EvidenceStore,
  config: EffectiveConfig,
  sourceManifest?: SourceManifest | null
): QaIssue[] {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const optionIds = new Set<string>();
  const durationRange = optionDurationRange(config, sourceManifest);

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
      option.estimatedSeconds < durationRange.minimumSeconds ||
      option.estimatedSeconds > durationRange.maximumSeconds
    ) {
      issues.push({
        code: "duration_out_of_range",
        severity: "error",
        message: `选题 ${option.id} 预计时长 ${option.estimatedSeconds} 秒不在故事驱动范围 ${durationRange.minimumSeconds}–${durationRange.maximumSeconds} 秒`,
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
    validateNarrativeOption(option, evidenceById, config, issues);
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

export function validateNarrativeCoverage(
  script: Script,
  plan: EpisodePlan,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  const push = (code: string, message: string) => {
    issues.push({ code, severity: "error", message, stage: "script" });
  };
  const option = plan.options.find((item) => item.id === plan.selectedOptionId);
  if (!option) {
    if (plan.selectedOptionId !== null) {
      push("invalid_selected_option", "脚本无法关联到有效的已选选题");
    }
    return issues;
  }

  const audienceQuestions = option.audienceQuestions ?? [];
  const characterArcs = option.characterArcs ?? [];
  const causalChains = option.causalChains ?? [];
  const questionIds = new Set(audienceQuestions.map((item) => item.id));
  const arcIds = new Set(characterArcs.map((item) => item.id));
  const chainIds = new Set(causalChains.map((item) => item.id));
  const answered = new Set<string>();
  const referencedArcs = new Set<string>();
  const referencedChains = new Set<string>();

  for (const beat of script.beats) {
    for (const id of beat.answersQuestionIds ?? []) {
      if (!questionIds.has(id)) {
        push("unknown_audience_question", `脚本段 ${beat.id} 引用了不存在的观众问题 ${id}`);
      } else {
        answered.add(id);
      }
    }
    for (const id of beat.characterArcIds ?? []) {
      if (!arcIds.has(id)) {
        push("unknown_character_arc", `脚本段 ${beat.id} 引用了不存在的人物弧光 ${id}`);
      } else {
        referencedArcs.add(id);
      }
    }
    for (const id of beat.causalChainIds ?? []) {
      if (!chainIds.has(id)) {
        push("unknown_causal_chain", `脚本段 ${beat.id} 引用了不存在的因果链 ${id}`);
      } else {
        referencedChains.add(id);
      }
    }
  }

  if (config.narrative.requireAudienceQuestions) {
    for (const question of audienceQuestions) {
      if (!answered.has(question.id)) {
        push(
          "unanswered_audience_question",
          `脚本没有回答观众问题 ${question.id}: ${question.question}`
        );
      }
    }
  }
  if (config.narrative.requireCharacterArcs) {
    for (const arc of characterArcs) {
      if (!referencedArcs.has(arc.id)) {
        push("unreferenced_character_arc", `脚本没有呈现人物弧光 ${arc.id}: ${arc.character}`);
      }
    }
  }
  if (config.narrative.requireCausalChains) {
    for (const chain of causalChains) {
      if (!referencedChains.has(chain.id)) {
        push("unreferenced_causal_chain", `脚本没有解释因果链 ${chain.id}: ${chain.character}`);
      }
    }
  }
  return issues;
}

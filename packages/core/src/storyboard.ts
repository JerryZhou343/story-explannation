import type { EffectiveConfig } from "./config";
import type { QaIssue } from "./schemas/common";
import type { Script, Storyboard } from "./schemas/creative";
import type { EvidenceStore } from "./schemas/evidence";

function normalizeText(text: string): string {
  return text.replace(/\s+/g, "");
}

function getVisualEvidenceIds(
  visual: Storyboard["shots"][number]["visual"]
): string[] {
  if (visual.type === "chapter_card" || visual.type === "ai_visual") {
    return [];
  }
  return visual.evidenceIds;
}

export function validateStoryboard(
  storyboard: Storyboard,
  script: Script,
  evidence: EvidenceStore,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  const beats = new Map(script.beats.map((beat) => [beat.id, beat]));
  const evidenceIds = new Set(evidence.items.map((item) => item.id));
  const shotIds = new Set<string>();
  const orderIds = new Set<number>();
  const narrationByBeat = new Map<string, string[]>();
  const shots = [...storyboard.shots].sort((left, right) => left.order - right.order);

  for (const shot of shots) {
    if (shotIds.has(shot.id)) {
      issues.push({
        code: "duplicate_shot_id",
        severity: "error",
        message: `镜头编号重复: ${shot.id}`,
        stage: "storyboard"
      });
    }
    if (orderIds.has(shot.order)) {
      issues.push({
        code: "duplicate_shot_order",
        severity: "error",
        message: `镜头顺序重复: ${shot.order}`,
        stage: "storyboard"
      });
    }
    shotIds.add(shot.id);
    orderIds.add(shot.order);

    if (!beats.has(shot.beatId)) {
      issues.push({
        code: "unknown_beat",
        severity: "error",
        message: `镜头 ${shot.id} 引用了不存在的脚本段 ${shot.beatId}`,
        stage: "storyboard"
      });
    }
    narrationByBeat.set(shot.beatId, [
      ...(narrationByBeat.get(shot.beatId) ?? []),
      shot.narration
    ]);

    if (shot.plannedSeconds < config.timing.minShotSeconds) {
      issues.push({
        code: "shot_too_short",
        severity: "error",
        message: `镜头 ${shot.id} 时长 ${shot.plannedSeconds} 秒低于下限`,
        stage: "storyboard"
      });
    }

    if (shot.visual.type === "original_clip") {
      const duration = shot.visual.endSeconds - shot.visual.startSeconds;
      if (duration < config.clips.minSeconds || duration > config.clips.maxSeconds) {
        issues.push({
          code: "clip_duration_out_of_range",
          severity: "error",
          message: `镜头 ${shot.id} 原片时长 ${duration} 秒不符合片段规则`,
          stage: "storyboard"
        });
      }
    }

    for (const evidenceId of getVisualEvidenceIds(shot.visual)) {
      if (!evidenceIds.has(evidenceId)) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `镜头 ${shot.id} 引用了不存在的证据 ${evidenceId}`,
          stage: "storyboard"
        });
      }
    }
  }

  for (const beat of script.beats) {
    const parts = narrationByBeat.get(beat.id);
    if (!parts) {
      issues.push({
        code: "beat_missing",
        severity: "error",
        message: `脚本段 ${beat.id} 没有对应镜头`,
        stage: "storyboard"
      });
      continue;
    }
    if (normalizeText(parts.join("")) !== normalizeText(beat.text)) {
      issues.push({
        code: "narration_mismatch",
        severity: "error",
        message: `脚本段 ${beat.id} 的镜头旁白与脚本不一致`,
        stage: "storyboard"
      });
    }
  }

  if (!config.clips.allowAdjacentOriginalClips) {
    for (let index = 1; index < shots.length; index += 1) {
      const previous = shots[index - 1]!;
      const current = shots[index]!;
      if (previous.visual.type === "original_clip" && current.visual.type === "original_clip") {
        issues.push({
          code: "adjacent_original_clips",
          severity: "error",
          message: `镜头 ${previous.id} 与 ${current.id} 连续使用原片`,
          stage: "storyboard"
        });
      }
    }
  }

  return issues;
}

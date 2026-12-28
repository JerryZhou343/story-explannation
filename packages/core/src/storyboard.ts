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

  const hasAnimeSource = shots.some((shot) => shot.visual.type === "original_clip");
  if (hasAnimeSource) {
    const totalPlanned = shots.reduce((sum, shot) => sum + shot.plannedSeconds, 0);
    const originalPlanned = shots
      .filter((shot) => shot.visual.type === "original_clip")
      .reduce((sum, shot) => sum + shot.plannedSeconds, 0);
    const originalRatio = totalPlanned > 0 ? originalPlanned / totalPlanned : 0;
    const nonOriginalRatio = 1 - originalRatio;
    if (originalRatio < config.pacing.minOriginalRatioWhenAnimeAvailable) {
      issues.push({
        code: "original_clip_ratio_too_low",
        severity: "error",
        message: `分镜原片占比 ${(originalRatio * 100).toFixed(1)}% 低于下限 ${(config.pacing.minOriginalRatioWhenAnimeAvailable * 100).toFixed(0)}%`,
        stage: "storyboard"
      });
    }
    if (nonOriginalRatio > config.pacing.maxNonOriginalRatio) {
      issues.push({
        code: "non_original_ratio_exceeded",
        severity: "error",
        message: `分镜非原片占比 ${(nonOriginalRatio * 100).toFixed(1)}% 超过上限 ${(config.pacing.maxNonOriginalRatio * 100).toFixed(0)}%`,
        stage: "storyboard"
      });
    }

    let runLength = 0;
    let runStart = 0;
    const nonOriginalShots = shots.map((shot) => shot.visual.type !== "original_clip");
    for (let index = 0; index < shots.length; index += 1) {
      const shot = shots[index]!;
      if (nonOriginalShots[index]) {
        if (runLength === 0) runStart = index;
        runLength += 1;
        if (shot.plannedSeconds > config.pacing.maxNonOriginalShotSeconds) {
          issues.push({
            code: "non_original_shot_too_long",
            severity: "error",
            message: `分镜非原片镜头 ${shot.id} 计划 ${shot.plannedSeconds} 秒，超过上限 ${config.pacing.maxNonOriginalShotSeconds} 秒`,
            stage: "storyboard"
          });
        }
      } else {
        if (runLength > config.pacing.maxConsecutiveNonOriginalShots) {
          issues.push({
            code: "too_many_consecutive_non_original_shots",
            severity: "error",
            message: `分镜镜头 ${shots[runStart]!.id} 至 ${shots[index - 1]!.id} 连续 ${runLength} 个非原片镜头，超过上限 ${config.pacing.maxConsecutiveNonOriginalShots}`,
            stage: "storyboard"
          });
        }
        runLength = 0;
      }
    }
    if (runLength > config.pacing.maxConsecutiveNonOriginalShots) {
      issues.push({
        code: "too_many_consecutive_non_original_shots",
        severity: "error",
        message: `分镜镜头 ${shots[runStart]!.id} 至 ${shots.at(-1)!.id} 连续 ${runLength} 个非原片镜头，超过上限 ${config.pacing.maxConsecutiveNonOriginalShots}`,
        stage: "storyboard"
      });
    }
  }

  return issues;
}

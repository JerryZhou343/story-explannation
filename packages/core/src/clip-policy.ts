import type { EffectiveConfig } from "./config";
import type { QaIssue } from "./schemas/common";

export type PolicyShot = {
  id: string;
  order: number;
  startSeconds: number;
  endSeconds: number;
  kind: "original_clip" | "other";
  clipDurationSeconds?: number;
};

export function evaluateClipPolicy(
  shots: PolicyShot[],
  totalDurationSeconds: number,
  config: EffectiveConfig,
  options: { hasAnimeSource?: boolean } = {}
): {
  originalClipSeconds: number;
  totalDurationSeconds: number;
  totalRatio: number;
  violations: QaIssue[];
} {
  const ordered = [...shots].sort((left, right) => left.order - right.order);
  const originalClipSeconds = ordered
    .filter((shot) => shot.kind === "original_clip")
    .reduce(
      (sum, shot) =>
        sum + (shot.clipDurationSeconds ?? (shot.endSeconds - shot.startSeconds)),
      0
    );
  const totalRatio = totalDurationSeconds > 0 ? originalClipSeconds / totalDurationSeconds : 0;
  const violations: QaIssue[] = [];

  for (const shot of ordered.filter((item) => item.kind === "original_clip")) {
    const duration = shot.clipDurationSeconds ?? (shot.endSeconds - shot.startSeconds);
    if (duration < config.clips.minSeconds || duration > config.clips.maxSeconds) {
      violations.push({
        code: "clip_duration_out_of_range",
        severity: "error",
        message: `镜头 ${shot.id} 原片时长 ${duration} 秒超出规则`,
        stage: "timeline"
      });
    }
  }
  if (totalRatio > config.clips.maxTotalRatio) {
    violations.push({
      code: "original_clip_ratio_exceeded",
      severity: "error",
      message: `原片占比 ${(totalRatio * 100).toFixed(1)}% 超过上限 ${(config.clips.maxTotalRatio * 100).toFixed(0)}%`,
      stage: "timeline"
    });
  }

  if (options.hasAnimeSource) {
    const nonOriginalRatio = totalDurationSeconds > 0
      ? 1 - totalRatio
      : 0;
    if (totalRatio < config.pacing.minOriginalRatioWhenAnimeAvailable) {
      violations.push({
        code: "original_clip_ratio_too_low",
        severity: "error",
        message: `原片占比 ${(totalRatio * 100).toFixed(1)}% 低于下限 ${(config.pacing.minOriginalRatioWhenAnimeAvailable * 100).toFixed(0)}%`,
        stage: "timeline"
      });
    }
    if (nonOriginalRatio > config.pacing.maxNonOriginalRatio) {
      violations.push({
        code: "non_original_ratio_exceeded",
        severity: "error",
        message: `非原片画面占比 ${(nonOriginalRatio * 100).toFixed(1)}% 超过上限 ${(config.pacing.maxNonOriginalRatio * 100).toFixed(0)}%`,
        stage: "timeline"
      });
    }

    let runStart = -1;
    let runLength = 0;
    const checkRun = (endIndex: number) => {
      if (runLength > config.pacing.maxConsecutiveNonOriginalShots) {
        const first = ordered[runStart]!;
        const last = ordered[endIndex]!;
        violations.push({
          code: "too_many_consecutive_non_original_shots",
          severity: "error",
          message: `镜头 ${first.id} 至 ${last.id} 连续 ${runLength} 个非原片镜头，超过上限 ${config.pacing.maxConsecutiveNonOriginalShots}`,
          stage: "timeline"
        });
      }
    };
    for (let index = 0; index < ordered.length; index += 1) {
      const shot = ordered[index]!;
      if (shot.kind === "other") {
        if (runLength === 0) runStart = index;
        runLength += 1;
        const duration = shot.endSeconds - shot.startSeconds;
        if (duration > config.pacing.maxNonOriginalShotSeconds) {
          violations.push({
            code: "non_original_shot_too_long",
            severity: "error",
            message: `非原片镜头 ${shot.id} 持续 ${duration.toFixed(2)} 秒，超过上限 ${config.pacing.maxNonOriginalShotSeconds} 秒`,
            stage: "timeline"
          });
        }
      } else if (runLength > 0) {
        checkRun(index - 1);
        runLength = 0;
      }
    }
    if (runLength > 0) checkRun(ordered.length - 1);
  }

  if (!config.clips.allowAdjacentOriginalClips) {
    for (let index = 1; index < ordered.length; index += 1) {
      if (
        ordered[index - 1]!.kind === "original_clip" &&
        ordered[index]!.kind === "original_clip"
      ) {
        violations.push({
          code: "adjacent_original_clips",
          severity: "error",
          message: `镜头 ${ordered[index - 1]!.id} 与 ${ordered[index]!.id} 连续使用原片`,
          stage: "timeline"
        });
      }
    }
  }
  return { originalClipSeconds, totalDurationSeconds, totalRatio, violations };
}

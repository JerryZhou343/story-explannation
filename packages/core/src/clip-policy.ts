import type { EffectiveConfig } from "./config";
import type { QaIssue } from "./schemas/common";

export type PolicyShot = {
  id: string;
  order: number;
  startSeconds: number;
  endSeconds: number;
  kind: "original_clip" | "other";
};

export function evaluateClipPolicy(
  shots: PolicyShot[],
  totalDurationSeconds: number,
  config: EffectiveConfig
): {
  originalClipSeconds: number;
  totalDurationSeconds: number;
  totalRatio: number;
  violations: QaIssue[];
} {
  const ordered = [...shots].sort((left, right) => left.order - right.order);
  const originalClipSeconds = ordered
    .filter((shot) => shot.kind === "original_clip")
    .reduce((sum, shot) => sum + (shot.endSeconds - shot.startSeconds), 0);
  const totalRatio = totalDurationSeconds > 0 ? originalClipSeconds / totalDurationSeconds : 0;
  const violations: QaIssue[] = [];

  for (const shot of ordered.filter((item) => item.kind === "original_clip")) {
    const duration = shot.endSeconds - shot.startSeconds;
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

import type { EffectiveConfig } from "./config";
import type { SourceManifest } from "./schemas/sources";

export type DurationBasis =
  | "fixed-range"
  | "legacy-target-range"
  | "selected-option"
  | "anime-episodes"
  | "anime-subtitles"
  | "novel-characters"
  | "fallback";

export type DurationEstimate = {
  expectedSeconds: number;
  targetMinSeconds: number;
  targetMaxSeconds: number;
  basis: DurationBasis;
  explanation: string;
  animeEpisodeCount?: number;
  animeSubtitleCount?: number;
  novelEstimatedChars?: number;
};

export type OptionDurationRange = {
  minimumSeconds: number;
  maximumSeconds: number;
  expectedSeconds: number;
  basis: DurationBasis;
};

function roundSeconds(value: number): number {
  return Math.max(1, Math.round(value));
}

function clamp(value: number, minimum: number, maximum: number | null): number {
  if (value < minimum) return minimum;
  if (maximum !== null && value > maximum) return maximum;
  return value;
}

function explicitTargetRange(config: EffectiveConfig): {
  minimumSeconds: number;
  maximumSeconds: number;
} | null {
  const { targetMinSeconds, targetMaxSeconds } = config.video;
  if (targetMinSeconds === null || targetMaxSeconds === null) return null;
  if (targetMaxSeconds <= targetMinSeconds) return null;
  return {
    minimumSeconds: targetMinSeconds,
    maximumSeconds: targetMaxSeconds
  };
}

function windowForExpected(
  config: EffectiveConfig,
  expectedSeconds: number,
  applyMinimum: boolean
): { targetMinSeconds: number; targetMaxSeconds: number } {
  const policy = config.video.durationPolicy;
  const lower = expectedSeconds * (1 - policy.toleranceRatio);
  const upper = expectedSeconds * (1 + policy.toleranceRatio);
  let targetMinSeconds = applyMinimum
    ? Math.max(policy.minimumSeconds, lower)
    : lower;
  let targetMaxSeconds = policy.maximumSeconds === null
    ? upper
    : Math.min(policy.maximumSeconds, upper);
  if (targetMaxSeconds < targetMinSeconds) {
    const midpoint = (targetMinSeconds + targetMaxSeconds) / 2;
    targetMinSeconds = midpoint;
    targetMaxSeconds = midpoint;
  }
  return {
    targetMinSeconds: roundSeconds(targetMinSeconds),
    targetMaxSeconds: roundSeconds(targetMaxSeconds)
  };
}

export function estimateStoryDuration(
  config: EffectiveConfig,
  sourceManifest?: SourceManifest | null
): DurationEstimate {
  const policy = config.video.durationPolicy;
  const explicitRange = explicitTargetRange(config);
  if (explicitRange) {
    const isFixed = policy.mode === "fixed-range";
    return {
      expectedSeconds: Math.round(
        (explicitRange.minimumSeconds + explicitRange.maximumSeconds) / 2
      ),
      targetMinSeconds: explicitRange.minimumSeconds,
      targetMaxSeconds: explicitRange.maximumSeconds,
      basis: isFixed ? "fixed-range" : "legacy-target-range",
      explanation: isFixed
        ? "项目显式配置了固定时长区间"
        : "项目保留了旧版 targetMinSeconds/targetMaxSeconds 配置，按兼容区间处理"
    };
  }

  const animeVideos = sourceManifest?.sources.filter(
    (source) => source.kind === "anime_video"
  ) ?? [];
  const animeSubtitles = sourceManifest?.sources.filter(
    (source) => source.kind === "anime_subtitle"
  ) ?? [];
  const novels = sourceManifest?.sources.filter(
    (source) => source.kind === "novel"
  ) ?? [];

  let rawExpected = policy.baseSeconds;
  let basis: DurationBasis = "fallback";
  let explanation = "缺少可直接估算篇幅的动画或小说来源，使用基础时长";
  let animeEpisodeCount: number | undefined;
  let animeSubtitleCount: number | undefined;
  let novelEstimatedChars: number | undefined;

  if (animeVideos.length > 0) {
    animeEpisodeCount = animeVideos.length;
    rawExpected = policy.baseSeconds + animeEpisodeCount * policy.secondsPerEpisode;
    basis = "anime-episodes";
    explanation = `按 ${animeEpisodeCount} 个动画视频估算：${policy.baseSeconds} + ${animeEpisodeCount} × ${policy.secondsPerEpisode} 秒`;
  } else if (animeSubtitles.length > 0) {
    animeSubtitleCount = animeSubtitles.length;
    rawExpected = policy.baseSeconds + animeSubtitleCount * policy.secondsPerEpisode;
    basis = "anime-subtitles";
    explanation = `未找到动画视频，按 ${animeSubtitleCount} 个字幕文件估算：${policy.baseSeconds} + ${animeSubtitleCount} × ${policy.secondsPerEpisode} 秒`;
  } else if (novels.length > 0) {
    const bytes = novels.reduce((sum, source) => sum + source.sizeBytes, 0);
    novelEstimatedChars = Math.max(1, Math.round(bytes / 3));
    rawExpected = policy.baseSeconds +
      (novelEstimatedChars / 1000) * policy.secondsPerNovelThousandChars;
    basis = "novel-characters";
    explanation = `按小说约 ${novelEstimatedChars} 字估算：${policy.baseSeconds} + ${novelEstimatedChars}/1000 × ${policy.secondsPerNovelThousandChars} 秒`;
  }

  const expectedSeconds = Math.round(
    clamp(rawExpected, policy.minimumSeconds, policy.maximumSeconds)
  );
  const window = windowForExpected(config, expectedSeconds, true);
  return {
    expectedSeconds,
    ...window,
    basis,
    explanation,
    ...(animeEpisodeCount !== undefined ? { animeEpisodeCount } : {}),
    ...(animeSubtitleCount !== undefined ? { animeSubtitleCount } : {}),
    ...(novelEstimatedChars !== undefined ? { novelEstimatedChars } : {})
  };
}

export function resolveDurationWindow(
  config: EffectiveConfig,
  expectedOverrideSeconds?: number
): DurationEstimate {
  if (expectedOverrideSeconds !== undefined) {
    return {
      expectedSeconds: expectedOverrideSeconds,
      ...windowForExpected(config, expectedOverrideSeconds, false),
      basis: "selected-option",
      explanation: `以选定方案或脚本目标 ${expectedOverrideSeconds} 秒为基准，按 ±${Math.round(config.video.durationPolicy.toleranceRatio * 100)}% 容差计算`
    };
  }
  return estimateStoryDuration(config);
}

export function optionDurationRange(
  config: EffectiveConfig,
  sourceManifest?: SourceManifest | null
): OptionDurationRange {
  const estimate = estimateStoryDuration(config, sourceManifest);
  if (
    config.video.durationPolicy.mode === "fixed-range" ||
    estimate.basis === "legacy-target-range"
  ) {
    return {
      minimumSeconds: estimate.targetMinSeconds,
      maximumSeconds: estimate.targetMaxSeconds,
      expectedSeconds: estimate.expectedSeconds,
      basis: estimate.basis
    };
  }
  return {
    minimumSeconds: roundSeconds(
      estimate.expectedSeconds * config.video.durationPolicy.optionMinRatio
    ),
    maximumSeconds: roundSeconds(
      estimate.expectedSeconds * config.video.durationPolicy.optionMaxRatio
    ),
    expectedSeconds: estimate.expectedSeconds,
    basis: estimate.basis
  };
}

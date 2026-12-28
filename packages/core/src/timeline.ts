import { stat } from "node:fs/promises";
import path from "node:path";
import type { EffectiveConfig } from "./config";
import { evaluateClipPolicy, type PolicyShot } from "./clip-policy";
import { resolveDurationWindow } from "./duration";
import { auditScript } from "./fact-audit";
import { sha256File } from "./io";
import { validateAudioLicenses } from "./licensing";
import {
  QaReportSchema,
  TimelineSchema,
  type AssetManifest,
  type ClipStats,
  type QaReport,
  type SubtitleFile,
  type Timeline,
  type VoiceTiming
} from "./schemas/assets";
import type { QaIssue } from "./schemas/common";
import type { Script, Storyboard, VisualPlan } from "./schemas/creative";
import type { EvidenceStore } from "./schemas/evidence";
import { validateSubtitles } from "./subtitles";

const TIME_TOLERANCE_SECONDS = 0.001;
const TIMELINE_TOLERANCE_SECONDS = 0.01;
const VISUAL_ASSET_KINDS = new Set([
  "original_clip",
  "manga_panel",
  "novel_quote",
  "diagram",
  "ai_visual"
]);

type VisualAssetKind =
  | "original_clip"
  | "manga_panel"
  | "novel_quote"
  | "diagram"
  | "ai_visual";

export type TimelineBuildInput = {
  config: EffectiveConfig;
  script: Script;
  storyboard: Storyboard;
  voiceTiming: VoiceTiming;
  subtitles: SubtitleFile;
  assets: AssetManifest;
  evidence: EvidenceStore;
  expectedDurationSeconds?: number;
  hasAnimeSource?: boolean;
};

export type PreRenderValidationInput = {
  timeline: Timeline;
  script: Script;
  evidence: EvidenceStore;
  assets: AssetManifest;
  voiceTiming: VoiceTiming;
  subtitles: SubtitleFile;
  config: EffectiveConfig;
  expectedDurationSeconds?: number;
  hasAnimeSource?: boolean;
};

function timelineIssue(code: string, message: string): QaIssue {
  return {
    code,
    severity: "error",
    message,
    stage: "timeline"
  };
}

function isInsideProject(root: string, absolutePath: string): boolean {
  const relative = path.relative(root, absolutePath);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function toPolicyShots(shots: Timeline["shots"]): PolicyShot[] {
  return shots.map((shot, index) => ({
    id: shot.id,
    order: index,
    startSeconds: shot.startSeconds,
    endSeconds: shot.endSeconds,
    kind: shot.visual.type === "original_clip" ? "original_clip" : "other",
    ...(shot.visual.type === "original_clip"
      ? { clipDurationSeconds: shot.visual.endSeconds - shot.visual.startSeconds }
      : {})
  }));
}

function clipStatsMatch(stored: ClipStats, computed: ClipStats): boolean {
  if (
    Math.abs(stored.originalClipSeconds - computed.originalClipSeconds) >
      TIME_TOLERANCE_SECONDS ||
    Math.abs(stored.totalDurationSeconds - computed.totalDurationSeconds) >
      TIME_TOLERANCE_SECONDS ||
    Math.abs(stored.totalRatio - computed.totalRatio) > 1e-6
  ) {
    return false;
  }
  const signature = (issue: QaIssue) =>
    `${issue.code}|${issue.severity}|${issue.message}|${issue.stage ?? ""}`;
  const storedViolations = stored.violations.map(signature).sort();
  const computedViolations = computed.violations.map(signature).sort();
  return storedViolations.length === computedViolations.length &&
    storedViolations.every((value, index) => value === computedViolations[index]);
}

function roundSeconds(seconds: number): number {
  const rounded = Number(seconds.toFixed(3));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function expectedVisualAssetKind(visual: VisualPlan): VisualAssetKind | null {
  switch (visual.type) {
    case "original_clip":
      return "original_clip";
    case "manga_panel":
      return "manga_panel";
    case "novel_quote":
      return "novel_quote";
    case "diagram":
      return "diagram";
    case "ai_visual":
      return "ai_visual";
    case "chapter_card":
      return null;
  }
}

function allocateBeatDurations(input: {
  beat: Script["beats"][number];
  shots: Storyboard["shots"];
  voiceDuration: number;
  config: EffectiveConfig;
  issues: QaIssue[];
}): number[] {
  const { beat, shots, voiceDuration, config, issues } = input;
  const fixedDurations = shots.map((shot) =>
    shot.visual.type === "original_clip"
      ? shot.visual.endSeconds - shot.visual.startSeconds
      : null
  );
  const flexibleIndices = fixedDurations
    .map((duration, index) => duration === null ? index : -1)
    .filter((index) => index >= 0);
  const fixedTotal = fixedDurations.reduce<number>(
    (sum, duration) => sum + (duration ?? 0),
    0
  );
  const minShot = config.timing.minShotSeconds;
  const minFlexTotal = flexibleIndices.length * minShot;
  const maxSilence = config.timing.maxSilencePaddingSeconds;
  let durations: number[];

  if (flexibleIndices.length === 0) {
    durations = fixedDurations.map((duration) => duration ?? 0);
    if (voiceDuration > fixedTotal) {
      const gap = voiceDuration - fixedTotal;
      if (gap > maxSilence + TIME_TOLERANCE_SECONDS) {
        issues.push(timelineIssue(
          "beat_audio_visual_mismatch",
          `脚本段 ${beat.id} 配音 ${voiceDuration.toFixed(2)} 秒比原片 ${fixedTotal.toFixed(2)} 秒长 ${gap.toFixed(2)} 秒，超过末帧保持容差`
        ));
      }
      const lastIndex = durations.length - 1;
      durations[lastIndex] = (durations[lastIndex] ?? 0) + gap;
    } else if (fixedTotal > voiceDuration) {
      const gap = fixedTotal - voiceDuration;
      if (gap > maxSilence + TIME_TOLERANCE_SECONDS) {
        issues.push(timelineIssue(
          "beat_audio_visual_mismatch",
          `脚本段 ${beat.id} 配音 ${voiceDuration.toFixed(2)} 秒比原片 ${fixedTotal.toFixed(2)} 秒短 ${gap.toFixed(2)} 秒，超过静音容差`
        ));
      }
    }
  } else {
    const minVisualTotal = fixedTotal + minFlexTotal;
    let flexibleBudget: number;
    if (voiceDuration + TIME_TOLERANCE_SECONDS >= minVisualTotal) {
      flexibleBudget = voiceDuration - fixedTotal;
    } else {
      flexibleBudget = minFlexTotal;
      const gap = minVisualTotal - voiceDuration;
      if (gap > maxSilence + TIME_TOLERANCE_SECONDS) {
        issues.push(timelineIssue(
          "beat_audio_visual_mismatch",
          `脚本段 ${beat.id} 配音 ${voiceDuration.toFixed(2)} 秒短于最小画面时长 ${minVisualTotal.toFixed(2)} 秒，超过静音容差`
        ));
      }
    }
    const distributable = Math.max(0, flexibleBudget - minFlexTotal);
    const plannedSum = flexibleIndices.reduce(
      (sum, index) => sum + (shots[index]?.plannedSeconds ?? 0),
      0
    );
    durations = fixedDurations.map((fixed, index) => {
      if (fixed !== null) return fixed;
      const share = plannedSum > 0
        ? (distributable * (shots[index]?.plannedSeconds ?? 0)) / plannedSum
        : distributable / flexibleIndices.length;
      return minShot + share;
    });
  }

  for (let index = 0; index < durations.length; index += 1) {
    if ((durations[index] ?? 0) + TIME_TOLERANCE_SECONDS < minShot) {
      issues.push(timelineIssue(
        "shot_too_short",
        `镜头 ${shots[index]!.id} 分配时长 ${(durations[index] ?? 0).toFixed(3)} 秒低于 ${minShot} 秒`
      ));
    }
  }

  return durations;
}

export function buildTimeline(input: TimelineBuildInput): {
  timeline: Timeline;
  issues: QaIssue[];
} {
  const issues: QaIssue[] = [];
  const shotsByBeat = new Map<string, Storyboard["shots"]>();
  for (const shot of input.storyboard.shots) {
    const bucket = shotsByBeat.get(shot.beatId) ?? [];
    bucket.push(shot);
    shotsByBeat.set(shot.beatId, bucket);
  }

  const beats = [...input.script.beats].sort((left, right) => left.order - right.order);
  const timelineShots: Timeline["shots"] = [];
  const audio: Timeline["audio"] = [];
  const beatStarts = new Map<string, number>();
  const beatEnds = new Map<string, number>();
  let cursor = 0;

  for (const beat of beats) {
    const voice = input.voiceTiming.segments.find(
      (segment) => segment.beatId === beat.id && segment.status === "ok"
    );
    const beatShots = [...(shotsByBeat.get(beat.id) ?? [])]
      .sort((left, right) => left.order - right.order);
    if (!voice) {
      issues.push(timelineIssue("missing_voice_segment", `缺少脚本段 ${beat.id} 的有效配音`));
      continue;
    }
    if (beatShots.length === 0) {
      issues.push(timelineIssue("missing_shot", `脚本段 ${beat.id} 没有对应镜头`));
      continue;
    }

    const durations = allocateBeatDurations({
      beat,
      shots: beatShots,
      voiceDuration: voice.durationSeconds,
      config: input.config,
      issues
    });
    const beatDuration = durations.reduce((sum, duration) => sum + duration, 0);
    const beatStart = roundSeconds(cursor);
    beatStarts.set(beat.id, beatStart);
    let elapsed = 0;
    let shotStart = beatStart;

    for (let index = 0; index < beatShots.length; index += 1) {
      const shot = beatShots[index]!;
      elapsed += durations[index] ?? 0;
      const isLast = index === beatShots.length - 1;
      const targetEnd = beatStart + (isLast ? beatDuration : elapsed);
      let shotEnd = roundSeconds(targetEnd);
      if (shotEnd <= shotStart) {
        shotEnd = roundSeconds(shotStart + 0.001);
      }

      const expectedKind = expectedVisualAssetKind(shot.visual);
      const asset = expectedKind === null
        ? undefined
        : input.assets.assets.find(
            (item) => item.shotId === shot.id && item.kind === expectedKind
          );
      if (expectedKind !== null && !asset) {
        issues.push(timelineIssue(
          "missing_asset",
          `镜头 ${shot.id} 缺少 ${expectedKind} 素材`
        ));
      }
      timelineShots.push({
        id: shot.id,
        beatId: shot.beatId,
        order: shot.order,
        startSeconds: shotStart,
        endSeconds: shotEnd,
        visual: shot.visual,
        assetIds: asset ? [asset.id] : [],
        subtitleCueIds: [],
        aiLabel: shot.visual.type === "ai_visual" ? shot.visual.label : null
      });
      shotStart = shotEnd;
    }

    cursor = shotStart;
    beatEnds.set(beat.id, roundSeconds(cursor));
    const desiredAudioEnd = roundSeconds(beatStart + voice.durationSeconds);
    const audioEnd = desiredAudioEnd > beatStart
      ? Math.min(desiredAudioEnd, cursor)
      : Math.min(roundSeconds(beatStart + 0.001), cursor);
    if (audioEnd > beatStart) {
      audio.push({
        id: `audio_voice_${beat.id}`,
        beatId: beat.id,
        assetId: null,
        path: voice.path,
        startSeconds: beatStart,
        endSeconds: audioEnd,
        volume: 1
      });
    } else {
      issues.push(timelineIssue(
        "voice_audio_collapsed",
        `脚本段 ${beat.id} 的配音轨道没有可用时长`
      ));
    }
  }

  for (const external of input.assets.assets.filter((asset) => asset.kind === "audio")) {
    if (external.audioPlacement) {
      const startSeconds = beatStarts.get(external.audioPlacement.startBeatId);
      const endSeconds = beatEnds.get(external.audioPlacement.endBeatId);
      if (startSeconds === undefined || endSeconds === undefined || endSeconds <= startSeconds) {
        issues.push(timelineIssue(
          "orphan_audio_asset",
          `背景音乐 ${external.id} 的脚本段范围无效: ${external.audioPlacement.startBeatId}–${external.audioPlacement.endBeatId}`
        ));
        continue;
      }
      if (
        external.durationSeconds !== undefined &&
        endSeconds - startSeconds > external.durationSeconds + TIMELINE_TOLERANCE_SECONDS
      ) {
        issues.push(timelineIssue(
          "audio_placement_exceeds_duration",
          `背景音乐 ${external.id} 需要 ${(endSeconds - startSeconds).toFixed(2)} 秒，但素材只有 ${external.durationSeconds.toFixed(2)} 秒`
        ));
      }
      audio.push({
        id: `audio_${external.id}`,
        beatId: external.audioPlacement.startBeatId,
        assetId: external.id,
        path: external.path,
        startSeconds,
        endSeconds,
        volume: external.audioPlacement.volume,
        ...(external.audioPlacement.fadeInSeconds !== undefined
          ? { fadeInSeconds: external.audioPlacement.fadeInSeconds }
          : {}),
        ...(external.audioPlacement.fadeOutSeconds !== undefined
          ? { fadeOutSeconds: external.audioPlacement.fadeOutSeconds }
          : {}),
        ...(external.audioPlacement.duckUnderVoice !== undefined
          ? { duckUnderVoice: external.audioPlacement.duckUnderVoice }
          : {}),
        ...(external.audioPlacement.mood !== undefined
          ? { mood: external.audioPlacement.mood }
          : {})
      });
      continue;
    }
    const matchingShot = external.shotId === null
      ? undefined
      : timelineShots.find((shot) => shot.id === external.shotId);
    if (!matchingShot) {
      issues.push(timelineIssue(
        "orphan_audio_asset",
        `音频素材 ${external.id} 没有对应镜头 ${external.shotId ?? "null"}`
      ));
      continue;
    }
    audio.push({
      id: `audio_${external.id}`,
      beatId: matchingShot.beatId,
      assetId: external.id,
      path: external.path,
      startSeconds: matchingShot.startSeconds,
      endSeconds: matchingShot.endSeconds,
      volume: 0.2
    });
  }

  const shiftedSubtitles: Timeline["subtitles"] = input.subtitles.cues.map((cue) => {
    const voice = input.voiceTiming.segments.find(
      (segment) =>
        segment.status === "ok" &&
        cue.startSeconds >= segment.startSeconds - TIME_TOLERANCE_SECONDS &&
        cue.startSeconds < segment.endSeconds
    );
    const mappedStart = voice ? beatStarts.get(voice.beatId) : undefined;
    if (!voice || mappedStart === undefined) {
      issues.push(timelineIssue(
        "subtitle_unmapped",
        `字幕 ${cue.id} 无法映射到有效配音段`
      ));
      return cue;
    }
    const shift = mappedStart - voice.startSeconds;
    return {
      ...cue,
      startSeconds: roundSeconds(cue.startSeconds + shift),
      endSeconds: roundSeconds(cue.endSeconds + shift)
    };
  });

  for (const shot of timelineShots) {
    shot.subtitleCueIds = shiftedSubtitles
      .filter((cue) =>
        cue.startSeconds >= shot.startSeconds - TIME_TOLERANCE_SECONDS &&
        cue.startSeconds < shot.endSeconds
      )
      .map((cue) => cue.id);
  }

  const clipStats = evaluateClipPolicy(
    toPolicyShots(timelineShots),
    cursor,
    input.config,
    { hasAnimeSource: input.hasAnimeSource }
  );
  const timeline = TimelineSchema.parse({
    version: 1,
    width: input.config.video.width,
    height: input.config.video.height,
    fps: input.config.video.fps,
    durationSeconds: Math.max(cursor, 0.001),
    shots: timelineShots,
    audio,
    subtitles: shiftedSubtitles,
    clipStats,
    ducking: {
      depthDb: input.config.audio.duckUnderVoiceDb,
      attackSeconds: input.config.audio.duckAttackSeconds,
      releaseSeconds: input.config.audio.duckReleaseSeconds
    }
  });

  issues.push(...clipStats.violations);
  const durationWindow = resolveDurationWindow(input.config, input.expectedDurationSeconds);
  if (
    cursor < durationWindow.targetMinSeconds ||
    cursor > durationWindow.targetMaxSeconds
  ) {
    issues.push(timelineIssue(
      "duration_out_of_range",
      `成片总时长 ${cursor.toFixed(2)} 秒不在目标范围 ${durationWindow.targetMinSeconds}–${durationWindow.targetMaxSeconds} 秒`
    ));
  }
  return { timeline, issues };
}

export function validatePreRender(input: PreRenderValidationInput): QaReport {
  const { timeline, config } = input;
  const issues: QaIssue[] = [];
  const durationWindow = resolveDurationWindow(config, input.expectedDurationSeconds);

  if (
    timeline.durationSeconds < durationWindow.targetMinSeconds ||
    timeline.durationSeconds > durationWindow.targetMaxSeconds
  ) {
    issues.push(timelineIssue(
      "duration_out_of_range",
      `成片总时长 ${timeline.durationSeconds.toFixed(2)} 秒不在目标范围 ${durationWindow.targetMinSeconds}–${durationWindow.targetMaxSeconds} 秒`
    ));
  }
  const recomputedClipStats = evaluateClipPolicy(
    toPolicyShots(timeline.shots),
    timeline.durationSeconds,
    config,
    { hasAnimeSource: input.hasAnimeSource }
  );
  issues.push(...recomputedClipStats.violations);
  if (!clipStatsMatch(timeline.clipStats, recomputedClipStats)) {
    issues.push(timelineIssue(
      "clip_stats_mismatch",
      "时间轴 clipStats 与按当前镜头和配置重新计算的结果不一致"
    ));
  }
  issues.push(...validateAudioLicenses(input.assets, config));
  issues.push(...auditScript(input.script, input.evidence, config, {
    expectedDurationSeconds: input.expectedDurationSeconds
  }).issues);
  issues.push(...validateSubtitles(input.subtitles, input.voiceTiming, config));

  for (const segment of input.voiceTiming.segments) {
    if (segment.status !== "ok") {
      issues.push(timelineIssue(
        "voice_failed",
        `配音分段 ${segment.beatId} 未成功生成`
      ));
    }
  }

  if (timeline.shots.length === 0) {
    issues.push(timelineIssue("timeline_empty", "时间轴没有任何镜头"));
  } else {
    let previousEnd = 0;
    for (let index = 0; index < timeline.shots.length; index += 1) {
      const shot = timeline.shots[index]!;
      if (index === 0) {
        if (Math.abs(shot.startSeconds) > TIMELINE_TOLERANCE_SECONDS) {
          issues.push(timelineIssue(
            "timeline_shot_gap",
            `首个镜头 ${shot.id} 未从 0 秒开始`
          ));
        }
      } else if (Math.abs(shot.startSeconds - previousEnd) > TIMELINE_TOLERANCE_SECONDS) {
        const code = shot.startSeconds < previousEnd
          ? "timeline_shot_overlap"
          : "timeline_shot_gap";
        issues.push(timelineIssue(
          code,
          `镜头 ${shot.id} 与前一个镜头不连续`
        ));
      }
      previousEnd = shot.endSeconds;
    }
    if (Math.abs(previousEnd - timeline.durationSeconds) > TIMELINE_TOLERANCE_SECONDS) {
      issues.push(timelineIssue(
        "timeline_duration_mismatch",
        "成片总时长与最后一个镜头的结束时间不一致"
      ));
    }
  }

  for (const track of timeline.audio) {
    if (track.endSeconds > timeline.durationSeconds + TIMELINE_TOLERANCE_SECONDS) {
      issues.push(timelineIssue(
        "timeline_audio_out_of_bounds",
        `音轨 ${track.id} 超出成片时长`
      ));
    }
  }
  for (const segment of input.voiceTiming.segments.filter((item) => item.status === "ok")) {
    const present = timeline.audio.some((track) =>
      track.assetId === null &&
      track.beatId === segment.beatId &&
      track.path === segment.path
    );
    if (!present) {
      issues.push(timelineIssue(
        "missing_voice_audio",
        `时间轴缺少配音段 ${segment.beatId} 的音轨`
      ));
    }
  }

  for (let index = 1; index < timeline.subtitles.length; index += 1) {
    const previous = timeline.subtitles[index - 1]!;
    const current = timeline.subtitles[index]!;
    if (current.startSeconds < previous.startSeconds - TIME_TOLERANCE_SECONDS) {
      issues.push(timelineIssue(
        "timeline_subtitle_order",
        `时间轴字幕 ${current.id} 的顺序早于前一条`
      ));
    }
  }
  const orderedByTime = [...timeline.subtitles].sort(
    (left, right) =>
      left.startSeconds - right.startSeconds ||
      left.endSeconds - right.endSeconds
  );
  let previousSubtitleEnd = -1;
  for (const cue of orderedByTime) {
    if (
      cue.startSeconds < -TIME_TOLERANCE_SECONDS ||
      cue.endSeconds > timeline.durationSeconds + TIMELINE_TOLERANCE_SECONDS
    ) {
      issues.push(timelineIssue(
        "timeline_subtitle_out_of_bounds",
        `时间轴字幕 ${cue.id} 超出成片时长`
      ));
    }
    if (cue.startSeconds < previousSubtitleEnd - TIME_TOLERANCE_SECONDS) {
      issues.push(timelineIssue(
        "timeline_subtitle_overlap",
        `时间轴字幕 ${cue.id} 与前一条重叠`
      ));
    }
    previousSubtitleEnd = Math.max(previousSubtitleEnd, cue.endSeconds);
  }

  const assetById = new Map(input.assets.assets.map((asset) => [asset.id, asset]));
  for (const shot of timeline.shots) {
    const expectedKind = expectedVisualAssetKind(shot.visual);
    if (expectedKind !== null) {
      if (shot.assetIds.length === 0) {
        issues.push(timelineIssue(
          "missing_asset",
          `时间轴镜头 ${shot.id} 没有素材`
        ));
      } else {
        const unknownIds = shot.assetIds.filter((assetId) => !assetById.has(assetId));
        for (const assetId of unknownIds) {
          issues.push(timelineIssue(
            "unknown_asset",
            `时间轴镜头 ${shot.id} 引用了不存在的素材 ${assetId}`
          ));
        }
        const linked = shot.assetIds
          .map((assetId) => assetById.get(assetId))
          .filter((asset): asset is NonNullable<typeof asset> => asset !== undefined);
        if (linked.length > 0 && !linked.some((asset) => asset.kind === expectedKind)) {
          issues.push(timelineIssue(
            "asset_kind_mismatch",
            `时间轴镜头 ${shot.id} 的素材类型与画面类型 ${shot.visual.type} 不匹配`
          ));
        }
      }
    }

    if (shot.visual.type === "ai_visual") {
      const linked = shot.assetIds
        .map((assetId) => assetById.get(assetId))
        .filter((asset): asset is NonNullable<typeof asset> => asset !== undefined);
      const hasLabeledAiAsset = linked.some(
        (asset) => asset.kind === "ai_visual" && asset.provenance.aiGenerated
      );
      if (!shot.aiLabel || !hasLabeledAiAsset) {
        issues.push(timelineIssue(
          "ai_visual_unlabeled",
          `AI 示意镜头 ${shot.id} 缺少可见标签或 aiGenerated 来源记录`
        ));
      }
    }
  }

  for (const missing of input.assets.missing) {
    const warning = missing.severity === "warning";
    issues.push({
      code: warning ? "missing_audio" : "missing_asset",
      severity: warning ? "warning" : "error",
      message: `镜头 ${missing.shotId} 缺少素材: ${missing.reason}`,
      stage: "timeline"
    });
  }

  return QaReportSchema.parse({
    version: 1,
    phase: "prerender",
    passed: issues.every((issue) => issue.severity !== "error"),
    issues,
    metrics: {
      durationSeconds: timeline.durationSeconds,
      originalClipRatio: recomputedClipStats.totalRatio,
      shotCount: timeline.shots.length
    }
  });
}

export async function validateTimelineAssetIntegrity(input: {
  projectDir: string;
  timeline: Timeline;
  assets: AssetManifest;
  voiceTiming?: VoiceTiming;
}): Promise<QaIssue[]> {
  const root = path.resolve(input.projectDir);
  const issues: QaIssue[] = [];
  const pushIssue = (code: string, message: string) => {
    const key = `${code}|timeline|${message}`;
    if (!issues.some((issue) => `${issue.code}|${issue.stage ?? ""}|${issue.message}` === key)) {
      issues.push(timelineIssue(code, message));
    }
  };
  const assetById = new Map(input.assets.assets.map((asset) => [asset.id, asset]));
  const fileStates = new Map<string, "ok" | "outside" | "missing" | "mismatch">();

  const checkAssetFile = async (
    asset: AssetManifest["assets"][number]
  ): Promise<"ok" | "outside" | "missing" | "mismatch"> => {
    const cached = fileStates.get(asset.id);
    if (cached) return cached;
    const absolutePath = path.resolve(root, asset.path);
    let state: "ok" | "outside" | "missing" | "mismatch";
    if (!isInsideProject(root, absolutePath)) {
      state = "outside";
    } else {
      const fileInfo = await stat(absolutePath).catch(() => null);
      if (!fileInfo?.isFile()) {
        state = "missing";
      } else {
        const actualHash = await sha256File(absolutePath).catch(() => null);
        state = actualHash === null
          ? "missing"
          : actualHash === asset.sha256
            ? "ok"
            : "mismatch";
      }
    }
    fileStates.set(asset.id, state);
    return state;
  };

  const pushAssetFileIssues = async (
    asset: AssetManifest["assets"][number]
  ): Promise<void> => {
    const state = await checkAssetFile(asset);
    if (state === "outside") {
      pushIssue(
        "asset_path_outside_project",
        `素材 ${asset.id} 路径超出项目目录（must stay inside project）: ${asset.path}`
      );
    } else if (state === "missing") {
      pushIssue(
        "asset_file_missing",
        `素材 ${asset.id} 文件不存在: ${asset.path}`
      );
    } else if (state === "mismatch") {
      pushIssue(
        "asset_hash_mismatch",
        `素材 ${asset.id} 哈希与清单不一致: ${asset.path}`
      );
    }
  };

  for (const asset of input.assets.assets) {
    if (VISUAL_ASSET_KINDS.has(asset.kind)) {
      await pushAssetFileIssues(asset);
    }
  }

  for (const shot of input.timeline.shots) {
    for (const assetId of shot.assetIds) {
      const asset = assetById.get(assetId);
      if (!asset) {
        pushIssue(
          "unknown_asset",
          `时间轴镜头 ${shot.id} 引用了不存在的素材 ${assetId}`
        );
        continue;
      }
      if (asset.shotId !== shot.id) {
        pushIssue(
          "asset_shot_mismatch",
          `素材 ${asset.id} 的镜头编号 ${asset.shotId ?? "null"} 与时间轴镜头 ${shot.id} 不一致`
        );
      }
    }
  }

  for (const track of input.timeline.audio) {
    if (track.assetId === null) continue;
    const asset = assetById.get(track.assetId);
    if (!asset) {
      pushIssue(
        "unknown_asset",
        `时间轴音轨 ${track.id} 引用了不存在的素材 ${track.assetId}`
      );
      continue;
    }
    if (asset.kind !== "audio") {
      pushIssue(
        "audio_asset_kind_mismatch",
        `时间轴音轨 ${track.id} 引用的素材 ${asset.id} 不是 audio 类型`
      );
    }
    if (asset.path !== track.path) {
      pushIssue(
        "audio_asset_path_mismatch",
        `时间轴音轨 ${track.id} 的路径 ${track.path} 与素材 ${asset.id} 的清单路径 ${asset.path} 不一致`
      );
    }
    await pushAssetFileIssues(asset);
  }

  const voiceTracks = input.timeline.audio.filter((track) => track.assetId === null);
  if (voiceTracks.length > 0 && !input.voiceTiming) {
    pushIssue(
      "voice_timing_missing",
      "时间轴包含配音轨，但缺少 voice-timing.json，无法校验配音完整性"
    );
  }
  if (input.voiceTiming) {
    for (const track of voiceTracks) {
      const matchingSegments = input.voiceTiming.segments.filter(
        (segment) =>
          segment.status === "ok" &&
          segment.beatId === track.beatId
      );
      if (matchingSegments.length !== 1) {
        pushIssue(
          "voice_timing_mismatch",
          `时间轴配音轨 ${track.id} 需要且只能对应一个有效的脚本段 ${track.beatId}`
        );
        continue;
      }
      const segment = matchingSegments[0]!;
      if (segment.path !== track.path) {
        pushIssue(
          "voice_path_mismatch",
          `时间轴配音轨 ${track.id} 的路径 ${track.path} 与配音分段 ${segment.id} 的路径 ${segment.path} 不一致`
        );
      }
      if (!segment.sha256) {
        pushIssue(
          "voice_hash_missing",
          `配音分段 ${segment.beatId} 缺少 SHA-256 摘要`
        );
      }
      const absolutePath = path.resolve(root, track.path);
      if (!isInsideProject(root, absolutePath)) {
        pushIssue(
          "voice_path_outside_project",
          `配音分段 ${segment.beatId} 路径超出项目目录（must stay inside project）: ${track.path}`
        );
        continue;
      }
      const fileInfo = await stat(absolutePath).catch(() => null);
      if (!fileInfo?.isFile()) {
        pushIssue(
          "voice_file_missing",
          `配音分段 ${segment.beatId} 文件不存在: ${track.path}`
        );
        continue;
      }
      if (segment.sha256) {
        const actualHash = await sha256File(absolutePath).catch(() => null);
        if (actualHash === null) {
          pushIssue(
            "voice_file_missing",
            `配音分段 ${segment.beatId} 文件无法读取: ${track.path}`
          );
        } else if (actualHash !== segment.sha256) {
          pushIssue(
            "voice_hash_mismatch",
            `配音分段 ${segment.beatId} 的 SHA-256 与配音文件不一致: ${track.path}`
          );
        }
      }
    }
  }

  return issues;
}

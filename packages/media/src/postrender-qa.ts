import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";
import {
  QaReportSchema,
  sha256File,
  type EffectiveConfig,
  type QaIssue,
  type QaReport,
  type StageId,
  type Timeline
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";

const LOUDNESS_WARNING_TOLERANCE_LUFS = 4;
const DURATION_TOLERANCE_SECONDS = 0.75;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseSilenceSegments(stderr: string): Array<[number, number]> {
  const starts = [...stderr.matchAll(/silence_start:\s*(-?\d+(?:\.\d+)?)/g)]
    .map((match) => Number(match[1]));
  const ends = [...stderr.matchAll(/silence_end:\s*(-?\d+(?:\.\d+)?)/g)]
    .map((match) => Number(match[1]));
  const segments: Array<[number, number]> = [];
  const count = Math.min(starts.length, ends.length);
  for (let index = 0; index < count; index += 1) {
    const start = starts[index]!;
    const end = ends[index]!;
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      segments.push([Math.max(0, start), end]);
    }
  }
  return segments;
}

function parseIntegratedLoudness(stderr: string): number | null {
  const matches = [...stderr.matchAll(
    /Integrated loudness:[\s\S]{0,120}?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g
  )];
  const last = matches.at(-1);
  if (!last) return null;
  const value = Number(last[1]);
  return Number.isFinite(value) ? value : null;
}

async function summarizeFile(
  filePath: string
): Promise<{ sha256: string; bytes: number } | null> {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) return null;
  const sha256 = await sha256File(filePath).catch(() => null);
  return sha256 === null ? null : { sha256, bytes: info.size };
}

export type QaSummaryBinding = {
  label: string;
  filePath: string;
  sha256Metric: string;
  bytesMetric?: string;
  requiresSummary?: boolean;
  stage?: StageId;
};

export async function validateQaSummaryBindings(input: {
  qa: QaReport;
  bindings: QaSummaryBinding[];
  stage?: StageId;
}): Promise<QaIssue[]> {
  const issues: QaIssue[] = [];
  const pushIssue = (stage: StageId, code: string, message: string) => {
    const key = `${code}|${stage}|${message}`;
    if (!issues.some(
      (issue) => `${issue.code}|${issue.stage ?? ""}|${issue.message}` === key
    )) {
      issues.push({ code, severity: "error", message, stage });
    }
  };

  for (const binding of input.bindings) {
    const stage = binding.stage ?? input.stage ?? "render";
    const requiresSummary = binding.requiresSummary ?? true;
    const shaValue = input.qa.metrics[binding.sha256Metric];
    const shaValid =
      typeof shaValue === "string" &&
      /^[a-f0-9]{64}$/.test(shaValue);
    if (!shaValid && (requiresSummary || shaValue !== undefined)) {
      pushIssue(
        stage,
        "qa_media_summary_missing",
        `${binding.label} 的 QA 摘要 ${binding.sha256Metric} 缺失或无效`
      );
    }

    let bytesValue: number | null = null;
    let bytesValid = false;
    if (binding.bytesMetric) {
      const rawBytes = input.qa.metrics[binding.bytesMetric];
      bytesValid =
        typeof rawBytes === "number" &&
        Number.isInteger(rawBytes) &&
        rawBytes >= 0;
      if (!bytesValid && (requiresSummary || rawBytes !== undefined)) {
        pushIssue(
          stage,
          "qa_media_summary_missing",
          `${binding.label} 的 QA 大小指标 ${binding.bytesMetric} 缺失或无效`
        );
      } else if (bytesValid) {
        bytesValue = rawBytes as number;
      }
    }

    const bytesRaw = binding.bytesMetric
      ? input.qa.metrics[binding.bytesMetric]
      : undefined;
    const hasAnyMetric = shaValue !== undefined || bytesRaw !== undefined;
    if (!requiresSummary && !hasAnyMetric) continue;

    const fileInfo = await stat(binding.filePath).catch(() => null);
    if (!fileInfo?.isFile()) {
      pushIssue(
        stage,
        "qa_media_file_missing",
        `${binding.label} 文件不存在: ${binding.filePath}`
      );
      continue;
    }
    if (bytesValue !== null && fileInfo.size !== bytesValue) {
      pushIssue(
        stage,
        "qa_media_size_mismatch",
        `${binding.label} 文件大小 ${fileInfo.size} 字节与 QA 记录 ${bytesValue} 字节不一致`
      );
    }
    if (shaValid) {
      const actualHash = await sha256File(binding.filePath).catch(() => null);
      if (actualHash === null) {
        pushIssue(
          stage,
          "qa_media_file_missing",
          `${binding.label} 文件无法读取: ${binding.filePath}`
        );
      } else if (actualHash !== shaValue) {
        pushIssue(
          stage,
          "qa_media_hash_mismatch",
          `${binding.label} 的 SHA-256 与 QA 记录不一致`
        );
      }
    }
  }

  return issues;
}

export async function runPostRenderQa(input: {
  videoPath: string;
  config: EffectiveConfig;
  timeline: Timeline;
  contactSheetPath?: string;
  coverPath?: string;
  timelinePath?: string;
  propsPath?: string;
}): Promise<QaReport> {
  const issues: QaIssue[] = [];
  const metrics: QaReport["metrics"] = {};

  const videoSummary = await summarizeFile(input.videoPath);
  if (videoSummary) {
    metrics.videoSha256 = videoSummary.sha256;
    metrics.videoBytes = videoSummary.bytes;
  } else {
    issues.push({
      code: "media_unreadable",
      severity: "error",
      message: `无法读取成片文件: ${input.videoPath}`,
      stage: "render"
    });
  }

  if (input.coverPath) {
    const coverSummary = await summarizeFile(input.coverPath);
    if (coverSummary) {
      metrics.coverSha256 = coverSummary.sha256;
      metrics.coverBytes = coverSummary.bytes;
    } else {
      issues.push({
        code: "cover_missing",
        severity: "error",
        message: `无法读取封面文件: ${input.coverPath}`,
        stage: "render"
      });
    }
  }

  if (input.timelinePath) {
    const timelineSummary = await summarizeFile(input.timelinePath);
    if (timelineSummary) {
      metrics.timelineSha256 = timelineSummary.sha256;
    } else {
      issues.push({
        code: "timeline_missing",
        severity: "error",
        message: `无法读取时间轴文件: ${input.timelinePath}`,
        stage: "render"
      });
    }
  }

  if (input.propsPath) {
    const propsSummary = await summarizeFile(input.propsPath);
    if (propsSummary) {
      metrics.propsSha256 = propsSummary.sha256;
    } else {
      issues.push({
        code: "props_missing",
        severity: "error",
        message: `无法读取渲染参数文件: ${input.propsPath}`,
        stage: "render"
      });
    }
  }

  let metadata: Awaited<ReturnType<typeof probeMedia>> | null = null;
  if (videoSummary) {
    try {
      metadata = await probeMedia(input.videoPath);
    } catch (error) {
      issues.push({
        code: "media_unreadable",
        severity: "error",
        message: `成片媒体探测失败: ${errorMessage(error)}`,
        stage: "render"
      });
    }
  }

  if (!metadata) {
    return QaReportSchema.parse({
      version: 1,
      phase: "postrender",
      passed: false,
      issues,
      metrics
    });
  }

  if (!metadata.formatName.toLowerCase().split(",").includes("mp4")) {
    issues.push({
      code: "wrong_container",
      severity: "error",
      message: `成片容器 ${metadata.formatName} 不是 MP4`,
      stage: "render"
    });
  }
  if (
    metadata.width !== input.config.video.width ||
    metadata.height !== input.config.video.height
  ) {
    issues.push({
      code: "wrong_resolution",
      severity: "error",
      message: `分辨率 ${metadata.width}x${metadata.height} 不符合配置 ${input.config.video.width}x${input.config.video.height}`,
      stage: "render"
    });
  }
  if (
    metadata.fps === null ||
    Math.abs(metadata.fps - input.config.video.fps) > 0.2
  ) {
    issues.push({
      code: "wrong_fps",
      severity: "error",
      message: `帧率 ${metadata.fps ?? "未知"} 不符合配置 ${input.config.video.fps}`,
      stage: "render"
    });
  }
  if (!metadata.hasAudio) {
    issues.push({
      code: "missing_audio",
      severity: "error",
      message: "成片缺少音轨",
      stage: "render"
    });
  }
  if (metadata.videoCodec !== "h264") {
    issues.push({
      code: "wrong_video_codec",
      severity: "error",
      message: `视频编码 ${metadata.videoCodec ?? "未知"} 不是 H.264`,
      stage: "render"
    });
  }
  if (metadata.hasAudio && metadata.audioCodec !== "aac") {
    issues.push({
      code: "wrong_audio_codec",
      severity: "error",
      message: `音频编码 ${metadata.audioCodec ?? "未知"} 不是 AAC`,
      stage: "render"
    });
  }
  if (
    Math.abs(metadata.durationSeconds - input.timeline.durationSeconds) >
    DURATION_TOLERANCE_SECONDS
  ) {
    issues.push({
      code: "duration_mismatch",
      severity: "error",
      message: `成片时长 ${metadata.durationSeconds.toFixed(2)} 秒与时间轴 ${input.timeline.durationSeconds.toFixed(2)} 秒偏差过大`,
      stage: "render"
    });
  }
  const videoStreamDuration =
    metadata.videoDurationSeconds ?? metadata.durationSeconds;
  if (
    metadata.hasAudio &&
    metadata.audioDurationSeconds !== null &&
    Math.abs(videoStreamDuration - metadata.audioDurationSeconds) >
      DURATION_TOLERANCE_SECONDS
  ) {
    issues.push({
      code: "av_duration_mismatch",
      severity: "error",
      message: `音视频流时长偏差过大：视频 ${videoStreamDuration.toFixed(2)} 秒，音频 ${metadata.audioDurationSeconds.toFixed(2)} 秒`,
      stage: "render"
    });
  }

  const analysis = await execa("ffmpeg", [
    "-hide_banner",
    "-nostats",
    "-i", input.videoPath,
    "-vf", "blackdetect=d=1:pix_th=0.10",
    "-af", "silencedetect=noise=-50dB:d=2,ebur128=peak=true",
    "-f", "null", "-"
  ], { reject: false });
  const stderr = analysis.stderr;
  if (analysis.exitCode !== 0) {
    const detail = stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" | ");
    issues.push({
      code: "analysis_failed",
      severity: "error",
      message: `FFmpeg 成片分析失败${detail ? `: ${detail}` : ""}`,
      stage: "render"
    });
  }

  for (const match of stderr.matchAll(
    /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)/g
  )) {
    issues.push({
      code: "black_segment",
      severity: "warning",
      message: `检测到黑帧 ${match[1]}–${match[2]} 秒`,
      stage: "render"
    });
  }
  for (const [start, end] of parseSilenceSegments(stderr)) {
    issues.push({
      code: "silence_segment",
      severity: "warning",
      message: `检测到静音 ${start.toFixed(2)}–${end.toFixed(2)} 秒`,
      stage: "render"
    });
  }

  const integratedLoudnessLufs = parseIntegratedLoudness(stderr);
  const loudnessTargetLufs = input.config.audio.targetLufs;
  if (integratedLoudnessLufs === null) {
    issues.push({
      code: "loudness_unavailable",
      severity: "warning",
      message: "无法读取整体响度",
      stage: "render"
    });
  } else if (
    integratedLoudnessLufs < loudnessTargetLufs - LOUDNESS_WARNING_TOLERANCE_LUFS ||
    integratedLoudnessLufs > loudnessTargetLufs + LOUDNESS_WARNING_TOLERANCE_LUFS
  ) {
    issues.push({
      code: "loudness_out_of_range",
      severity: "warning",
      message: `整体响度 ${integratedLoudnessLufs.toFixed(1)} LUFS 偏离目标 ${loudnessTargetLufs} LUFS`,
      stage: "render"
    });
  }

  if (input.contactSheetPath && metadata.durationSeconds > 0) {
    await mkdir(path.dirname(input.contactSheetPath), { recursive: true });
    const sampleFps = 16 / metadata.durationSeconds;
    try {
      await execa("ffmpeg", [
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-i", input.videoPath,
        "-vf", `fps=${sampleFps.toFixed(6)},scale=320:-2,tile=4x4`,
        "-frames:v", "1",
        input.contactSheetPath
      ]);
    } catch (error) {
      issues.push({
        code: "contact_sheet_failed",
        severity: "error",
        message: `抽帧预览生成失败: ${errorMessage(error)}`,
        stage: "render"
      });
    }
  }

  return QaReportSchema.parse({
    version: 1,
    phase: "postrender",
    passed: issues.every((issue) => issue.severity !== "error"),
    issues,
    metrics: {
      ...metrics,
      durationSeconds: metadata.durationSeconds,
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
      fps: metadata.fps ?? 0,
      videoCodec: metadata.videoCodec ?? "unavailable",
      audioCodec: metadata.audioCodec ?? "unavailable",
      audioDurationSeconds: metadata.audioDurationSeconds ?? 0,
      integratedLoudnessLufs: integratedLoudnessLufs ?? "unavailable",
      loudnessTargetLufs
    }
  });
}

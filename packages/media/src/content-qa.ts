import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";
import {
  ContentQaPacketSchema,
  ContentQaReportSchema,
  ContentQaReviewSchema,
  EffectiveConfigSchema,
  SourceManifestSchema,
  TimelineSchema,
  CoverMetaSchema,
  readJsonFile,
  writeJsonAtomic,
  type ContentQaPacket,
  type ContentQaReport,
  type QaIssue,
  type SourceManifest,
  type Timeline
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function sourceDisplayName(
  source: { metadata: Record<string, unknown>; relativePath: string }
): string {
  for (const key of ["title", "workTitle", "name"]) {
    const value = source.metadata[key];
    if (typeof value === "string" && value.trim().length > 0) return value.trim();
  }
  return path.basename(source.relativePath, path.extname(source.relativePath));
}

function sourceLabelForShot(
  shot: Timeline["shots"][number],
  sourceManifest: SourceManifest | null
): string | null {
  if (shot.visual.type === "chapter_card" || shot.visual.type === "diagram" || shot.visual.type === "ai_visual") {
    return null;
  }
  const sourceId = shot.visual.type === "original_clip" ||
    shot.visual.type === "manga_panel" ||
    shot.visual.type === "novel_quote"
    ? shot.visual.sourceId
    : null;
  const source = sourceManifest?.sources.find((item) => item.id === sourceId) ?? null;
  if (!source) {
    return shot.visual.type;
  }
  return sourceDisplayName(source);
}

async function extractFrame(
  videoPath: string,
  outputPath: string,
  timeSeconds: number
): Promise<void> {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await execa("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-ss", timeSeconds.toFixed(3),
    "-i", videoPath,
    "-frames:v", "1",
    "-vf", "scale=640:-2",
    "-q:v", "2",
    outputPath
  ]);
}

export async function prepareContentQa(
  projectDir: string
): Promise<ContentQaPacket> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  const timeline = await readJsonFile(
    path.join(root, "render/timeline.json"),
    TimelineSchema
  );
  const sourceManifest = await readJsonFile(
    path.join(root, "sources/source-manifest.json"),
    SourceManifestSchema
  ).catch((error: unknown) => {
    if (isMissingFileError(error)) return null;
    throw error;
  });
  const videoPath = path.join(root, "render/final.mp4");
  const metadata = await probeMedia(videoPath);
  const frameDir = path.join(root, "reports/content-qa/frames");
  await rm(frameDir, { recursive: true, force: true });
  await mkdir(frameDir, { recursive: true });
  const frameCount = 16;
  const keyframes: ContentQaPacket["keyframes"] = [];

  for (let index = 0; index < frameCount; index += 1) {
    const timeSeconds = metadata.durationSeconds * ((index + 0.5) / frameCount);
    const filename = `frame-${String(index + 1).padStart(2, "0")}.jpg`;
    const absolutePath = path.join(frameDir, filename);
    await extractFrame(videoPath, absolutePath, timeSeconds);
    const matchingShot = timeline.shots.find(
      (shot) =>
        timeSeconds >= shot.startSeconds &&
        timeSeconds < shot.endSeconds
    );
    keyframes.push({
      path: path.relative(root, absolutePath).split(path.sep).join("/"),
      timeSeconds: Number(timeSeconds.toFixed(3)),
      shotId: matchingShot?.id ?? null,
      shotKind: matchingShot?.visual.type ?? null
    });
  }

  const contactSheetPath = path.join(root, "reports/content-qa/contact-sheet.jpg");
  await mkdir(path.dirname(contactSheetPath), { recursive: true });
  await execa("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-i", videoPath,
    "-vf", `fps=${(frameCount / metadata.durationSeconds).toFixed(6)},scale=320:-2,tile=4x4`,
    "-frames:v", "1",
    contactSheetPath
  ]);

  const orderedShots = [...timeline.shots].sort(
    (left, right) => left.startSeconds - right.startSeconds
  );
  let originalClipSeconds = 0;
  let maxConsecutiveNonOriginalShots = 0;
  let currentNonOriginalRun = 0;
  let longestNonOriginalShotSeconds = 0;
  for (const shot of orderedShots) {
    const duration = shot.endSeconds - shot.startSeconds;
    if (shot.visual.type === "original_clip") {
      originalClipSeconds += duration;
      currentNonOriginalRun = 0;
    } else {
      currentNonOriginalRun += 1;
      maxConsecutiveNonOriginalShots = Math.max(
        maxConsecutiveNonOriginalShots,
        currentNonOriginalRun
      );
      longestNonOriginalShotSeconds = Math.max(
        longestNonOriginalShotSeconds,
        duration
      );
    }
  }
  const totalDurationSeconds = Math.max(timeline.durationSeconds, 0.001);
  const originalClipRatio = originalClipSeconds / totalDurationSeconds;
  const shotRecords: ContentQaPacket["shots"] = orderedShots.map((shot) => ({
    id: shot.id,
    startSeconds: shot.startSeconds,
    endSeconds: shot.endSeconds,
    visualType: shot.visual.type,
    sourceLabel: sourceLabelForShot(shot, sourceManifest)
  }));

  const coverPath = path.join(root, "render/cover.png");
  const coverInfo = await stat(coverPath).catch(() => null);
  const coverMeta = await readJsonFile(
    path.join(root, "render/cover.meta.json"),
    CoverMetaSchema
  ).catch((error: unknown) => {
    if (isMissingFileError(error)) return null;
    throw error;
  });

  const packet = ContentQaPacketSchema.parse({
    version: 1,
    generatedAt: new Date().toISOString(),
    model: config.models.vision,
    contextWindow: config.models.visionContextWindow,
    videoPath: "render/final.mp4",
    durationSeconds: metadata.durationSeconds,
    width: metadata.width ?? timeline.width,
    height: metadata.height ?? timeline.height,
    fps: metadata.fps ?? timeline.fps,
    contactSheetPath: path.relative(root, contactSheetPath).split(path.sep).join("/"),
    keyframes,
    shots: shotRecords,
    stats: {
      shotCount: timeline.shots.length,
      originalClipSeconds: Number(originalClipSeconds.toFixed(3)),
      originalClipRatio: Number(originalClipRatio.toFixed(6)),
      nonOriginalRatio: Number((1 - originalClipRatio).toFixed(6)),
      maxConsecutiveNonOriginalShots,
      longestNonOriginalShotSeconds: Number(longestNonOriginalShotSeconds.toFixed(3))
    },
    subtitles: timeline.subtitles.map((cue) => ({
      startSeconds: cue.startSeconds,
      endSeconds: cue.endSeconds,
      text: cue.text
    })),
    coverPath: coverInfo?.isFile() ? "render/cover.png" : null,
    coverMeta,
    sources: sourceManifest?.sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      relativePath: source.relativePath,
      displayName: sourceDisplayName(source)
    })) ?? [],
    reviewInstructions: [
      `使用 ${config.models.vision}（${config.models.visionContextWindow} tokens 上下文）查看 contact sheet 和全部关键帧。`,
      "重点检查：黑帧/重复字幕/原字幕透出、画面裁切、AI 生成异常、过渡图过多、人物一致性，以及封面标题错别字和缩略图识别度。",
      "不要只看技术 QA；将模型审阅结果记录到 reports/content-qa.json，并通过 release_qa 检查。"
    ]
  });
  await writeJsonAtomic(
    path.join(root, "reports/content-qa-packet.json"),
    packet,
    ContentQaPacketSchema
  );
  return packet;
}

export async function recordContentQa(
  projectDir: string,
  reviewPath: string
): Promise<ContentQaReport> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  const packetPath = path.join(root, "reports/content-qa-packet.json");
  const packet = await readJsonFile(packetPath, ContentQaPacketSchema);
  const review = await readJsonFile(path.resolve(reviewPath), ContentQaReviewSchema);
  if (review.model !== config.models.vision) {
    throw new Error(
      `Content QA must use ${config.models.vision}; received ${review.model}`
    );
  }
  if (
    review.contextWindow !== undefined &&
    review.contextWindow !== config.models.visionContextWindow
  ) {
    throw new Error(
      `Content QA must record a ${config.models.visionContextWindow}-token context window; received ${review.contextWindow}`
    );
  }
  const issues: QaIssue[] = review.findings.map((finding) => ({
    code: `content_${finding.category}`,
    severity: finding.severity,
    message: finding.message,
    stage: "release_qa"
  }));
  const passed = review.passed &&
    issues.every((issue) => issue.severity !== "error");
  const report = ContentQaReportSchema.parse({
    version: 1,
    model: review.model,
    contextWindow: review.contextWindow ?? config.models.visionContextWindow,
    reviewedAt: new Date().toISOString(),
    passed,
    summary: review.summary,
    packetPath: path.relative(root, packetPath).split(path.sep).join("/"),
    contactSheetPath: packet.contactSheetPath,
    keyframePaths: packet.keyframes.map((frame) => frame.path),
    findings: review.findings,
    issues
  });
  await writeJsonAtomic(
    path.join(root, "reports/content-qa.json"),
    report,
    ContentQaReportSchema
  );
  return report;
}

export async function validateContentQaReport(
  projectDir: string,
  config: { models: { vision: string; visionContextWindow: number } }
): Promise<QaIssue[]> {
  const root = path.resolve(projectDir);
  const issues: QaIssue[] = [];
  let report: ContentQaReport;
  try {
    report = await readJsonFile(
      path.join(root, "reports/content-qa.json"),
      ContentQaReportSchema
    );
  } catch {
    return [{
      code: "content_qa_missing",
      severity: "error",
      message: "缺少 reports/content-qa.json，多模态内容审阅尚未完成",
      stage: "release_qa"
    }];
  }
  if (report.model !== config.models.vision) {
    issues.push({
      code: "content_qa_wrong_model",
      severity: "error",
      message: `内容 QA 使用了 ${report.model}，应为 ${config.models.vision}`,
      stage: "release_qa"
    });
  }
  if (report.contextWindow !== config.models.visionContextWindow) {
    issues.push({
      code: "content_qa_wrong_context_window",
      severity: "error",
      message: `内容 QA 上下文窗口记录为 ${report.contextWindow}，应为 ${config.models.visionContextWindow}`,
      stage: "release_qa"
    });
  }
  if (!report.passed || report.findings.some((finding) => finding.severity === "error")) {
    issues.push({
      code: "content_qa_failed",
      severity: "error",
      message: "多模态内容 QA 未通过",
      stage: "release_qa"
    });
  }
  for (const pathValue of [report.packetPath, report.contactSheetPath, ...report.keyframePaths]) {
    const absolute = path.resolve(root, pathValue);
    const info = await stat(absolute).catch(() => null);
    if (!info?.isFile()) {
      issues.push({
        code: "content_qa_asset_missing",
        severity: "error",
        message: `内容 QA 证据文件不存在: ${pathValue}`,
        stage: "release_qa"
      });
    }
  }
  return issues;
}

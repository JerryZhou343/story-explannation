import { access, mkdir, mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  ContentQaReportSchema,
  EffectiveConfigSchema,
  SourceManifestSchema,
  TimelineSchema,
  writeJsonAtomic,
  type EffectiveConfig
} from "@story-diff/core";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import {
  prepareContentQa,
  recordContentQa,
  validateContentQaReport
} from "../packages/media/src/content-qa";

async function createContentQaProject(): Promise<{
  projectDir: string;
  config: EffectiveConfig;
}> {
  const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-content-qa-"));
  for (const directory of ["sources/anime", "render", "reports"]) {
    await mkdir(path.join(projectDir, directory), { recursive: true });
  }
  const config = structuredClone(DEFAULT_CONFIG);
  config.video = {
    ...config.video,
    width: 640,
    height: 360,
    fps: 30
  };
  await writeJsonAtomic(
    path.join(projectDir, "config.effective.json"),
    config,
    EffectiveConfigSchema
  );
  await writeJsonAtomic(
    path.join(projectDir, "sources/source-manifest.json"),
    {
      version: 1,
      generatedAt: "2026-12-20T00:00:00.000Z",
      sources: [{
        id: "src_anime",
        kind: "anime_video",
        relativePath: "sources/anime/ep01.mp4",
        sizeBytes: 12,
        sha256: "a".repeat(64),
        metadata: { workTitle: "测试动画" }
      }],
      gaps: []
    },
    SourceManifestSchema
  );
  await writeJsonAtomic(
    path.join(projectDir, "render/timeline.json"),
    {
      version: 1,
      width: 640,
      height: 360,
      fps: 30,
      durationSeconds: 1.5,
      shots: [{
        id: "s1",
        beatId: "b1",
        order: 0,
        startSeconds: 0,
        endSeconds: 1.5,
        visual: {
          type: "original_clip",
          sourceId: "src_anime",
          startSeconds: 0,
          endSeconds: 1.5,
          evidenceIds: ["e1"]
        },
        assetIds: ["asset_s1"],
        subtitleCueIds: ["cue1"],
        aiLabel: null
      }],
      audio: [],
      subtitles: [{
        id: "cue1",
        startSeconds: 0,
        endSeconds: 1.5,
        text: "测试字幕"
      }],
      clipStats: {
        originalClipSeconds: 1.5,
        totalDurationSeconds: 1.5,
        totalRatio: 1,
        violations: []
      }
    },
    TimelineSchema
  );
  await execa("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-f", "lavfi",
    "-i", "testsrc2=size=640x360:rate=30",
    "-t", "1.5",
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-pix_fmt", "yuv420p",
    path.join(projectDir, "render/final.mp4")
  ]);
  return { projectDir, config };
}

describe("multimodal content QA", () => {
  it("prepares keyframes, enforces qwen4:35-a3b, and validates recorded evidence", async () => {
    const { projectDir, config } = await createContentQaProject();
    const packet = await prepareContentQa(projectDir);

    expect(packet).toMatchObject({
      model: "qwen4:35-a3b",
      contextWindow: 1_000_000,
      videoPath: "render/final.mp4",
      contactSheetPath: "reports/content-qa/contact-sheet.jpg",
      stats: {
        shotCount: 1,
        originalClipRatio: 1,
        longestNonOriginalShotSeconds: 0
      }
    });
    expect(packet.keyframes).toHaveLength(16);
    expect(packet.shots[0]?.sourceLabel).toBe("测试动画");
    await expect(access(path.join(projectDir, packet.contactSheetPath)))
      .resolves.toBeUndefined();
    await expect(access(path.join(projectDir, packet.keyframes[0]!.path)))
      .resolves.toBeUndefined();

    const reviewPath = path.join(projectDir, "reports/content-qa-review.json");
    await writeFile(
      reviewPath,
      JSON.stringify({
        version: 1,
        model: "another-vision-model",
        contextWindow: config.models.visionContextWindow,
        passed: true,
        summary: "测试",
        findings: []
      }),
      "utf8"
    );
    await expect(recordContentQa(projectDir, reviewPath))
      .rejects.toThrow(/must use qwen4:35-a3b/i);

    await writeFile(
      reviewPath,
      JSON.stringify({
        version: 1,
        model: config.models.vision,
        contextWindow: 128_000,
        passed: true,
        summary: "测试",
        findings: []
      }),
      "utf8"
    );
    await expect(recordContentQa(projectDir, reviewPath))
      .rejects.toThrow(/context window/i);

    await writeFile(
      reviewPath,
      JSON.stringify({
        version: 1,
        model: config.models.vision,
        passed: true,
        summary: "画面与封面检查通过",
        findings: [{
          category: "pacing",
          severity: "warning",
          message: "第 12 秒节奏稍慢"
        }]
      }),
      "utf8"
    );
    const report = await recordContentQa(projectDir, reviewPath);
    expect(report).toMatchObject({
      model: "qwen4:35-a3b",
      contextWindow: 1_000_000,
      passed: true
    });
    expect(report.issues).toHaveLength(1);
    expect(await validateContentQaReport(projectDir, config)).toEqual([]);

    await writeJsonAtomic(
      path.join(projectDir, "reports/content-qa.json"),
      { ...report, model: "wrong-model" },
      ContentQaReportSchema
    );
    expect(await validateContentQaReport(projectDir, config))
      .toContainEqual(expect.objectContaining({
        code: "content_qa_wrong_model",
        severity: "error"
      }));

    await unlink(path.join(projectDir, packet.contactSheetPath));
    expect(await validateContentQaReport(projectDir, config))
      .toContainEqual(expect.objectContaining({
        code: "content_qa_asset_missing",
        severity: "error"
      }));
  }, 30_000);
});

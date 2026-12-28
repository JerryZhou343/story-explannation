import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  ContentQaReportSchema,
  CoverMetaSchema,
  EffectiveConfigSchema,
  EvidenceStoreSchema,
  LicenseReportSchema,
  QaReportSchema,
  ReleaseMetadataSchema,
  SourceManifestSchema,
  TimelineSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type QaReport,
  type Timeline
} from "@story-diff/core";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { runPostRenderQa } from "../packages/media/src/postrender-qa";
import {
  buildChapters,
  buildReleasePackage,
  buildSourceAppendix
} from "../packages/media/src/release-package";
import { validateStageSemantics } from "../packages/cli/src/stage-validators";

const baseTimeline: Timeline = {
  version: 1,
  width: 1920,
  height: 1080,
  fps: 30,
  durationSeconds: 6,
  shots: [],
  audio: [],
  subtitles: [],
  clipStats: {
    originalClipSeconds: 0,
    totalDurationSeconds: 6,
    totalRatio: 0,
    violations: []
  }
};

const chapterTimeline: Timeline = TimelineSchema.parse({
  ...baseTimeline,
  shots: [{
    id: "s1",
    beatId: "b1",
    order: 0,
    startSeconds: 0,
    endSeconds: 6,
    visual: { type: "chapter_card", title: "总结" },
    assetIds: [],
    subtitleCueIds: [],
    aiLabel: null
  }]
});

async function createReleaseFixture(options: {
  passed?: boolean;
  provenanceAttribution?: string;
} = {}): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "story-diff-release-"));
  for (const directory of [
    "render",
    "reports",
    "creative",
    "analysis",
    "sources/anime",
    "assets/audio",
    "release/subtitles"
  ]) {
    await mkdir(path.join(dir, directory), { recursive: true });
  }

  await writeJsonAtomic(
    path.join(dir, "config.effective.json"),
    DEFAULT_CONFIG,
    EffectiveConfigSchema
  );
  await writeJsonAtomic(
    path.join(dir, "render/timeline.json"),
    chapterTimeline,
    TimelineSchema
  );
  await writeJsonAtomic(
    path.join(dir, "creative/release.json"),
    {
      version: 1,
      titles: ["主标题", "备选标题"],
      description: "本期比较动画、漫画和小说。",
      tags: ["动画", "漫画", "小说"]
    },
    ReleaseMetadataSchema
  );
  const sourceManifest = SourceManifestSchema.parse({
    version: 1,
    generatedAt: "2026-12-20T00:00:00.000Z",
    sources: [{
      id: "src_anime",
      kind: "anime_video",
      relativePath: "sources/anime/ep01.mp4",
      sizeBytes: 12,
      sha256: "a".repeat(64),
      metadata: {}
    }],
    gaps: []
  });
  const evidence = EvidenceStoreSchema.parse({
    version: 1,
    items: [{
      id: "e1",
      claim: "动画新增对峙",
      medium: "anime",
      status: "verified",
      locators: [{
        sourceId: "src_anime",
        type: "time",
        startSeconds: 0,
        endSeconds: 2
      }]
    }]
  });
  const assets = AssetManifestSchema.parse({
    version: 1,
    assets: [{
      id: "asset_audio_s1",
      shotId: "s1",
      kind: "audio",
      path: "assets/audio/s1.mp3",
      sha256: "b".repeat(64),
      provenance: {
        ...(options.provenanceAttribution
          ? { attribution: options.provenanceAttribution }
          : {}),
        license: {
          licenseId: "CC-BY-4.0",
          title: "背景音乐",
          author: "Artist",
          sourceUrl: "https://example.com/bgm.mp3",
          attributionText: "背景音乐：Artist（CC BY 4.0）",
          obtainedAt: "2026-12-20T00:00:00.000Z"
        },
        aiGenerated: false
      }
    }],
    missing: []
  });

  await writeJsonAtomic(
    path.join(dir, "sources/source-manifest.json"),
    sourceManifest,
    SourceManifestSchema
  );
  await writeJsonAtomic(
    path.join(dir, "analysis/evidence.json"),
    evidence,
    EvidenceStoreSchema
  );
  await writeJsonAtomic(
    path.join(dir, "assets/asset-manifest.json"),
    assets,
    AssetManifestSchema
  );
  const videoPath = path.join(dir, "render/final.mp4");
  const coverPath = path.join(dir, "render/cover.png");
  const timelinePath = path.join(dir, "render/timeline.json");
  const propsPath = path.join(dir, "render/props.json");
  await writeFile(videoPath, "fake-video", "utf8");
  await writeFile(coverPath, "fake-cover", "utf8");
  await writeFile(propsPath, "{}", "utf8");
  await writeJsonAtomic(
    path.join(dir, "render/cover.meta.json"),
    {
      version: 1,
      provider: "import",
      workflow: "import",
      model: "import",
      prompt: "测试封面",
      negativePrompt: null,
      seed: null,
      steps: null,
      cfg: null,
      samplerName: null,
      scheduler: null,
      jobId: null,
      width: 1920,
      height: 1080,
      sha256: await sha256File(coverPath),
      generatedAt: "2026-12-20T00:00:00.000Z",
      sourceImage: null
    },
    CoverMetaSchema
  );
  const [
    videoSha256,
    coverSha256,
    timelineSha256,
    propsSha256,
    videoInfo,
    coverInfo
  ] = await Promise.all([
    sha256File(videoPath),
    sha256File(coverPath),
    sha256File(timelinePath),
    sha256File(propsPath),
    stat(videoPath),
    stat(coverPath)
  ]);
  const qaReport: QaReport = {
    version: 1,
    phase: "postrender",
    passed: options.passed ?? true,
    issues: [],
    metrics: {
      durationSeconds: 6,
      integratedLoudnessLufs: -18,
      videoSha256,
      videoBytes: videoInfo.size,
      coverSha256,
      coverBytes: coverInfo.size,
      timelineSha256,
      propsSha256
    }
  };
  await writeJsonAtomic(
    path.join(dir, "reports/qa-report.json"),
    qaReport,
    QaReportSchema
  );
  await writeFile(path.join(dir, "project.json"), "{\"version\":1}\n", "utf8");
  await writeFile(path.join(dir, "state.json"), "{\"version\":1}\n", "utf8");
  await writeFile(path.join(dir, "release/subtitles/final.srt"), "1\n00:00:00,000 --> 00:00:02,000\n测试\n", "utf8");
  await writeFile(path.join(dir, "release/subtitles/final.ass"), "[Script Info]\n", "utf8");
  await mkdir(path.join(dir, "reports/content-qa"), { recursive: true });
  await writeFile(path.join(dir, "reports/content-qa/contact-sheet.jpg"), "sheet", "utf8");
  await writeFile(path.join(dir, "reports/content-qa/keyframe.jpg"), "frame", "utf8");
  await writeFile(path.join(dir, "reports/content-qa-packet.json"), "{}", "utf8");
  await writeJsonAtomic(
    path.join(dir, "reports/content-qa.json"),
    {
      version: 1,
      model: DEFAULT_CONFIG.models.vision,
      contextWindow: DEFAULT_CONFIG.models.visionContextWindow,
      reviewedAt: "2026-12-20T00:00:00.000Z",
      passed: true,
      summary: "测试通过",
      packetPath: "reports/content-qa-packet.json",
      contactSheetPath: "reports/content-qa/contact-sheet.jpg",
      keyframePaths: ["reports/content-qa/keyframe.jpg"],
      findings: [],
      issues: []
    },
    ContentQaReportSchema
  );
  return dir;
}

describe("post-render QA and release package", () => {
  it("accepts a matching 1080p video with audio and creates a contact sheet", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-qa-"));
    const videoPath = path.join(dir, "final.mp4");
    await execa("ffmpeg", [
      "-y",
      "-f", "lavfi", "-i", "color=c=blue:s=1920x1080:r=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "6",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      videoPath
    ]);
    const config = {
      ...DEFAULT_CONFIG,
      video: { ...DEFAULT_CONFIG.video, targetMinSeconds: 5, targetMaxSeconds: 30 }
    };
    const contactSheetPath = path.join(dir, "reports/contact-sheet.png");
    const coverPath = path.join(dir, "cover.png");
    const timelinePath = path.join(dir, "timeline.json");
    const propsPath = path.join(dir, "props.json");
    await writeFile(coverPath, "cover-bytes", "utf8");
    await writeFile(timelinePath, JSON.stringify(baseTimeline), "utf8");
    await writeFile(propsPath, "{}", "utf8");
    const report = await runPostRenderQa({
      videoPath,
      config,
      timeline: baseTimeline,
      contactSheetPath,
      coverPath,
      timelinePath,
      propsPath
    });
    expect(typeof report.metrics.integratedLoudnessLufs).toBe("number");
    expect(report.metrics.videoSha256).toBe(await sha256File(videoPath));
    expect(report.metrics.videoBytes).toBe((await stat(videoPath)).size);
    expect(report.metrics.coverSha256).toBe(await sha256File(coverPath));
    expect(report.metrics.coverBytes).toBe((await stat(coverPath)).size);
    expect(report.metrics.timelineSha256).toBe(await sha256File(timelinePath));
    expect(report.metrics.propsSha256).toBe(await sha256File(propsPath));
    expect(report.metrics.videoCodec).toBe("h264");
    expect(report.metrics.audioCodec).toBe("aac");
    expect(report.passed).toBe(true);
    const sheet = await stat(contactSheetPath);
    expect(sheet.isFile()).toBe(true);
    expect(sheet.size).toBeGreaterThan(0);
  }, 30_000);

  it("fails when resolution, fps, audio, or duration do not match", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-qa-bad-"));
    const videoPath = path.join(dir, "final.mp4");
    await execa("ffmpeg", [
      "-y",
      "-f", "lavfi", "-i", "color=c=red:s=640x360:r=24",
      "-t", "1",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      videoPath
    ]);
    const report = await runPostRenderQa({
      videoPath,
      config: {
        ...DEFAULT_CONFIG,
        video: { ...DEFAULT_CONFIG.video, targetMinSeconds: 5, targetMaxSeconds: 30 }
      },
      timeline: baseTimeline
    });
    expect(report.passed).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "wrong_resolution",
      severity: "error"
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "wrong_fps",
      severity: "error"
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "missing_audio",
      severity: "error"
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "duration_mismatch",
      severity: "error"
    }));
  }, 30_000);

  it("returns a schema-valid failed report when the rendered media cannot be probed", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-qa-unreadable-"));
    const videoPath = path.join(dir, "corrupt.mp4");
    await writeFile(videoPath, "not-a-media-file", "utf8");

    const report = await runPostRenderQa({
      videoPath,
      config: DEFAULT_CONFIG,
      timeline: baseTimeline
    });

    expect(() => QaReportSchema.parse(report)).not.toThrow();
    expect(report.passed).toBe(false);
    expect(report.phase).toBe("postrender");
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "media_unreadable",
      severity: "error"
    }));
    expect(report.metrics.videoSha256).toBe(await sha256File(videoPath));
    expect(report.metrics.videoBytes).toBe((await stat(videoPath)).size);
  });

  it("records errors when provided render inputs are missing", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-qa-missing-inputs-"));
    const report = await runPostRenderQa({
      videoPath: path.join(dir, "missing.mp4"),
      coverPath: path.join(dir, "missing.png"),
      timelinePath: path.join(dir, "missing-timeline.json"),
      propsPath: path.join(dir, "missing-props.json"),
      config: DEFAULT_CONFIG,
      timeline: baseTimeline
    });
    const codes = report.issues.map((issue) => issue.code);
    expect(report.passed).toBe(false);
    expect(codes).toEqual(expect.arrayContaining([
      "media_unreadable",
      "cover_missing",
      "timeline_missing",
      "props_missing"
    ]));
  });

  it("rejects non-H.264/AAC codecs and audio-video stream duration drift", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-qa-streams-"));
    const videoPath = path.join(dir, "mismatch.mp4");
    await execa("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=3",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-map", "0:v", "-map", "1:a",
      "-c:v", "mpeg4",
      "-c:a", "libmp3lame",
      "-t", "3",
      videoPath
    ]);
    const timeline: Timeline = {
      ...baseTimeline,
      width: 320,
      height: 180,
      durationSeconds: 3,
      clipStats: {
        ...baseTimeline.clipStats,
        totalDurationSeconds: 3
      }
    };
    const report = await runPostRenderQa({
      videoPath,
      timeline,
      config: {
        ...DEFAULT_CONFIG,
        video: {
          ...DEFAULT_CONFIG.video,
          width: 320,
          height: 180,
          fps: 30,
          targetMinSeconds: 1,
          targetMaxSeconds: 30
        }
      }
    });

    expect(report.passed).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "wrong_video_codec",
      severity: "error"
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "wrong_audio_codec",
      severity: "error"
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "av_duration_mismatch",
      severity: "error"
    }));
    expect(report.metrics.audioDurationSeconds).toBeCloseTo(1, 1);
  }, 30_000);

  it("builds the release package and preserves license attribution text", async () => {
    const dir = await createReleaseFixture();
    await expect(buildReleasePackage(dir)).resolves.toBeUndefined();

    expect(await readFile(path.join(dir, "release/video/final.mp4"), "utf8"))
      .toBe("fake-video");
    expect(await readFile(path.join(dir, "release/cover/cover.png"), "utf8"))
      .toBe("fake-cover");
    expect(await readFile(path.join(dir, "release/metadata/titles.md"), "utf8"))
      .toContain("- 主标题");
    expect(await readFile(path.join(dir, "release/metadata/description.md"), "utf8"))
      .toContain("背景音乐：Artist（CC BY 4.0）");
    expect(JSON.parse(await readFile(path.join(dir, "release/metadata/tags.json"), "utf8")))
      .toEqual(["动画", "漫画", "小说"]);
    expect(await readFile(path.join(dir, "release/metadata/chapters.md"), "utf8"))
      .toContain("- 00:00 总结");
    expect(await readFile(path.join(dir, "release/sources/sources.md"), "utf8"))
      .toContain("sources/anime/ep01.mp4");

    const licenseReport = await readJsonFile(
      path.join(dir, "release/sources/license-report.json"),
      LicenseReportSchema
    );
    expect(licenseReport.assets).toHaveLength(1);
    expect(licenseReport.assets[0]?.attribution)
      .toBe("背景音乐：Artist（CC BY 4.0）");

    const archive = unzipSync(new Uint8Array(
      await readFile(path.join(dir, "release/project-snapshot.zip"))
    ));
    const entries = Object.keys(archive);
    expect(entries).toContain("render/timeline.json");
    expect(entries).toContain("render/props.json");
    expect(entries).toContain("release/metadata/tags.json");
    expect(entries).toContain("release/subtitles/final.srt");
    expect(entries).not.toContain("release/video/final.mp4");
  });

  it("blocks release packaging unless post-render QA passed", async () => {
    const dir = await createReleaseFixture({ passed: false });
    await expect(buildReleasePackage(dir)).rejects.toThrow(/post-render QA did not pass/i);

    const currentQa = await readJsonFile(
      path.join(dir, "reports/qa-report.json"),
      QaReportSchema
    );
    await writeJsonAtomic(
      path.join(dir, "reports/qa-report.json"),
      { ...currentQa, phase: "prerender" },
      QaReportSchema
    );
    await expect(buildReleasePackage(dir)).rejects.toThrow(/post-render/i);
  });

  it("blocks packaging when QA summaries are missing or render media changes after QA", async () => {
    const missingSummaryDir = await createReleaseFixture();
    const qa = await readJsonFile(
      path.join(missingSummaryDir, "reports/qa-report.json"),
      QaReportSchema
    );
    const metrics = { ...qa.metrics };
    delete metrics.videoSha256;
    await writeJsonAtomic(
      path.join(missingSummaryDir, "reports/qa-report.json"),
      { ...qa, metrics },
      QaReportSchema
    );
    await expect(buildReleasePackage(missingSummaryDir))
      .rejects.toThrow(/qa_media_summary_missing/);

    const replacedDir = await createReleaseFixture();
    await writeFile(
      path.join(replacedDir, "render/final.mp4"),
      "replaced-after-qa",
      "utf8"
    );
    await expect(buildReleasePackage(replacedDir))
      .rejects.toThrow(/qa_media_hash_mismatch/);

    const timelineDir = await createReleaseFixture();
    await writeFile(path.join(timelineDir, "render/timeline.json"), "{}", "utf8");
    await expect(buildReleasePackage(timelineDir))
      .rejects.toThrow(/qa_media_hash_mismatch/);

    const propsDir = await createReleaseFixture();
    await writeFile(path.join(propsDir, "render/props.json"), "{\"drift\":true}", "utf8");
    await expect(buildReleasePackage(propsDir))
      .rejects.toThrow(/qa_media_hash_mismatch/);
  });

  it("uses the same provenance attribution fallback in description and license report", async () => {
    const attribution = "来源署名：Artist（provenance）";
    const dir = await createReleaseFixture({ provenanceAttribution: attribution });
    await buildReleasePackage(dir);

    expect(await readFile(path.join(dir, "release/metadata/description.md"), "utf8"))
      .toContain(attribution);
    const licenseReport = await readJsonFile(
      path.join(dir, "release/sources/license-report.json"),
      LicenseReportSchema
    );
    expect(licenseReport.assets[0]?.attribution).toBe(attribution);
  });

  it("validates release_qa report status and required package files", async () => {
    const dir = await createReleaseFixture();
    const report = await readJsonFile(
      path.join(dir, "reports/qa-report.json"),
      QaReportSchema
    );
    const missingIssues = await validateStageSemantics(
      dir,
      "release_qa",
      report
    );
    expect(missingIssues).toContainEqual(expect.objectContaining({
      code: "release_file_missing",
      severity: "error"
    }));

    await buildReleasePackage(dir);
    const readyIssues = await validateStageSemantics(
      dir,
      "release_qa",
      report
    );
    expect(readyIssues.filter((issue) => issue.severity === "error")).toEqual([]);

    const failedIssues = await validateStageSemantics(
      dir,
      "release_qa",
      { ...report, passed: false }
    );
    expect(failedIssues).toContainEqual(expect.objectContaining({
      code: "release_qa_failed",
      severity: "error"
    }));
  });

  it("detects QA report drift, invalid release JSON, tampered snapshots, and media mismatch", async () => {
    const dir = await createReleaseFixture();
    await buildReleasePackage(dir);
    const report = await readJsonFile(
      path.join(dir, "reports/qa-report.json"),
      QaReportSchema
    );
    const packagedQaPath = path.join(dir, "release/qa/qa-report.json");
    await writeJsonAtomic(
      packagedQaPath,
      {
        ...report,
        issues: [{
          code: "drift",
          severity: "warning",
          message: "packaged report drift",
          stage: "render"
        }]
      },
      QaReportSchema
    );
    const driftIssues = await validateStageSemantics(dir, "release_qa", report);
    expect(driftIssues).toContainEqual(expect.objectContaining({
      code: "release_qa_report_mismatch",
      severity: "error"
    }));

    await writeJsonAtomic(packagedQaPath, report, QaReportSchema);
    await writeFile(
      path.join(dir, "release/metadata/tags.json"),
      JSON.stringify({ tags: ["动画"] }),
      "utf8"
    );
    await writeFile(
      path.join(dir, "release/sources/license-report.json"),
      "{}",
      "utf8"
    );
    await writeFile(
      path.join(dir, "release/project-snapshot.zip"),
      "not-a-zip",
      "utf8"
    );
    const invalidIssues = await validateStageSemantics(dir, "release_qa", report);
    expect(invalidIssues).toContainEqual(expect.objectContaining({
      code: "release_json_invalid",
      severity: "error"
    }));
    expect(invalidIssues).toContainEqual(expect.objectContaining({
      code: "release_snapshot_invalid",
      severity: "error"
    }));

    await writeFile(
      path.join(dir, "release/video/final.mp4"),
      "tampered-release-video",
      "utf8"
    );
    expect(await validateStageSemantics(dir, "release_qa", report))
      .toContainEqual(expect.objectContaining({
        code: "qa_media_hash_mismatch",
        severity: "error"
      }));

    await writeFile(
      path.join(dir, "release/video/final.mp4"),
      "fake-video",
      "utf8"
    );
    await writeFile(
      path.join(dir, "render/final.mp4"),
      "tampered-render-video",
      "utf8"
    );
    expect(await validateStageSemantics(dir, "release_qa", report))
      .toContainEqual(expect.objectContaining({
        code: "qa_media_hash_mismatch",
        severity: "error"
      }));
  });

  it("writes Bilibili metadata with spoiler and attribution notices without uploading", async () => {
    const dir = await createReleaseFixture();
    await writeJsonAtomic(
      path.join(dir, "creative/release.json"),
      {
        version: 1,
        titles: ["默认标题"],
        description: "默认简介",
        tags: ["动画"],
        platforms: {
          bilibili: {
            title: "动画与小说结局差异：主角为何走上这条路",
            description: "本期对比动画与小说同一段关键选择的因果。",
            tags: ["动画解说", "小说改编", "剧情分析"]
          }
        }
      },
      ReleaseMetadataSchema
    );

    await buildReleasePackage(dir);

    expect(await readFile(
      path.join(dir, "release/metadata/bilibili/title.txt"),
      "utf8"
    )).toContain("动画与小说结局差异");
    const description = await readFile(
      path.join(dir, "release/metadata/bilibili/description.md"),
      "utf8"
    );
    expect(description).toContain("本期对比动画与小说同一段关键选择的因果。");
    expect(description).toContain("全季剧透提示");
    expect(description).toContain("背景音乐：Artist（CC BY 4.0）");
    expect(description).toContain("不会自动上传到哔哩哔哩或任何其他平台");
    expect((await readFile(
      path.join(dir, "release/metadata/bilibili/tags.txt"),
      "utf8"
    )).trim().split("\n")).toEqual(["动画解说", "小说改编", "剧情分析"]);
    expect(await readFile(
      path.join(dir, "release/metadata/bilibili/upload-checklist.md"),
      "utf8"
    )).toContain("不会自动上传到哔哩哔哩");
    expect(await readFile(
      path.join(dir, "release/cover/cover.meta.json"),
      "utf8"
    )).toContain("\"sha256\"");
  });

  it("builds chapter and source appendices deterministically", () => {
    expect(buildChapters(chapterTimeline, "主标题")).toBe("- 00:00 总结\n");
    const appendix = buildSourceAppendix(
      EvidenceStoreSchema.parse({
        version: 1,
        items: [{
          id: "e1",
          claim: "动画新增对峙",
          medium: "anime",
          status: "verified",
          locators: [{
            sourceId: "src_anime",
            type: "time",
            startSeconds: 0,
            endSeconds: 2
          }]
        }]
      }),
      SourceManifestSchema.parse({
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: [{
          id: "src_anime",
          kind: "anime_video",
          relativePath: "sources/anime/ep01.mp4",
          sizeBytes: 12,
          sha256: "a".repeat(64),
          metadata: {}
        }],
        gaps: []
      })
    );
    expect(appendix).toContain("## e1");
    expect(appendix).toContain("sources/anime/ep01.mp4");
  });
});

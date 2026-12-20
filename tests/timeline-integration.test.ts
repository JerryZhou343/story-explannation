import { mkdir, mkdtemp, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  EvidenceStoreSchema,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceTimingSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic
} from "@story-diff/core";
import { initProject } from "../packages/cli/src/project-service";
import { validateStageSemantics } from "../packages/cli/src/stage-validators";
import { buildProjectTimeline } from "../packages/cli/src/timeline-service";
import { validateStoryboard } from "../packages/core/src/storyboard";
import { validateSubtitles } from "../packages/core/src/subtitles";
import { buildTimeline, validatePreRender } from "../packages/core/src/timeline";
import { materializeAssets } from "../packages/media/src/materialize-assets";

describe("timeline cross-stage integration", () => {
  it("enforces original-clip policy on materialized Plan 3 assets", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-timeline-integration-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集",
      configOverrides: {
        video: { targetMinSeconds: 5, targetMaxSeconds: 30 },
        clips: { minSeconds: 1, maxSeconds: 4, maxTotalRatio: 0.5 },
        timing: { minShotSeconds: 0.5, maxSilencePaddingSeconds: 0.75 }
      }
    });
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    const sourcePath = path.join(projectDir, "sources/anime/ep01.mp4");
    await execa("ffmpeg", [
      "-y",
      "-f", "lavfi",
      "-i", "testsrc=size=320x180:rate=30",
      "-t", "6",
      "-c:v", "libx264",
      "-pix_fmt", "yuv420p",
      sourcePath
    ]);
    const sourceInfo = await stat(sourcePath);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      {
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: [{
          id: "src_anime",
          kind: "anime_video",
          relativePath: "sources/anime/ep01.mp4",
          sizeBytes: sourceInfo.size,
          sha256: await sha256File(sourcePath),
          metadata: {}
        }],
        gaps: []
      },
      SourceManifestSchema
    );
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
          endSeconds: 4
        }]
      }]
    });
    await writeJsonAtomic(
      path.join(projectDir, "analysis/evidence.json"),
      evidence,
      EvidenceStoreSchema
    );
    const script = ScriptSchema.parse({
      version: 1,
      title: "三版差异",
      thesis: "动画新增了对峙",
      beats: [{
        id: "b1",
        order: 0,
        text: "动画新增对峙，漫画没有这一段。",
        claimType: "factual",
        plannedSeconds: 6,
        evidenceIds: ["e1"],
        visualIntent: "对比",
        spoiler: false
      }]
    });
    await writeJsonAtomic(path.join(projectDir, "creative/script.json"), script, ScriptSchema);
    const storyboard = StoryboardSchema.parse({
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 4,
          narration: "动画新增对峙，",
          visual: {
            type: "original_clip",
            sourceId: "src_anime",
            startSeconds: 0,
            endSeconds: 4,
            evidenceIds: ["e1"]
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b1",
          plannedSeconds: 2,
          narration: "漫画没有这一段。",
          visual: {
            type: "diagram",
            diagramType: "comparison",
            data: {},
            evidenceIds: ["e1"]
          }
        }
      ]
    });
    await writeJsonAtomic(
      path.join(projectDir, "creative/storyboard.json"),
      storyboard,
      StoryboardSchema
    );
    const config = await readJsonFile(
      path.join(projectDir, "config.effective.json"),
      EffectiveConfigSchema
    );
    expect(validateStoryboard(storyboard, script, evidence, config)).toEqual([]);

    const assets = await materializeAssets(projectDir);
    expect(assets.missing).toEqual([]);
    expect(assets.assets.map((asset) => asset.kind))
      .toEqual(expect.arrayContaining(["original_clip", "diagram"]));

    await mkdir(path.join(projectDir, "assets/voice"), { recursive: true });
    const voicePath = path.join(projectDir, "assets/voice/b1.wav");
    await writeFile(voicePath, "voice-b1", "utf8");
    const voiceTiming = VoiceTimingSchema.parse({
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 6,
      segments: [{
        id: "voice_b1",
        beatId: "b1",
        text: "动画新增对峙，漫画没有这一段。",
        path: "assets/voice/b1.wav",
        sha256: await sha256File(voicePath),
        startSeconds: 0,
        endSeconds: 6,
        durationSeconds: 6,
        status: "ok"
      }]
    });
    await writeJsonAtomic(
      path.join(projectDir, "assets/voice-timing.json"),
      voiceTiming,
      VoiceTimingSchema
    );
    const subtitles = SubtitleFileSchema.parse({
      version: 1,
      cues: [
        { id: "cue1", startSeconds: 0, endSeconds: 4, text: "动画新增对峙，" },
        { id: "cue2", startSeconds: 4, endSeconds: 6, text: "漫画没有这一段。" }
      ]
    });
    await writeJsonAtomic(
      path.join(projectDir, "assets/subtitles.json"),
      subtitles,
      SubtitleFileSchema
    );
    expect(validateSubtitles(subtitles, voiceTiming, config)).toEqual([]);

    const built = buildTimeline({
      config,
      script,
      storyboard,
      voiceTiming,
      subtitles,
      assets,
      evidence
    });
    expect(built.timeline.shots.map((shot) => [shot.startSeconds, shot.endSeconds]))
      .toEqual([[0, 4], [4, 6]]);
    expect(built.timeline.clipStats.originalClipSeconds).toBeCloseTo(4, 3);
    expect(built.timeline.clipStats.totalDurationSeconds).toBeCloseTo(6, 3);
    expect(built.timeline.clipStats.totalRatio).toBeCloseTo(4 / 6, 5);
    expect(built.issues).toContainEqual(expect.objectContaining({
      code: "original_clip_ratio_exceeded",
      severity: "error"
    }));

    const preRender = validatePreRender({
      timeline: built.timeline,
      script,
      evidence,
      assets,
      voiceTiming,
      subtitles,
      config
    });
    expect(preRender.passed).toBe(false);
    expect(preRender.issues).toContainEqual(expect.objectContaining({
      code: "original_clip_ratio_exceeded",
      severity: "error"
    }));

    const persisted = await buildProjectTimeline(projectDir);
    expect(persisted.timeline).toEqual(built.timeline);
    expect(persisted.report.passed).toBe(false);
    expect(await readJsonFile(
      path.join(projectDir, "render/timeline.json"),
      TimelineSchema
    )).toEqual(built.timeline);
    const timelineBeforeValidation = await readFile(
      path.join(projectDir, "render/timeline.json"),
      "utf8"
    );

    const stageIssues = await validateStageSemantics(
      projectDir,
      "timeline",
      persisted.timeline
    );
    expect(stageIssues).toContainEqual(expect.objectContaining({
      code: "original_clip_ratio_exceeded"
    }));
    expect(stageIssues.some((issue) => issue.code === "timeline_mismatch")).toBe(false);
    expect(await readFile(path.join(projectDir, "render/timeline.json"), "utf8"))
      .toBe(timelineBeforeValidation);

    const tampered = {
      ...persisted.timeline,
      clipStats: { ...persisted.timeline.clipStats, violations: [] }
    };
    const tamperedIssues = await validateStageSemantics(projectDir, "timeline", tampered);
    expect(tamperedIssues).toContainEqual(expect.objectContaining({
      code: "timeline_mismatch",
      severity: "error"
    }));
    expect(await readFile(path.join(projectDir, "render/timeline.json"), "utf8"))
      .toBe(timelineBeforeValidation);

    const cli = await execa(
      "npm",
      ["run", "story-diff", "--", "timeline", projectDir],
      { cwd: process.cwd(), reject: false }
    );
    expect(cli.exitCode).not.toBe(0);
    expect(cli.stderr).toContain("original_clip_ratio_exceeded");
  }, 60_000);

  it("revalidates visual and voice file integrity at the timeline boundary", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-timeline-integrity-"));
    await initProject({
      projectDir,
      workTitle: "完整性测试",
      scope: "episode",
      scopeLabel: "第 1 集",
      configOverrides: {
        video: { targetMinSeconds: 1, targetMaxSeconds: 30 },
        clips: { maxTotalRatio: 1 },
        timing: { minShotSeconds: 0.5, maxSilencePaddingSeconds: 0.75 }
      }
    });
    const script = ScriptSchema.parse({
      version: 1,
      title: "完整性",
      thesis: "校验素材文件",
      beats: [{
        id: "b1",
        order: 0,
        text: "解说。",
        claimType: "transition",
        plannedSeconds: 2,
        evidenceIds: [],
        visualIntent: "图示",
        spoiler: false
      }]
    });
    const storyboard = StoryboardSchema.parse({
      version: 1,
      shots: [{
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "解说。",
        visual: {
          type: "diagram",
          diagramType: "timeline",
          data: {},
          evidenceIds: []
        }
      }]
    });
    const diagramPath = path.join(projectDir, "assets/diagrams/s1.json");
    await mkdir(path.dirname(diagramPath), { recursive: true });
    const diagramContent = JSON.stringify({ version: 1, marker: "diagram" });
    await writeFile(diagramPath, diagramContent, "utf8");
    const assets = AssetManifestSchema.parse({
      version: 1,
      missing: [],
      assets: [{
        id: "asset_s1",
        shotId: "s1",
        kind: "diagram",
        path: "assets/diagrams/s1.json",
        sha256: await sha256File(diagramPath),
        provenance: { aiGenerated: false }
      }]
    });
    const voicePath = path.join(projectDir, "assets/voice/b1.wav");
    await mkdir(path.dirname(voicePath), { recursive: true });
    const voiceContent = "voice-b1";
    await writeFile(voicePath, voiceContent, "utf8");
    const voiceTiming = VoiceTimingSchema.parse({
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 2,
      segments: [{
        id: "voice_b1",
        beatId: "b1",
        text: "解说。",
        path: "assets/voice/b1.wav",
        sha256: await sha256File(voicePath),
        startSeconds: 0,
        endSeconds: 2,
        durationSeconds: 2,
        status: "ok"
      }]
    });
    const subtitles = SubtitleFileSchema.parse({
      version: 1,
      cues: [{ id: "cue1", startSeconds: 0, endSeconds: 2, text: "解说。" }]
    });
    await writeJsonAtomic(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema.parse({ version: 1, items: [] }),
      EvidenceStoreSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      script,
      ScriptSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/storyboard.json"),
      storyboard,
      StoryboardSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "assets/asset-manifest.json"),
      assets,
      AssetManifestSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "assets/voice-timing.json"),
      voiceTiming,
      VoiceTimingSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "assets/subtitles.json"),
      subtitles,
      SubtitleFileSchema
    );

    const baseline = await buildProjectTimeline(projectDir);
    expect(baseline.report.passed).toBe(true);
    expect(baseline.report.issues).toEqual([]);

    await writeFile(diagramPath, "tampered-diagram", "utf8");
    const tamperedAsset = await buildProjectTimeline(projectDir);
    expect(tamperedAsset.report.passed).toBe(false);
    expect(tamperedAsset.report.issues).toContainEqual(expect.objectContaining({
      code: "asset_hash_mismatch",
      severity: "error"
    }));
    const stageIssues = await validateStageSemantics(
      projectDir,
      "timeline",
      tamperedAsset.timeline
    );
    expect(stageIssues).toContainEqual(expect.objectContaining({
      code: "asset_hash_mismatch",
      severity: "error"
    }));

    await unlink(diagramPath);
    const missingAsset = await buildProjectTimeline(projectDir);
    expect(missingAsset.report.issues).toContainEqual(expect.objectContaining({
      code: "asset_file_missing",
      severity: "error"
    }));

    await writeFile(diagramPath, diagramContent, "utf8");
    await writeFile(voicePath, "tampered-voice", "utf8");
    const tamperedVoice = await buildProjectTimeline(projectDir);
    expect(tamperedVoice.report.issues).toContainEqual(expect.objectContaining({
      code: "voice_hash_mismatch",
      severity: "error"
    }));

    await unlink(voicePath);
    const missingVoice = await buildProjectTimeline(projectDir);
    expect(missingVoice.report.issues).toContainEqual(expect.objectContaining({
      code: "voice_file_missing",
      severity: "error"
    }));

    await writeFile(voicePath, voiceContent, "utf8");
    const restored = await buildProjectTimeline(projectDir);
    expect(restored.report.passed).toBe(true);
  }, 30_000);
});

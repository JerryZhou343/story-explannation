import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  DiffMatrixSchema,
  EpisodePlanSchema,
  EvidenceStoreSchema,
  QaReportSchema,
  ReleaseMetadataSchema,
  ResearchNotesSchema,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  TimelineSchema,
  readJsonFile,
  writeJsonAtomic
} from "@story-diff/core";
import {
  approveProjectGate,
  completeProjectStage,
  initProject,
  readProject
} from "../packages/cli/src/project-service";
import { buildProjectTimeline } from "../packages/cli/src/timeline-service";
import {
  approveVoiceAudition,
  buildReleasePackage,
  createVoiceAudition,
  generateCover,
  indexProjectMedia,
  materializeAssets,
  prepareRenderProps,
  recordContentQa,
  prepareContentQa,
  runPostRenderQa,
  scanSources,
  synthesizeVoiceover,
  writeSubtitleFiles
} from "../packages/media/src";

describe("synthetic end-to-end pipeline", () => {
  it("produces a release package from local media and fake IndexTTS", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-e2e-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集",
      configOverrides: {
        video: { targetMinSeconds: 5, targetMaxSeconds: 30 },
        clips: { minSeconds: 1, maxSeconds: 4, maxTotalRatio: 0.5 },
        voice: {
          pythonPath: "python3",
          repoPath: path.resolve("tests/helpers/fake-indextts"),
          modelVersion: "v2",
          referenceAudio: "reference.wav",
          device: "cpu"
        }
      }
    });
    for (const dir of ["sources/anime", "sources/manga", "sources/novel"]) {
      await mkdir(path.join(projectDir, dir), { recursive: true });
    }
    await execa("ffmpeg", [
      "-y",
      "-f", "lavfi", "-i", "testsrc=size=1920x1080:rate=30",
      "-t", "6",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    await writeFile(
      path.join(projectDir, "sources/anime/ep01.srt"),
      "1\n00:00:00,000 --> 00:00:02,000\n动画新增对峙。\n",
      "utf8"
    );
    await sharp({
      create: { width: 100, height: 100, channels: 3, background: "#ffffff" }
    }).png().toFile(path.join(projectDir, "sources/manga/page.png"));
    await writeFile(
      path.join(projectDir, "sources/novel/book.txt"),
      "第一章 开始\n这是原文。",
      "utf8"
    );

    const scanned = await scanSources(projectDir);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      scanned,
      SourceManifestSchema
    );
    const manifest = await indexProjectMedia(projectDir);
    const anime = manifest.sources.find((source) => source.kind === "anime_video")!;
    const manga = manifest.sources.find((source) => source.kind === "manga")!;
    const novel = manifest.sources.find((source) => source.kind === "novel")!;

    await writeJsonAtomic(
      path.join(projectDir, "research/notes.json"),
      { version: 1, notes: [] },
      ResearchNotesSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "analysis/evidence.json"),
      {
        version: 1,
        items: [
          {
            id: "e1",
            claim: "动画新增对峙",
            medium: "anime",
            status: "verified",
            locators: [{
              sourceId: anime.id,
              type: "time",
              startSeconds: 0,
              endSeconds: 2
            }]
          },
          {
            id: "e2",
            claim: "漫画没有对峙",
            medium: "manga",
            status: "verified",
            locators: [{ sourceId: manga.id, type: "page", page: 1 }]
          },
          {
            id: "e3",
            claim: "小说原文",
            medium: "novel",
            status: "verified",
            locators: [{
              sourceId: novel.id,
              type: "chapter",
              chapter: "第一章 开始",
              quote: "这是原文。"
            }]
          }
        ]
      },
      EvidenceStoreSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "analysis/diff-matrix.json"),
      {
        version: 1,
        scopeLabel: "第 1 集",
        dimensions: [{
          id: "d1",
          name: "plot",
          cells: {
            anime: { status: "verified", summary: "动画有对峙", evidenceIds: ["e1"] },
            manga: { status: "verified", summary: "漫画无对峙", evidenceIds: ["e2"] },
            novel: { status: "verified", summary: "小说保留原文", evidenceIds: ["e3"] }
          },
          differenceSummary: "三版处理不同",
          evidenceIds: ["e1", "e2", "e3"]
        }],
        coverage: { anime: true, manga: true, novel: true },
        gaps: []
      },
      DiffMatrixSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/plan.json"),
      {
        version: 1,
        selectedOptionId: "o1",
        options: [1, 2, 3].map((index) => ({
          id: `o${index}`,
          title: `方案 ${index}`,
          thesis: "三版差异",
          angle: "对比",
          outline: ["开场", "对比"],
          estimatedSeconds: 6,
          evidenceIds: ["e1", "e2", "e3"],
          risks: [],
          coreTheme: "不同版本如何改写同一冲突",
          characterArcs: [{
            id: "arc1",
            character: "主角",
            start: "回避冲突",
            turningPoint: "正面交锋",
            end: "主动改变"
          }],
          audienceQuestions: [{
            id: "q1",
            question: "动画为何增加对峙",
            whyItMatters: "理解改编动机"
          }],
          causalChains: [{
            id: "chain1",
            character: "主角",
            situation: "动画新增对峙",
            belief: "必须行动",
            choice: "迎战",
            consequence: "改变局势",
            evidenceIds: ["e1"]
          }]
        }))
      },
      EpisodePlanSchema
    );
    const script = {
      version: 1 as const,
      title: "三版差异",
      thesis: "对比",
      beats: [
        {
          id: "b1",
          order: 0,
          text: "动画新增对峙。",
          claimType: "factual" as const,
          plannedSeconds: 2,
          evidenceIds: ["e1"],
          visualIntent: "片段",
          spoiler: false,
          claimChecks: [{ evidenceId: "e1", support: "direct" as const }],
          answersQuestionIds: ["q1"],
          characterArcIds: ["arc1"],
          causalChainIds: ["chain1"]
        },
        {
          id: "b2",
          order: 1,
          text: "漫画没有对峙，小说保留原文。",
          claimType: "factual" as const,
          plannedSeconds: 2,
          evidenceIds: ["e2", "e3"],
          visualIntent: "对比",
          spoiler: false,
          claimChecks: [
            { evidenceId: "e2", support: "direct" as const },
            { evidenceId: "e3", support: "direct" as const, quote: "这是原文。" }
          ]
        },
        {
          id: "b3",
          order: 2,
          text: "总结差异。",
          claimType: "opinion" as const,
          plannedSeconds: 2,
          evidenceIds: [],
          visualIntent: "总结",
          spoiler: false
        }
      ]
    };
    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      script,
      ScriptSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/storyboard.json"),
      {
        version: 1,
        shots: [
          {
            id: "s1",
            order: 0,
            beatId: "b1",
            plannedSeconds: 2,
            narration: "动画新增对峙。",
            visual: {
              type: "original_clip",
              sourceId: anime.id,
              startSeconds: 0,
              endSeconds: 2,
              evidenceIds: ["e1"]
            }
          },
          {
            id: "s2",
            order: 1,
            beatId: "b2",
            plannedSeconds: 1,
            narration: "漫画没有",
            visual: {
              type: "original_clip",
              sourceId: anime.id,
              startSeconds: 2,
              endSeconds: 3,
              evidenceIds: ["e1"]
            }
          },
          {
            id: "s3",
            order: 2,
            beatId: "b2",
            plannedSeconds: 0.5,
            narration: "对峙，",
            visual: {
              type: "manga_panel",
              sourceId: manga.id,
              page: 1,
              crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
              evidenceIds: ["e2"]
            }
          },
          {
            id: "s4",
            order: 3,
            beatId: "b2",
            plannedSeconds: 0.5,
            narration: "小说保留原文。",
            visual: {
              type: "novel_quote",
              sourceId: novel.id,
              chapter: "第一章 开始",
              quote: "这是原文。",
              evidenceIds: ["e3"]
            }
          },
          {
            id: "s5",
            order: 4,
            beatId: "b3",
            plannedSeconds: 2,
            narration: "总结差异。",
            visual: { type: "chapter_card", title: "总结" }
          }
        ]
      },
      StoryboardSchema
    );

    await completeProjectStage(projectDir, "intake");
    await completeProjectStage(projectDir, "research");
    await completeProjectStage(projectDir, "diff_matrix");
    await completeProjectStage(projectDir, "plan");
    await approveProjectGate(projectDir, "topic");
    await completeProjectStage(projectDir, "script");
    await approveProjectGate(projectDir, "script");
    await completeProjectStage(projectDir, "storyboard");
    await materializeAssets(projectDir);
    await completeProjectStage(projectDir, "assets");
    const project = await readProject(projectDir);
    await createVoiceAudition({
      projectDir,
      script,
      config: project.config
    });
    await approveVoiceAudition(projectDir);
    await synthesizeVoiceover({ projectDir, script, config: project.config });
    await completeProjectStage(projectDir, "voiceover");
    await writeSubtitleFiles(projectDir);
    await completeProjectStage(projectDir, "subtitles");
    const built = await buildProjectTimeline(projectDir);
    expect(built.report.passed).toBe(true);
    await completeProjectStage(projectDir, "timeline");
    await approveProjectGate(projectDir, "render");

    const coverInput = path.join(projectDir, "sources/cover-input.png");
    await execa("ffmpeg", [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-ss", "0.5",
      "-i", path.join(projectDir, "sources/anime/ep01.mp4"),
      "-frames:v", "1",
      coverInput
    ]);
    await generateCover({
      projectDir,
      inputPath: coverInput
    });
    await completeProjectStage(projectDir, "cover");
    await approveProjectGate(projectDir, "cover");

    await execa("ffmpeg", [
      "-y",
      "-f", "lavfi", "-i", "color=c=blue:s=1920x1080:r=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "6",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-c:a", "aac",
      path.join(projectDir, "render/final.mp4")
    ]);
    await completeProjectStage(projectDir, "render");
    await writeJsonAtomic(
      path.join(projectDir, "creative/release.json"),
      {
        version: 1,
        titles: ["动画、漫画、小说哪里不一样"],
        description: "本期比较三个版本的差异。",
        tags: ["动画", "漫画", "小说"]
      },
      ReleaseMetadataSchema
    );
    await prepareRenderProps(projectDir);
    const timeline = await readJsonFile(
      path.join(projectDir, "render/timeline.json"),
      TimelineSchema
    );
    const report = await runPostRenderQa({
      videoPath: path.join(projectDir, "render/final.mp4"),
      config: project.config,
      timeline,
      contactSheetPath: path.join(projectDir, "reports/contact-sheet.png"),
      coverPath: path.join(projectDir, "render/cover.png"),
      timelinePath: path.join(projectDir, "render/timeline.json"),
      propsPath: path.join(projectDir, "render/props.json")
    });
    await writeJsonAtomic(
      path.join(projectDir, "reports/postrender-qa.json"),
      report,
      QaReportSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "reports/qa-report.json"),
      report,
      QaReportSchema
    );
    expect(report.passed).toBe(true);
    await prepareContentQa(projectDir);
    const reviewPath = path.join(projectDir, "reports/content-qa-review.json");
    await writeFile(
      reviewPath,
      JSON.stringify({
        version: 1,
        model: project.config.models.vision,
        contextWindow: project.config.models.visionContextWindow,
        passed: true,
        summary: "成片与封面内容检查通过",
        findings: []
      }),
      "utf8"
    );
    await recordContentQa(projectDir, reviewPath);
    await buildReleasePackage(projectDir);
    await completeProjectStage(projectDir, "release_qa");
    for (const file of [
      "release/video/final.mp4",
      "release/metadata/titles.md",
      "release/sources/sources.md",
      "release/sources/license-report.json",
      "release/project-snapshot.zip"
    ]) {
      await expect(access(path.join(projectDir, file))).resolves.toBeUndefined();
    }
  }, 60_000);
});

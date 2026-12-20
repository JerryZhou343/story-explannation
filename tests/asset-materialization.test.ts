import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  DEFAULT_CONFIG,
  EffectiveConfigSchema,
  MangaIndexSchema,
  NovelIndexSchema,
  SourceManifestSchema,
  StoryboardSchema,
  VisualPlanSchema,
  readJsonFile,
  writeJsonAtomic,
  type EffectiveConfig,
  type SourceEntry
} from "@story-diff/core";
import { materializeAssets } from "../packages/media/src/materialize-assets";

function baseConfig(overrides?: (config: EffectiveConfig) => void): EffectiveConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.video = { ...config.video, targetMinSeconds: 5, targetMaxSeconds: 60 };
  config.clips = { ...config.clips, minSeconds: 1, maxSeconds: 4, maxTotalRatio: 0.5 };
  overrides?.(config);
  return config;
}

async function writeConfig(projectDir: string, config: EffectiveConfig): Promise<void> {
  await writeJsonAtomic(path.join(projectDir, "config.effective.json"), config, EffectiveConfigSchema);
}

function sourceEntry(
  id: string,
  kind: SourceEntry["kind"],
  relativePath: string,
  hashChar: string
): SourceEntry {
  return {
    id,
    kind,
    relativePath,
    sizeBytes: 1,
    sha256: hashChar.repeat(64),
    metadata: {}
  };
}

async function writeManifest(projectDir: string, sources: SourceEntry[]): Promise<void> {
  await writeJsonAtomic(
    path.join(projectDir, "sources/source-manifest.json"),
    {
      version: 1,
      generatedAt: "2026-12-20T00:00:00.000Z",
      sources,
      gaps: []
    },
    SourceManifestSchema
  );
}

async function writeStoryboard(projectDir: string, shots: unknown[]): Promise<void> {
  await writeJsonAtomic(
    path.join(projectDir, "creative/storyboard.json"),
    { version: 1, shots },
    StoryboardSchema
  );
}

const existingAudioAsset = {
  id: "asset_audio_existing",
  shotId: "s0",
  kind: "audio" as const,
  path: "assets/audio/bgm.mp3",
  sha256: "d".repeat(64),
  provenance: {
    aiGenerated: false,
    license: {
      licenseId: "CC-BY-4.0",
      title: "Theme",
      author: "Author",
      sourceUrl: "https://example.com/theme",
      attributionText: "Theme by Author, CC BY 4.0",
      obtainedAt: "2026-12-20T00:00:00.000Z"
    }
  }
};

describe("asset materialization", () => {
  it("builds a clip, a manga crop, a verified quote, and a diagram", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-"));
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await mkdir(path.join(projectDir, "analysis/source-index/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "analysis/source-index/novel"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await mkdir(path.join(projectDir, "assets/audio"), { recursive: true });
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    const image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: "#ffffff" }
    }).png().toBuffer();
    await writeFile(path.join(projectDir, "sources/manga/page.png"), image);
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "第一章 开始\n这是原文。", "utf8");
    await writeFile(path.join(projectDir, "assets/audio/bgm.mp3"), Buffer.from([1, 2, 3]));

    await writeManifest(projectDir, [
      sourceEntry("src_anime", "anime_video", "sources/anime/ep01.mp4", "a"),
      sourceEntry("src_manga", "manga", "sources/manga/page.png", "b"),
      sourceEntry("src_novel", "novel", "sources/novel/book.txt", "c")
    ]);
    await writeJsonAtomic(path.join(projectDir, "analysis/source-index/manga/src_manga.json"), {
      version: 1,
      sourceId: "src_manga",
      pageCount: 1,
      pages: [{
        page: 1,
        imagePath: "sources/manga/page.png",
        thumbnailPath: "sources/manga/page.png",
        width: 100,
        height: 100
      }]
    }, MangaIndexSchema);
    await writeJsonAtomic(path.join(projectDir, "analysis/source-index/novel/src_novel.json"), {
      version: 1,
      sourceId: "src_novel",
      encoding: "utf-8",
      chapters: [{
        index: 1,
        title: "第一章 开始",
        text: "这是原文。",
        charStart: 0,
        charEnd: 5
      }]
    }, NovelIndexSchema);
    await writeStoryboard(projectDir, [
      {
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "片段",
        visual: {
          type: "original_clip",
          sourceId: "src_anime",
          startSeconds: 0,
          endSeconds: 2,
          evidenceIds: ["e1"]
        }
      },
      {
        id: "s2",
        order: 1,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "漫画",
        visual: {
          type: "manga_panel",
          sourceId: "src_manga",
          page: 1,
          crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 },
          evidenceIds: ["e1"]
        }
      },
      {
        id: "s3",
        order: 2,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "原文",
        visual: {
          type: "novel_quote",
          sourceId: "src_novel",
          chapter: "第一章 开始",
          quote: "这是原文。",
          evidenceIds: ["e1"]
        }
      },
      {
        id: "s4",
        order: 3,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "图示",
        visual: {
          type: "diagram",
          diagramType: "timeline",
          data: { points: [1, 2] },
          evidenceIds: ["e1"]
        }
      }
    ]);
    await writeConfig(projectDir, baseConfig());
    await writeJsonAtomic(
      path.join(projectDir, "assets/asset-manifest.json"),
      { version: 1, assets: [existingAudioAsset], missing: [] },
      AssetManifestSchema
    );

    const manifest = await materializeAssets(projectDir);

    expect(manifest.missing).toEqual([]);
    expect(manifest.assets.map((asset) => asset.kind)).toEqual(
      expect.arrayContaining(["original_clip", "manga_panel", "novel_quote", "diagram", "audio"])
    );
    expect(manifest.assets.find((asset) => asset.id === existingAudioAsset.id)).toEqual(existingAudioAsset);

    const clip = manifest.assets.find((asset) => asset.kind === "original_clip");
    expect(clip?.durationSeconds).toBeGreaterThan(1.8);
    expect(clip?.durationSeconds).toBeLessThan(2.2);

    const croppedAsset = manifest.assets.find((asset) => asset.kind === "manga_panel");
    expect(croppedAsset).toBeDefined();
    const cropped = await sharp(path.join(projectDir, croppedAsset!.path)).metadata();
    expect(cropped.width).toBe(50);
    expect(cropped.height).toBe(50);

    const quoteAsset = manifest.assets.find((asset) => asset.kind === "novel_quote");
    expect(quoteAsset).toBeDefined();
    const quoteSidecar = await readJsonFile(path.join(projectDir, quoteAsset!.path), VisualPlanSchema);
    expect(quoteSidecar).toMatchObject({
      type: "novel_quote",
      sourceId: "src_novel",
      chapter: "第一章 开始",
      quote: "这是原文。"
    });

    const diagramAsset = manifest.assets.find((asset) => asset.kind === "diagram");
    expect(diagramAsset).toBeDefined();
    const diagramSidecar = await readJsonFile(path.join(projectDir, diagramAsset!.path), VisualPlanSchema);
    expect(diagramSidecar).toMatchObject({ type: "diagram", diagramType: "timeline" });

    const persisted = await readJsonFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      AssetManifestSchema
    );
    expect(persisted).toEqual(manifest);
  });

  it("records source-kind mismatches and disabled AI visuals as missing", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-missing-"));
    await mkdir(path.join(projectDir, "sources"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await writeManifest(projectDir, [
      sourceEntry("src_manga", "manga", "sources/manga/page.png", "b"),
      sourceEntry("src_novel", "novel", "sources/novel/book.txt", "c")
    ]);
    await writeStoryboard(projectDir, [
      {
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "动画",
        visual: {
          type: "original_clip",
          sourceId: "src_manga",
          startSeconds: 0,
          endSeconds: 2,
          evidenceIds: []
        }
      },
      {
        id: "s2",
        order: 1,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "漫画",
        visual: {
          type: "manga_panel",
          sourceId: "src_novel",
          page: 1,
          evidenceIds: []
        }
      },
      {
        id: "s3",
        order: 2,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "原文",
        visual: {
          type: "novel_quote",
          sourceId: "src_manga",
          chapter: "第一章",
          quote: "原文",
          evidenceIds: []
        }
      },
      {
        id: "s4",
        order: 3,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "AI",
        visual: {
          type: "ai_visual",
          prompt: "abstract background",
          label: "AI 示意"
        }
      }
    ]);
    await writeConfig(projectDir, baseConfig((config) => {
      config.aiVisuals = { ...config.aiVisuals, enabled: false };
    }));

    const manifest = await materializeAssets(projectDir);

    expect(manifest.assets).toEqual([]);
    expect(manifest.missing.map((item) => item.shotId).sort()).toEqual(["s1", "s2", "s3", "s4"]);
    expect(manifest.missing.find((item) => item.shotId === "s4")?.reason).toContain("禁用");
  });

  it("rejects a schema-invalid manga index", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-invalid-index-"));
    await mkdir(path.join(projectDir, "sources"), { recursive: true });
    await mkdir(path.join(projectDir, "analysis/source-index/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await writeManifest(projectDir, [
      sourceEntry("src_manga", "manga", "sources/manga/page.png", "b")
    ]);
    await writeFile(
      path.join(projectDir, "analysis/source-index/manga/src_manga.json"),
      JSON.stringify({ version: 1, sourceId: "src_manga", pageCount: 1 }),
      "utf8"
    );
    await writeStoryboard(projectDir, [{
      id: "s1",
      order: 0,
      beatId: "b1",
      plannedSeconds: 2,
      narration: "漫画",
      visual: { type: "manga_panel", sourceId: "src_manga", page: 1, evidenceIds: [] }
    }]);
    await writeConfig(projectDir, baseConfig());

    await expect(materializeAssets(projectDir)).rejects.toThrow();
  });

  it("records an unmatched novel quote as missing", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-quote-"));
    await mkdir(path.join(projectDir, "sources"), { recursive: true });
    await mkdir(path.join(projectDir, "analysis/source-index/novel"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await writeManifest(projectDir, [
      sourceEntry("src_novel", "novel", "sources/novel/book.txt", "c")
    ]);
    await writeJsonAtomic(path.join(projectDir, "analysis/source-index/novel/src_novel.json"), {
      version: 1,
      sourceId: "src_novel",
      encoding: "utf-8",
      chapters: [{
        index: 1,
        title: "第一章 开始",
        text: "这是原文。",
        charStart: 0,
        charEnd: 5
      }]
    }, NovelIndexSchema);
    await writeStoryboard(projectDir, [{
      id: "s1",
      order: 0,
      beatId: "b1",
      plannedSeconds: 2,
      narration: "原文",
      visual: {
        type: "novel_quote",
        sourceId: "src_novel",
        chapter: "第一章 开始",
        quote: "被改写的句子。",
        evidenceIds: []
      }
    }]);
    await writeConfig(projectDir, baseConfig());

    const manifest = await materializeAssets(projectDir);

    expect(manifest.assets).toEqual([]);
    expect(manifest.missing).toHaveLength(1);
    expect(manifest.missing[0]?.shotId).toBe("s1");
    expect(manifest.missing[0]?.reason).toContain("精确匹配原文");
  });

  it("materializes an enabled AI visual with its visible label", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-ai-"));
    await mkdir(path.join(projectDir, "sources"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await mkdir(path.join(projectDir, "assets/ai"), { recursive: true });
    await writeManifest(projectDir, []);
    await writeStoryboard(projectDir, [{
      id: "s1",
      order: 0,
      beatId: "b1",
      plannedSeconds: 2,
      narration: "AI",
      visual: {
        type: "ai_visual",
        prompt: "abstract background",
        label: "AI 示意"
      }
    }]);
    await writeConfig(projectDir, baseConfig());
    await sharp({
      create: { width: 20, height: 20, channels: 3, background: "#ffffff" }
    }).png().toFile(path.join(projectDir, "assets/ai/s1.png"));

    const manifest = await materializeAssets(projectDir);

    expect(manifest.missing).toEqual([]);
    expect(manifest.assets).toHaveLength(1);
    expect(manifest.assets[0]).toMatchObject({
      id: "asset_s1",
      shotId: "s1",
      kind: "ai_visual",
      path: "assets/ai/s1.png",
      provenance: { aiGenerated: true, attribution: "AI 示意" }
    });
  });

  it("rejects shot ids that escape the assets directory", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-escape-"));
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await writeFile(path.join(projectDir, "sources/anime/ep01.mp4"), "not-a-real-video");
    await writeManifest(projectDir, [
      sourceEntry("src_anime", "anime_video", "sources/anime/ep01.mp4", "a")
    ]);
    await writeStoryboard(projectDir, [{
      id: "../escaped",
      order: 0,
      beatId: "b1",
      plannedSeconds: 2,
      narration: "片段",
      visual: {
        type: "original_clip",
        sourceId: "src_anime",
        startSeconds: 0,
        endSeconds: 2,
        evidenceIds: []
      }
    }]);
    await writeConfig(projectDir, baseConfig());

    await expect(materializeAssets(projectDir)).rejects.toThrow("escapes");
  });

  it("preserves warning-level audio gaps when rebuilding visual assets", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-warning-gap-"));
    await mkdir(path.join(projectDir, "sources"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await writeManifest(projectDir, []);
    await writeStoryboard(projectDir, [{
      id: "s1",
      order: 0,
      beatId: "b1",
      plannedSeconds: 2,
      narration: "图示",
      visual: {
        type: "diagram",
        diagramType: "timeline",
        data: { points: [1, 2] },
        evidenceIds: []
      }
    }]);
    await writeConfig(projectDir, baseConfig());
    await writeJsonAtomic(
      path.join(projectDir, "assets/asset-manifest.json"),
      {
        version: 1,
        assets: [],
        missing: [
          { shotId: "s1", reason: "音频下载失败: timeout", severity: "warning" },
          { shotId: "s9", reason: "旧画面缺口" }
        ]
      },
      AssetManifestSchema
    );

    const manifest = await materializeAssets(projectDir);

    expect(manifest.assets).toHaveLength(1);
    expect(manifest.assets[0]).toMatchObject({ shotId: "s1", kind: "diagram" });
    expect(manifest.missing).toEqual([
      { shotId: "s1", reason: "音频下载失败: timeout", severity: "warning" }
    ]);
  });
});

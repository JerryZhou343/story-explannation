import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  MangaIndexSchema,
  NovelIndexSchema,
  SourceManifestSchema,
  StoryboardSchema,
  VisualPlanSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type AssetManifest
} from "@story-diff/core";
import { cutClip } from "./clips";
import { probeMedia } from "./ffprobe";

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, "");
}

function resolveAssetDestination(
  root: string,
  directory: string,
  filename: string
): { absolute: string; relative: string } {
  const base = path.resolve(root, directory);
  const absolute = path.resolve(base, filename);
  const relativeToBase = path.relative(base, absolute);
  if (
    !relativeToBase ||
    relativeToBase === ".." ||
    relativeToBase.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToBase)
  ) {
    throw new Error(`Asset output path escapes ${directory}: ${filename}`);
  }
  return {
    absolute,
    relative: path.relative(root, absolute).split(path.sep).join("/")
  };
}

export async function materializeAssets(projectDir: string): Promise<AssetManifest> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema);
  const sources = await readJsonFile(path.join(root, "sources/source-manifest.json"), SourceManifestSchema);
  const storyboard = await readJsonFile(path.join(root, "creative/storyboard.json"), StoryboardSchema);
  const existingPath = path.join(root, "assets/asset-manifest.json");
  const existing: AssetManifest = await exists(existingPath)
    ? await readJsonFile(existingPath, AssetManifestSchema)
    : { version: 1, assets: [], missing: [] };

  const assets = existing.assets.filter((asset) => asset.kind === "audio");
  const missing: AssetManifest["missing"] = existing.missing.filter(
    (item) => item.severity === "warning"
  );
  const sourceById = new Map(sources.sources.map((source) => [source.id, source]));

  for (const shot of [...storyboard.shots].sort((left, right) => left.order - right.order)) {
    const visual = shot.visual;
    if (visual.type === "chapter_card") continue;

    if (visual.type === "original_clip") {
      const source = sourceById.get(visual.sourceId);
      if (!source) {
        missing.push({ shotId: shot.id, reason: `不存在素材 ${visual.sourceId}` });
        continue;
      }
      if (source.kind !== "anime_video") {
        missing.push({ shotId: shot.id, reason: `素材 ${visual.sourceId} 不是动画视频` });
        continue;
      }
      const clipDuration = visual.endSeconds - visual.startSeconds;
      if (clipDuration < config.clips.minSeconds || clipDuration > config.clips.maxSeconds) {
        missing.push({
          shotId: shot.id,
          reason: `原片时长 ${clipDuration} 秒不符合 ${config.clips.minSeconds}–${config.clips.maxSeconds} 秒规则`
        });
        continue;
      }
      const output = resolveAssetDestination(root, "assets/clips", `${shot.id}.mp4`);
      await cutClip({
        inputPath: path.join(root, source.relativePath),
        startSeconds: visual.startSeconds,
        endSeconds: visual.endSeconds,
        outputPath: output.absolute
      });
      const duration = (await probeMedia(output.absolute)).durationSeconds;
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "original_clip",
        path: output.relative,
        sha256: await sha256File(output.absolute),
        durationSeconds: duration,
        provenance: {
          sourceId: source.id,
          locator: {
            sourceId: source.id,
            type: "time",
            startSeconds: visual.startSeconds,
            endSeconds: visual.endSeconds
          },
          aiGenerated: false
        }
      });
      continue;
    }

    if (visual.type === "manga_panel") {
      const source = sourceById.get(visual.sourceId);
      if (!source) {
        missing.push({ shotId: shot.id, reason: `不存在素材 ${visual.sourceId}` });
        continue;
      }
      if (source.kind !== "manga") {
        missing.push({ shotId: shot.id, reason: `素材 ${visual.sourceId} 不是漫画素材` });
        continue;
      }
      const indexFile = path.join(root, "analysis/source-index/manga", `${visual.sourceId}.json`);
      if (!(await exists(indexFile))) {
        missing.push({ shotId: shot.id, reason: `漫画索引缺失: ${visual.sourceId}` });
        continue;
      }
      const index = await readJsonFile(indexFile, MangaIndexSchema);
      const page = index.pages.find((item) => item.page === visual.page);
      if (!page) {
        missing.push({ shotId: shot.id, reason: `漫画页不存在: ${visual.sourceId}#${visual.page}` });
        continue;
      }
      const output = resolveAssetDestination(root, "assets/images", `${shot.id}.png`);
      await mkdir(path.dirname(output.absolute), { recursive: true });
      let pipeline = sharp(path.join(root, page.imagePath));
      if (visual.crop) {
        const left = Math.min(Math.max(0, Math.round(visual.crop.x * page.width)), page.width - 1);
        const top = Math.min(Math.max(0, Math.round(visual.crop.y * page.height)), page.height - 1);
        const width = Math.min(Math.max(1, Math.round(visual.crop.width * page.width)), page.width - left);
        const height = Math.min(Math.max(1, Math.round(visual.crop.height * page.height)), page.height - top);
        pipeline = pipeline.extract({ left, top, width, height });
      }
      await pipeline.png().toFile(output.absolute);
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "manga_panel",
        path: output.relative,
        sha256: await sha256File(output.absolute),
        provenance: {
          sourceId: source.id,
          locator: { sourceId: source.id, type: "page", page: visual.page },
          aiGenerated: false
        }
      });
      continue;
    }

    if (visual.type === "novel_quote") {
      const source = sourceById.get(visual.sourceId);
      if (!source) {
        missing.push({ shotId: shot.id, reason: `不存在素材 ${visual.sourceId}` });
        continue;
      }
      if (source.kind !== "novel") {
        missing.push({ shotId: shot.id, reason: `素材 ${visual.sourceId} 不是小说素材` });
        continue;
      }
      const indexFile = path.join(root, "analysis/source-index/novel", `${visual.sourceId}.json`);
      if (!(await exists(indexFile))) {
        missing.push({ shotId: shot.id, reason: `小说索引缺失: ${visual.sourceId}` });
        continue;
      }
      const index = await readJsonFile(indexFile, NovelIndexSchema);
      const chapter = index.chapters.find((item) => item.title === visual.chapter);
      if (!chapter || !normalizeText(chapter.text).includes(normalizeText(visual.quote))) {
        missing.push({ shotId: shot.id, reason: `无法在 ${visual.sourceId}/${visual.chapter} 中精确匹配原文` });
        continue;
      }
      const output = resolveAssetDestination(root, "assets/quotes", `${shot.id}.json`);
      await writeJsonAtomic(output.absolute, visual, VisualPlanSchema);
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "novel_quote",
        path: output.relative,
        sha256: await sha256File(output.absolute),
        provenance: {
          sourceId: visual.sourceId,
          locator: {
            sourceId: visual.sourceId,
            type: "chapter",
            chapter: visual.chapter,
            quote: visual.quote
          },
          aiGenerated: false
        }
      });
      continue;
    }

    if (visual.type === "diagram") {
      const output = resolveAssetDestination(root, "assets/diagrams", `${shot.id}.json`);
      await writeJsonAtomic(output.absolute, visual, VisualPlanSchema);
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "diagram",
        path: output.relative,
        sha256: await sha256File(output.absolute),
        provenance: { aiGenerated: false }
      });
      continue;
    }

    if (visual.type === "ai_visual") {
      if (!config.aiVisuals.enabled) {
        missing.push({ shotId: shot.id, reason: "配置已禁用 AI 示意画面" });
        continue;
      }
      const candidates = ["png", "jpg", "webp"].map((extension) =>
        resolveAssetDestination(root, "assets/ai", `${shot.id}.${extension}`)
      );
      const existingAi = (await Promise.all(candidates.map(async (candidate) => ({
        candidate,
        exists: await exists(candidate.absolute)
      })))).find((item) => item.exists)?.candidate;
      if (!existingAi) {
        missing.push({
          shotId: shot.id,
          reason: `AI 示意画面未生成: ${candidates[0]!.relative}`
        });
        continue;
      }
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "ai_visual",
        path: existingAi.relative,
        sha256: await sha256File(existingAi.absolute),
        provenance: { aiGenerated: true, attribution: visual.label }
      });
    }
  }

  const manifest = AssetManifestSchema.parse({ version: 1, assets, missing });
  await writeJsonAtomic(existingPath, manifest, AssetManifestSchema);
  return manifest;
}

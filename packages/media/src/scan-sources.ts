import { createHash } from "node:crypto";
import path from "node:path";
import fg from "fast-glob";
import {
  SourceManifestSchema,
  sha256File,
  type SourceKind,
  type SourceManifest
} from "@story-diff/core";

const VIDEO = new Set([".mp4", ".mkv", ".webm", ".mov"]);
const SUBTITLE = new Set([".srt", ".ass", ".vtt"]);
const MANGA = new Set([".pdf", ".cbz", ".jpg", ".jpeg", ".png", ".webp"]);
const NOVEL = new Set([".epub", ".txt"]);
const AUDIO = new Set([".mp3", ".wav", ".flac", ".ogg", ".m4a"]);

export function classifySource(relativePath: string): SourceKind {
  const normalized = relativePath.split(path.sep).join("/").toLowerCase();
  const extension = path.extname(normalized);
  const segments = normalized.split("/");
  const area = segments.includes("anime")
    ? "anime"
    : segments.includes("manga")
      ? "manga"
      : segments.includes("novel")
        ? "novel"
        : segments.includes("audio")
          ? "audio"
          : "other";

  if (area === "anime") {
    if (VIDEO.has(extension)) return "anime_video";
    if (SUBTITLE.has(extension)) return "anime_subtitle";
    return "reference";
  }
  if (area === "manga") return MANGA.has(extension) || extension === ".zip" ? "manga" : "reference";
  if (area === "novel") return NOVEL.has(extension) ? "novel" : "reference";
  if (area === "audio") return AUDIO.has(extension) ? "audio" : "reference";

  if (VIDEO.has(extension)) return "anime_video";
  if (SUBTITLE.has(extension)) return "anime_subtitle";
  if (MANGA.has(extension)) return "manga";
  if (NOVEL.has(extension)) return "novel";
  if (AUDIO.has(extension)) return "audio";
  return "reference";
}

export function sourceIdFor(relativePath: string): string {
  const normalized = relativePath.split(path.sep).join("/");
  const base = path.basename(normalized, path.extname(normalized))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24) || "source";
  const suffix = createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  return `src_${base}_${suffix}`;
}

export async function scanSources(projectDir: string): Promise<SourceManifest> {
  const root = path.resolve(projectDir);
  const files = await fg("sources/**/*", {
    cwd: root,
    onlyFiles: true,
    dot: false,
    ignore: [
      "**/.DS_Store",
      "sources/source-manifest.json",
      "sources/source-manifest.json.last-good"
    ]
  });
  files.sort();

  const sources = [];
  for (const relativePath of files) {
    const absolutePath = path.join(root, relativePath);
    const stat = await import("node:fs/promises").then((fs) => fs.stat(absolutePath));
    sources.push({
      id: sourceIdFor(relativePath),
      kind: classifySource(relativePath),
      relativePath: relativePath.split(path.sep).join("/"),
      sizeBytes: stat.size,
      sha256: await sha256File(absolutePath),
      metadata: {}
    });
  }

  const hasAnime = sources.some((item) => item.kind === "anime_video");
  const hasManga = sources.some((item) => item.kind === "manga");
  const hasNovel = sources.some((item) => item.kind === "novel");
  const hasSubtitle = sources.some((item) => item.kind === "anime_subtitle");
  const activeMediums = [hasAnime, hasManga, hasNovel].filter(Boolean).length;
  const gaps = [];

  if (!hasAnime) {
    gaps.push({
      id: "gap_missing_anime",
      medium: "anime" as const,
      code: "missing_anime",
      description: "未提供动画视频",
      blocking: false
    });
  }
  if (!hasManga) {
    gaps.push({
      id: "gap_missing_manga",
      medium: "manga" as const,
      code: "missing_manga",
      description: "未提供漫画素材",
      blocking: false
    });
  }
  if (!hasNovel) {
    gaps.push({
      id: "gap_missing_novel",
      medium: "novel" as const,
      code: "missing_novel",
      description: "未提供小说素材",
      blocking: false
    });
  }
  if (hasAnime && !hasSubtitle) {
    gaps.push({
      id: "gap_missing_subtitle",
      medium: "anime" as const,
      code: "missing_anime_subtitle",
      description: "未提供动画字幕，需要后续 ASR 或人工时间点",
      blocking: false
    });
  }
  if (activeMediums < 2) {
    gaps.push({
      id: "gap_insufficient_media",
      code: "insufficient_media",
      description: "至少需要动画、漫画、小说中的两个版本才能比较",
      blocking: true
    });
  }

  return SourceManifestSchema.parse({
    version: 1,
    generatedAt: new Date().toISOString(),
    sources,
    gaps
  });
}

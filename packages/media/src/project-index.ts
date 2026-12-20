import path from "node:path";
import {
  MangaIndexSchema,
  NovelIndexSchema,
  SourceManifestSchema,
  readJsonFile,
  writeJsonAtomic,
  type SourceManifest
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";
import { buildTranscriptIndex } from "./subtitles";
import { indexMangaSource } from "./manga";
import { indexNovelSource } from "./novel";

export async function indexProjectMedia(projectDir: string): Promise<SourceManifest> {
  const root = path.resolve(projectDir);
  const manifestPath = path.join(root, "sources/source-manifest.json");
  const manifest = await readJsonFile(manifestPath, SourceManifestSchema);
  const sources = structuredClone(manifest.sources);

  for (const source of sources) {
    const filePath = path.join(root, source.relativePath);
    if (source.kind === "anime_video") {
      source.metadata = await probeMedia(filePath);
    } else if (source.kind === "manga") {
      const index = await indexMangaSource(root, source);
      const output = path.join(root, "analysis/source-index/manga", `${source.id}.json`);
      await writeJsonAtomic(output, index, MangaIndexSchema);
      source.metadata = {
        pageCount: index.pageCount,
        indexFile: path.relative(root, output).split(path.sep).join("/")
      };
    } else if (source.kind === "novel") {
      const index = await indexNovelSource(root, source);
      const output = path.join(root, "analysis/source-index/novel", `${source.id}.json`);
      await writeJsonAtomic(output, index, NovelIndexSchema);
      source.metadata = {
        chapterCount: index.chapters.length,
        indexFile: path.relative(root, output).split(path.sep).join("/")
      };
    }
  }

  const updated = SourceManifestSchema.parse({ ...manifest, sources });
  await buildTranscriptIndex(root, updated);
  for (const source of updated.sources.filter((item) => item.kind === "anime_video")) {
    source.metadata = {
      ...source.metadata,
      transcriptIndex: "analysis/source-index/transcript.json"
    };
  }
  await writeJsonAtomic(manifestPath, updated, SourceManifestSchema);
  return updated;
}

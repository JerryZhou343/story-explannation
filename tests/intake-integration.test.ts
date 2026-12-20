import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  MangaIndexSchema,
  NovelIndexSchema,
  SourceManifestSchema,
  TranscriptIndexSchema,
  writeJsonAtomic
} from "@story-diff/core";
import { initProject } from "../packages/cli/src/project-service";
import { indexProjectMedia } from "../packages/media/src/project-index";
import { scanSources } from "../packages/media/src/scan-sources";

describe("intake integration", () => {
  it("indexes video, subtitle, manga image, and novel text", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-intake-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode", scopeLabel: "第 1 集" });
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    await writeFile(path.join(projectDir, "sources/anime/ep01.srt"), "1\n00:00:00,500 --> 00:00:01,500\n测试台词\n");
    await sharp({ create: { width: 64, height: 96, channels: 3, background: "#ffffff" } })
      .png().toFile(path.join(projectDir, "sources/manga/page1.png"));
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "第一章 开始\n正文。", "utf8");

    const scanned = await scanSources(projectDir);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      scanned,
      SourceManifestSchema
    );

    const manifest = await indexProjectMedia(projectDir);
    const anime = manifest.sources.find((item) => item.kind === "anime_video");
    const manga = manifest.sources.find((item) => item.kind === "manga");
    const novel = manifest.sources.find((item) => item.kind === "novel");

    expect(anime?.metadata.durationSeconds).toBeGreaterThan(1.8);
    expect(anime?.metadata.transcriptIndex).toBe("analysis/source-index/transcript.json");
    expect(manga?.metadata.pageCount).toBe(1);
    expect(novel?.metadata.chapterCount).toBe(1);

    const mangaIndex = MangaIndexSchema.parse(
      JSON.parse(await readFile(
        path.join(projectDir, String(manga?.metadata.indexFile)),
        "utf8"
      ))
    );
    expect(mangaIndex.pageCount).toBe(1);

    const novelIndex = NovelIndexSchema.parse(
      JSON.parse(await readFile(
        path.join(projectDir, String(novel?.metadata.indexFile)),
        "utf8"
      ))
    );
    expect(novelIndex.chapters.map((chapter) => chapter.title)).toEqual(["第一章 开始"]);

    const transcript = TranscriptIndexSchema.parse(
      JSON.parse(await readFile(
        path.join(projectDir, "analysis/source-index/transcript.json"),
        "utf8"
      ))
    );
    expect(transcript.segments).toHaveLength(1);
    expect(transcript.segments[0]?.text).toBe("测试台词");

    const persisted = SourceManifestSchema.parse(
      JSON.parse(await readFile(path.join(projectDir, "sources/source-manifest.json"), "utf8"))
    );
    expect(persisted).toEqual(manifest);
  });
});

import { access, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SourceManifestSchema, writeJsonAtomic } from "@story-diff/core";
import { classifySource, scanSources } from "../packages/media/src/scan-sources";

describe("source scanner", () => {
  it("classifies files by folder hint and extension", () => {
    expect(classifySource("sources/anime/ep01.mp4")).toBe("anime_video");
    expect(classifySource("sources/anime/ep01.srt")).toBe("anime_subtitle");
    expect(classifySource("sources/manga/vol01.cbz")).toBe("manga");
    expect(classifySource("sources/novel/book.epub")).toBe("novel");
    expect(classifySource("misc/notes.md")).toBe("reference");
  });

  it("creates deterministic ids, hashes, and gaps", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-scan-"));
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await writeFile(path.join(projectDir, "sources/anime/ep01.mp4"), "video");
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "小说正文");

    const manifest = await scanSources(projectDir);
    expect(manifest.sources.map((item) => item.kind).sort()).toEqual(["anime_video", "novel"]);
    expect(manifest.sources[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.gaps.map((gap) => gap.code)).toContain("missing_manga");
    expect(manifest.gaps.map((gap) => gap.code)).toContain("missing_anime_subtitle");
    expect(manifest.gaps.map((gap) => gap.code)).not.toContain("insufficient_media");
  });

  it("excludes its generated manifest on repeated scans", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-scan-"));
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await writeFile(path.join(projectDir, "sources/anime/ep01.mp4"), "video");
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "小说正文");

    const first = await scanSources(projectDir);
    const manifestPath = path.join(projectDir, "sources/source-manifest.json");
    await writeJsonAtomic(manifestPath, first, SourceManifestSchema);
    await access(`${manifestPath}.last-good`);
    const second = await scanSources(projectDir);

    expect(second.sources.some((item) => item.relativePath === "sources/source-manifest.json")).toBe(false);
    expect(second.sources.some((item) => item.relativePath === "sources/source-manifest.json.last-good")).toBe(false);
    expect(second.sources.map((item) => ({
      id: item.id,
      relativePath: item.relativePath,
      sha256: item.sha256
    }))).toEqual(first.sources.map((item) => ({
      id: item.id,
      relativePath: item.relativePath,
      sha256: item.sha256
    })));
  });

  it("does not block when anime is missing but manga and novel are available", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-scan-"));
    await mkdir(path.join(projectDir, "sources/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await writeFile(path.join(projectDir, "sources/manga/vol01.cbz"), "manga");
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "小说正文");

    const manifest = await scanSources(projectDir);
    const gapCodes = manifest.gaps.map((gap) => gap.code);
    const missingAnime = manifest.gaps.find((gap) => gap.code === "missing_anime");

    expect(manifest.sources.map((item) => item.kind).sort()).toEqual(["manga", "novel"]);
    expect(missingAnime?.blocking).toBe(false);
    expect(gapCodes).not.toContain("insufficient_media");
    expect(gapCodes).not.toContain("missing_anime_subtitle");
  });
});

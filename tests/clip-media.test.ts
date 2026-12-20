import { mkdir, mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  SourceManifestSchema,
  TranscriptIndexSchema,
  writeJsonAtomic
} from "@story-diff/core";
import { initProject } from "../packages/cli/src/project-service";
import { probeMedia } from "../packages/media/src/ffprobe";
import {
  buildClipCandidates,
  cutClip,
  detectSceneBoundaries
} from "../packages/media/src/clips";

async function createSceneVideo(
  outputPath: string,
  firstColor: string,
  secondColor: string
): Promise<void> {
  await execa("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", `color=c=${firstColor}:s=320x180:d=3:r=30`,
    "-f", "lavfi", "-i", `color=c=${secondColor}:s=320x180:d=3:r=30`,
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]",
    "-map", "[v]",
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    outputPath
  ]);
}

describe("clip cutting", () => {
  it("cuts a two second clip with accurate duration", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-cut-"));
    const source = path.join(dir, "source.mp4");
    const output = path.join(dir, "clip.mp4");
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source
    ]);
    await cutClip({ inputPath: source, startSeconds: 1, endSeconds: 3, outputPath: output });
    const metadata = await probeMedia(output);
    expect(metadata.durationSeconds).toBeGreaterThan(1.8);
    expect(metadata.durationSeconds).toBeLessThan(2.2);
  });

  it("rejects non-finite and reversed clip bounds before invoking ffmpeg", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-cut-"));
    const output = path.join(dir, "clip.mp4");
    await expect(cutClip({
      inputPath: path.join(dir, "missing.mp4"),
      startSeconds: Number.NaN,
      endSeconds: 3,
      outputPath: output
    })).rejects.toThrow(/finite/i);
    await expect(cutClip({
      inputPath: path.join(dir, "missing.mp4"),
      startSeconds: 3,
      endSeconds: 2,
      outputPath: output
    })).rejects.toThrow(/exceed/i);
  });

  it("keeps cut-clip outputs inside the project directory", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-clip-cli-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode" });
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      {
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: [{
          id: "src_anime",
          kind: "anime_video",
          relativePath: "sources/anime/ep01.mp4",
          sizeBytes: 1,
          sha256: "a".repeat(64),
          metadata: {}
        }],
        gaps: []
      },
      SourceManifestSchema
    );

    const result = await execa("npm", [
      "run", "story-diff", "--", "cut-clip", projectDir,
      "--source", "src_anime", "--start", "0", "--end", "3",
      "--output", "../escape.mp4"
    ], { cwd: process.cwd(), reject: false });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("inside project");
  });

  it("rejects a non-positive find-clips limit", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-clip-cli-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode" });
    const result = await execa("npm", [
      "run", "story-diff", "--", "find-clips", projectDir,
      "--query", "测试", "--limit", "0"
    ], { cwd: process.cwd(), reject: false });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("positive integer");
  });

  it("restricts cut-clip outputs to assets and rejects blank numeric options", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-clip-assets-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode" });

    const outsideAssets = await execa("npm", [
      "run", "story-diff", "--", "cut-clip", projectDir,
      "--source", "src_anime", "--start", "0", "--end", "3",
      "--output", "render/escape.mp4"
    ], { cwd: process.cwd(), reject: false });
    expect(outsideAssets.exitCode).not.toBe(0);
    expect(outsideAssets.stderr).toContain("assets");

    const blankStart = await execa("npm", [
      "run", "story-diff", "--", "cut-clip", projectDir,
      "--source", "src_anime", "--start", "", "--end", "3",
      "--output", "assets/clip.mp4"
    ], { cwd: process.cwd(), reject: false });
    expect(blankStart.exitCode).not.toBe(0);
    expect(blankStart.stderr).toContain("finite non-negative");
  });

  it("accepts dot-prefixed output names inside assets", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-clip-dotfile-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode" });
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      {
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: [{
          id: "src_anime",
          kind: "anime_video",
          relativePath: "sources/anime/ep01.mp4",
          sizeBytes: 1,
          sha256: "a".repeat(64),
          metadata: {}
        }],
        gaps: []
      },
      SourceManifestSchema
    );

    const result = await execa("npm", [
      "run", "story-diff", "--", "cut-clip", projectDir,
      "--source", "src_anime", "--start", "0", "--end", "3",
      "--output", "assets/..notes.mp4"
    ], { cwd: process.cwd(), reject: false });

    expect(result.exitCode).toBe(0);
    expect((await stat(path.join(projectDir, "assets/..notes.mp4"))).size).toBeGreaterThan(0);
  }, 20_000);

  it("runs find-clips through the CLI with source manifest and enriched candidates", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-find-clips-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode" });
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await createSceneVideo(
      path.join(projectDir, "sources/anime/ep01.mp4"),
      "red",
      "blue"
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
          sizeBytes: 1,
          sha256: "a".repeat(64),
          metadata: {}
        }],
        gaps: []
      },
      SourceManifestSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "analysis/source-index/transcript.json"),
      {
        version: 1,
        segments: [{
          id: "seg1",
          sourceId: "src_anime",
          startSeconds: 0,
          endSeconds: 3,
          text: "主角戴上草帽"
        }]
      },
      TranscriptIndexSchema
    );

    const result = await execa("npm", [
      "run", "story-diff", "--", "find-clips", projectDir,
      "--query", "主角 草帽", "--limit", "3", "--source", "src_anime"
    ], { cwd: process.cwd(), reject: false });

    expect(result.exitCode).toBe(0);
    const jsonStart = result.stdout.indexOf("[");
    expect(jsonStart).toBeGreaterThanOrEqual(0);
    const candidates = JSON.parse(result.stdout.slice(jsonStart)) as Array<Record<string, unknown>>;
    expect(candidates[0]).toMatchObject({
      sourceId: "src_anime",
      explanationPoint: "主角 草帽",
      reason: "关键词匹配: 主角、草帽"
    });
    expect(candidates[0]?.thumbnailPath).toMatch(
      /^analysis\/clip-candidates\/src_anime\/.+\.jpg$/
    );
    expect(Array.isArray(candidates[0]?.sceneBoundaries)).toBe(true);
  }, 20_000);

  it("detects scene changes and builds enriched multi-source candidates with thumbnails", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-scenes-"));
    const sourceA = path.join(projectDir, "source-a.mp4");
    const sourceB = path.join(projectDir, "source-b.mp4");
    await createSceneVideo(sourceA, "red", "blue");
    await createSceneVideo(sourceB, "green", "yellow");
    const boundaries = await detectSceneBoundaries(sourceA, 0.2);
    expect(boundaries.some((time) => Math.abs(time - 3) < 0.2)).toBe(true);

    const metadataA = await probeMedia(sourceA);
    const metadataB = await probeMedia(sourceB);
    const candidates = await buildClipCandidates({
      sources: [
        { id: "src_a", inputPath: sourceA, durationSeconds: metadataA.durationSeconds },
        { id: "src_b", inputPath: sourceB, durationSeconds: metadataB.durationSeconds }
      ],
      segments: [
        { sourceId: "src_a", startSeconds: 0, endSeconds: 3, text: "主角戴上草帽" },
        { sourceId: "src_b", startSeconds: 0, endSeconds: 3, text: "伙伴讨论航向" }
      ],
      query: "主角 草帽",
      minSeconds: 2,
      maxSeconds: 4,
      limit: 5,
      projectDir,
      sceneThreshold: 0.2
    });

    const textCandidate = candidates.find(
      (candidate) => candidate.sourceId === "src_a" && candidate.score > 0
    );
    expect(textCandidate).toMatchObject({
      sourceId: "src_a",
      explanationPoint: "主角 草帽",
      reason: "关键词匹配: 主角、草帽"
    });
    expect(
      textCandidate?.sceneBoundaries.some((time) => Math.abs(time - 3) < 0.2)
    ).toBe(true);
    expect(textCandidate?.thumbnailPath).toMatch(/^analysis\/clip-candidates\/src_a\/.+\.jpg$/);
    expect((await readFile(path.join(projectDir, textCandidate!.thumbnailPath))).length).toBeGreaterThan(0);
    expect(
      candidates.some(
        (candidate) => candidate.sourceId === "src_b" && candidate.reason.includes("场景切换")
      )
    ).toBe(true);
    expect(
      candidates.some((candidate) => candidate.sourceId === "src_a" && candidate.sceneBoundaries.length > 0)
    ).toBe(true);
  });
});

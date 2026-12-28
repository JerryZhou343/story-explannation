import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import {
  sha256File,
  writeJsonAtomic,
  EffectiveConfigSchema,
  SourceManifestSchema
} from "@story-diff/core";
import {
  prepareRenderProps,
  renderCover,
  renderVideo
} from "../packages/media/src/remotion";
import { initProject } from "../packages/cli/src/project-service";
import { selectCoverBackground } from "../templates/remotion/src/Cover";
import {
  getAudioTrackVolume,
  getSequenceFrameBounds,
  type RenderProps
} from "../templates/remotion/src/StoryDiffVideo";

async function writeProjectConfig(projectDir: string): Promise<void> {
  await writeFile(
    path.join(projectDir, "config.effective.json"),
    JSON.stringify(DEFAULT_CONFIG),
    "utf8"
  );
}

describe("Remotion wrapper", () => {
  it("keeps consecutive shot and audio frame boundaries contiguous", () => {
    const first = getSequenceFrameBounds(0, 2.345, 30);
    const second = getSequenceFrameBounds(2.345, 4, 30);

    expect(first).toEqual({ from: 0, durationInFrames: 70 });
    expect(second).toEqual({ from: 70, durationInFrames: 50 });
    expect(first.from + first.durationInFrames).toBe(second.from);
  });

  it("extends the last shot to the composition ceiling frame boundary", () => {
    const fps = 30;
    const durationSeconds = 2.01;
    const compositionEndFrame = Math.ceil(durationSeconds * fps);
    const first = getSequenceFrameBounds(0, 2, fps);
    const last = getSequenceFrameBounds(2, durationSeconds, fps, compositionEndFrame);

    expect(compositionEndFrame).toBe(61);
    expect(first).toEqual({ from: 0, durationInFrames: 60 });
    expect(last).toEqual({ from: 60, durationInFrames: 1 });
    expect(last.from + last.durationInFrames).toBe(compositionEndFrame);
    expect(
      getSequenceFrameBounds(0, durationSeconds, fps, compositionEndFrame)
    ).toEqual({ from: 0, durationInFrames: 61 });
  });

  it("applies background music volume with frame-based fades", () => {
    const base = {
      durationInFrames: 180,
      fps: 30,
      volume: 0.14,
      fadeInSeconds: 2,
      fadeOutSeconds: 1
    };

    expect(getAudioTrackVolume({ ...base, frame: 0 })).toBe(0);
    expect(getAudioTrackVolume({ ...base, frame: 30 })).toBeCloseTo(0.07);
    expect(getAudioTrackVolume({ ...base, frame: 90 })).toBeCloseTo(0.14);
    expect(getAudioTrackVolume({ ...base, frame: 179 })).toBe(0);
  });

  it("ducks background music under narration using the configured attack and release", () => {
    const base = {
      durationInFrames: 300,
      fps: 30,
      volume: 0.2,
      duckUnderVoice: true,
      duckDepthDb: DEFAULT_CONFIG.audio.duckUnderVoiceDb,
      duckAttackSeconds: 0.5,
      duckReleaseSeconds: 0.5,
      voiceIntervals: [{ startSeconds: 3, endSeconds: 6 }]
    };
    const fullyDucked = 0.2 * 10 ** (-DEFAULT_CONFIG.audio.duckUnderVoiceDb / 20);

    expect(getAudioTrackVolume({ ...base, frame: 0 })).toBeCloseTo(0.2);
    expect(getAudioTrackVolume({ ...base, frame: 90 })).toBeCloseTo(fullyDucked);
    expect(getAudioTrackVolume({ ...base, frame: 180 })).toBeCloseTo(fullyDucked);
    const releasing = getAudioTrackVolume({ ...base, frame: 187 });
    expect(releasing).toBeGreaterThan(fullyDucked);
    expect(releasing).toBeLessThan(0.2);
    expect(getAudioTrackVolume({ ...base, frame: 195 })).toBeCloseTo(0.2);
    expect(getAudioTrackVolume({
      ...base,
      duckUnderVoice: false,
      frame: 90
    })).toBeCloseTo(0.2);
  });

  it("selects only image cover backgrounds and carries their provenance label", () => {
    const props = {
      timeline: {
        shots: [
          { assetIds: ["asset_clip"] },
          { assetIds: ["asset_manga"] },
          { assetIds: ["asset_ai"] }
        ]
      },
      assetPublicPaths: {
        asset_clip: "asset_clip.mp4",
        asset_manga: "asset_manga.png",
        asset_ai: "asset_ai.webp"
      },
      assetSourceLabels: {
        asset_clip: "anime 0–3s",
        asset_manga: "manga p.7",
        asset_ai: "AI 示意"
      },
      audioPublicPaths: {},
      coverTitle: "封面"
    } as unknown as RenderProps;

    expect(selectCoverBackground(props)).toEqual({
      assetId: "asset_manga",
      publicPath: "asset_manga.png",
      label: "manga p.7"
    });
    expect(selectCoverBackground({
      ...props,
      timeline: { shots: [{ assetIds: ["asset_ai"] }] },
      assetPublicPaths: { asset_ai: "asset_ai.webp" }
    } as unknown as RenderProps)).toEqual({
      assetId: "asset_ai",
      publicPath: "asset_ai.webp",
      label: "AI 示意"
    });
    expect(selectCoverBackground({
      ...props,
      assetPublicPaths: { asset_clip: "asset_clip.mp4" }
    })).toBeNull();
  });

  it("copies visual assets into public and writes props", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "assets/clips"), { recursive: true });
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    const clipPath = path.join(projectDir, "assets/clips/s1.mp4");
    await writeFile(clipPath, "fake");
    await writeFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      JSON.stringify({
        version: 1,
        missing: [],
        assets: [{
          id: "asset_s1",
          shotId: "s1",
          kind: "original_clip",
          path: "assets/clips/s1.mp4",
          sha256: await sha256File(clipPath),
          provenance: { sourceId: "src", aiGenerated: false }
        }]
      })
    );
    await writeFile(
      path.join(projectDir, "render/timeline.json"),
      JSON.stringify({
        version: 1,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSeconds: 2,
        shots: [],
        audio: [],
        subtitles: [],
        clipStats: {
          originalClipSeconds: 0,
          totalDurationSeconds: 2,
          totalRatio: 0,
          violations: []
        }
      })
    );

    const props = await prepareRenderProps(projectDir);

    expect(props.assetPublicPaths.asset_s1).toBe("asset_s1.mp4");
    expect(props.assetSourceLabels.asset_s1).toBe("src");
    expect(await readFile(path.join(projectDir, "render/public/asset_s1.mp4"), "utf8"))
      .toBe("fake");
    const writtenProps = JSON.parse(
      await readFile(path.join(projectDir, "render/props.json"), "utf8")
    ) as { assetPublicPaths: Record<string, string>; audioPublicPaths: Record<string, string> };
    expect(writtenProps.assetPublicPaths.asset_s1).toBe("asset_s1.mp4");
    expect(writtenProps.audioPublicPaths).toEqual({});
  });

  it("applies friendly, debug, and off source badge modes", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    for (const directory of ["assets/clips", "assets/images", "render"]) {
      await mkdir(path.join(projectDir, directory), { recursive: true });
    }
    const clipPath = path.join(projectDir, "assets/clips/s1.mp4");
    const mangaPath = path.join(projectDir, "assets/images/s2.png");
    await writeFile(clipPath, "clip");
    await writeFile(mangaPath, "manga");
    const [clipHash, mangaHash] = await Promise.all([
      sha256File(clipPath),
      sha256File(mangaPath)
    ]);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      {
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: [
          {
            id: "src_anime",
            kind: "anime_video",
            relativePath: "sources/anime/ep01.mp4",
            sizeBytes: 12,
            sha256: "a".repeat(64),
            metadata: { workTitle: "原作动画" }
          },
          {
            id: "src_manga",
            kind: "manga",
            relativePath: "sources/manga/page1.png",
            sizeBytes: 12,
            sha256: "b".repeat(64),
            metadata: { workTitle: "原作漫画" }
          }
        ],
        gaps: []
      },
      SourceManifestSchema
    );
    await writeFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      JSON.stringify({
        version: 1,
        missing: [],
        assets: [
          {
            id: "asset_s1",
            shotId: "s1",
            kind: "original_clip",
            path: "assets/clips/s1.mp4",
            sha256: clipHash,
            provenance: {
              sourceId: "src_anime",
              locator: {
                sourceId: "src_anime",
                type: "time",
                startSeconds: 5,
                endSeconds: 8
              },
              aiGenerated: false
            }
          },
          {
            id: "asset_s2",
            shotId: "s2",
            kind: "manga_panel",
            path: "assets/images/s2.png",
            sha256: mangaHash,
            provenance: {
              sourceId: "src_manga",
              locator: {
                sourceId: "src_manga",
                type: "page",
                page: 7
              },
              aiGenerated: false
            }
          }
        ]
      })
    );
    await writeFile(
      path.join(projectDir, "render/timeline.json"),
      JSON.stringify({
        version: 1,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSeconds: 2,
        shots: [],
        audio: [],
        subtitles: [],
        clipStats: {
          originalClipSeconds: 0,
          totalDurationSeconds: 2,
          totalRatio: 0,
          violations: []
        }
      })
    );
    const writeMode = async (sourceBadgeMode: "friendly" | "debug" | "off") => {
      const config = structuredClone(DEFAULT_CONFIG);
      config.render.sourceBadgeMode = sourceBadgeMode;
      await writeJsonAtomic(
        path.join(projectDir, "config.effective.json"),
        config,
        EffectiveConfigSchema
      );
    };

    await writeMode("friendly");
    const friendly = await prepareRenderProps(projectDir);
    expect(friendly.assetSourceLabels).toEqual({
      asset_s1: "原作动画 00:05",
      asset_s2: "原作漫画 p.7"
    });

    await writeMode("debug");
    const debug = await prepareRenderProps(projectDir);
    expect(debug.assetSourceLabels).toEqual({
      asset_s1: "src_anime 5–8s",
      asset_s2: "src_manga p.7"
    });

    await writeMode("off");
    const off = await prepareRenderProps(projectDir);
    expect(off.assetSourceLabels).toEqual({});
  });

  it("copies timeline audio tracks and derives labels plus cover title", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    for (const dir of ["assets/voice", "assets/audio", "assets/images", "assets/ai", "creative", "render"]) {
      await mkdir(path.join(projectDir, dir), { recursive: true });
    }
    const voicePath = path.join(projectDir, "assets/voice/b1.wav");
    const audioPath = path.join(projectDir, "assets/audio/s1.mp3");
    const mangaPath = path.join(projectDir, "assets/images/s2.png");
    const aiPath = path.join(projectDir, "assets/ai/s3.png");
    await writeFile(voicePath, "voice-audio");
    await writeFile(audioPath, "bgm-audio");
    await writeFile(mangaPath, "manga-image");
    await writeFile(aiPath, "ai-image");
    const [voiceHash, audioHash, mangaHash, aiHash] = await Promise.all([
      sha256File(voicePath),
      sha256File(audioPath),
      sha256File(mangaPath),
      sha256File(aiPath)
    ]);
    await writeFile(
      path.join(projectDir, "assets/voice-timing.json"),
      JSON.stringify({
        version: 1,
        provider: "indextts",
        totalDurationSeconds: 2,
        segments: [{
          id: "voice_b1",
          beatId: "b1",
          text: "开场",
          path: "assets/voice/b1.wav",
          sha256: voiceHash,
          startSeconds: 0,
          endSeconds: 2,
          durationSeconds: 2,
          status: "ok"
        }]
      })
    );
    await writeFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      JSON.stringify({
        version: 1,
        missing: [],
        assets: [
          {
            id: "asset_s2",
            shotId: "s2",
            kind: "manga_panel",
            path: "assets/images/s2.png",
            sha256: mangaHash,
            provenance: {
              sourceId: "manga1",
              locator: { sourceId: "manga1", type: "page", page: 7 },
              aiGenerated: false
            }
          },
          {
            id: "asset_s3",
            shotId: "s3",
            kind: "ai_visual",
            path: "assets/ai/s3.png",
            sha256: aiHash,
            provenance: { aiGenerated: true, attribution: "AI 示意" }
          },
          {
            id: "asset_audio_s1",
            shotId: "s1",
            kind: "audio",
            path: "assets/audio/s1.mp3",
            sha256: audioHash,
            provenance: { aiGenerated: false }
          }
        ]
      })
    );
    await writeFile(
      path.join(projectDir, "render/timeline.json"),
      JSON.stringify({
        version: 1,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSeconds: 4,
        shots: [],
        audio: [
          {
            id: "audio_voice_b1",
            beatId: "b1",
            assetId: null,
            path: "assets/voice/b1.wav",
            startSeconds: 0,
            endSeconds: 2,
            volume: 1
          },
          {
            id: "audio_asset_audio_s1",
            beatId: "b1",
            assetId: "asset_audio_s1",
            path: "assets/audio/s1.mp3",
            startSeconds: 2,
            endSeconds: 4,
            volume: 0.2
          }
        ],
        subtitles: [],
        clipStats: {
          originalClipSeconds: 0,
          totalDurationSeconds: 4,
          totalRatio: 0,
          violations: []
        }
      })
    );
    await writeFile(
      path.join(projectDir, "creative/release.json"),
      JSON.stringify({
        version: 1,
        titles: ["三版结局差异"],
        description: "desc",
        tags: ["动画"]
      })
    );

    const props = await prepareRenderProps(projectDir);

    expect(props.coverTitle).toBe("三版结局差异");
    expect(props.assetSourceLabels.asset_s2).toBe("manga1 p.7");
    expect(props.assetSourceLabels.asset_s3).toBe("AI 示意");
    expect(Object.keys(props.audioPublicPaths).sort()).toEqual([
      "audio_asset_audio_s1",
      "audio_voice_b1"
    ]);
    for (const publicName of Object.values(props.audioPublicPaths)) {
      await expect(readFile(path.join(projectDir, "render/public", publicName))).resolves.toBeDefined();
    }
  });

  it("rejects visual source paths outside the project", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "assets"), { recursive: true });
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    await writeFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      JSON.stringify({
        version: 1,
        missing: [],
        assets: [{
          id: "asset_s1",
          shotId: "s1",
          kind: "original_clip",
          path: "../outside.mp4",
          sha256: "a".repeat(64),
          provenance: { sourceId: "src", aiGenerated: false }
        }]
      })
    );
    await writeFile(
      path.join(projectDir, "render/timeline.json"),
      JSON.stringify({
        version: 1,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSeconds: 2,
        shots: [],
        audio: [],
        subtitles: [],
        clipStats: {
          originalClipSeconds: 0,
          totalDurationSeconds: 2,
          totalRatio: 0,
          violations: []
        }
      })
    );

    await expect(prepareRenderProps(projectDir)).rejects.toThrow(/inside project/i);
  });

  it("fails integrity checks before copying when visual or voice files are tampered", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    for (const dir of ["assets/clips", "assets/voice", "render"]) {
      await mkdir(path.join(projectDir, dir), { recursive: true });
    }
    const clipPath = path.join(projectDir, "assets/clips/s1.mp4");
    const voicePath = path.join(projectDir, "assets/voice/b1.wav");
    await writeFile(clipPath, "clip-bytes", "utf8");
    await writeFile(voicePath, "voice-bytes", "utf8");
    await writeFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      JSON.stringify({
        version: 1,
        missing: [],
        assets: [{
          id: "asset_s1",
          shotId: "s1",
          kind: "original_clip",
          path: "assets/clips/s1.mp4",
          sha256: await sha256File(clipPath),
          provenance: { sourceId: "src", aiGenerated: false }
        }]
      })
    );
    await writeFile(
      path.join(projectDir, "assets/voice-timing.json"),
      JSON.stringify({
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
      })
    );
    await writeFile(
      path.join(projectDir, "render/timeline.json"),
      JSON.stringify({
        version: 1,
        width: 1920,
        height: 1080,
        fps: 30,
        durationSeconds: 2,
        shots: [{
          id: "s1",
          beatId: "b1",
          order: 0,
          startSeconds: 0,
          endSeconds: 2,
          visual: {
            type: "original_clip",
            sourceId: "src",
            startSeconds: 0,
            endSeconds: 2,
            evidenceIds: []
          },
          assetIds: ["asset_s1"],
          subtitleCueIds: [],
          aiLabel: null
        }],
        audio: [{
          id: "audio_voice_b1",
          beatId: "b1",
          assetId: null,
          path: "assets/voice/b1.wav",
          startSeconds: 0,
          endSeconds: 2,
          volume: 1
        }],
        subtitles: [],
        clipStats: {
          originalClipSeconds: 2,
          totalDurationSeconds: 2,
          totalRatio: 1,
          violations: []
        }
      })
    );

    await writeFile(voicePath, "tampered-voice", "utf8");
    await expect(prepareRenderProps(projectDir)).rejects.toThrow(/voice_hash_mismatch/);
    await expect(access(path.join(projectDir, "render/public"))).rejects.toThrow();

    await writeFile(voicePath, "voice-bytes", "utf8");
    await writeFile(clipPath, "tampered-clip", "utf8");
    await expect(prepareRenderProps(projectDir)).rejects.toThrow(/asset_hash_mismatch/);
    await expect(access(path.join(projectDir, "render/public"))).rejects.toThrow();
  });

  it("builds the Remotion command without launching a browser when a runner is injected", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    await writeProjectConfig(projectDir);
    await writeFile(path.join(projectDir, "render/props.json"), "{}");
    const calls: Array<[string, string[]]> = [];

    await renderVideo({
      projectDir,
      runner: async (command, args) => {
        calls.push([command, args]);
        await writeFile(path.join(projectDir, "render/final.mp4"), "fake-video");
        return { stdout: "rendered", stderr: "" };
      }
    });

    expect(calls[0]?.[1]).toEqual(expect.arrayContaining([
      "remotion",
      "render",
      "StoryDiffVideo",
      path.join(projectDir, "render/final.mp4"),
      `--props=${path.join(projectDir, "render/props.json")}`,
      `--public-dir=${path.join(projectDir, "render/public")}`,
      "--codec=h264",
      "--audio-codec=aac",
      "--crf=18"
    ]));
    expect(await readFile(path.join(projectDir, "render/render.log"), "utf8"))
      .toContain("rendered");
  });

  it("renders a scaled preview without using the final output path", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    await writeProjectConfig(projectDir);
    await writeFile(path.join(projectDir, "render/props.json"), "{}");
    const calls: Array<[string, string[]]> = [];

    await renderVideo({
      projectDir,
      preview: true,
      runner: async (command, args) => {
        calls.push([command, args]);
        await writeFile(path.join(projectDir, "render/preview.mp4"), "preview");
        return { stdout: "preview rendered", stderr: "" };
      }
    });

    expect(calls[0]?.[1]).toEqual(expect.arrayContaining([
      path.join(projectDir, "render/preview.mp4"),
      "--scale=0.5",
      "--crf=28"
    ]));
    expect(calls[0]?.[1]).not.toContain(path.join(projectDir, "render/final.mp4"));
    expect(await readFile(path.join(projectDir, "render/preview.log"), "utf8"))
      .toContain("preview rendered");
  });

  it("renders the cover still using the shared props file", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    await writeFile(path.join(projectDir, "render/props.json"), "{}");
    const calls: Array<[string, string[]]> = [];

    await renderCover({
      projectDir,
      runner: async (command, args) => {
        calls.push([command, args]);
        await writeFile(path.join(projectDir, "render/cover.png"), "fake-cover");
        return { stdout: "", stderr: "" };
      }
    });

    expect(calls[0]?.[1]).toEqual(expect.arrayContaining([
      "remotion",
      "still",
      "StoryDiffCover",
      path.join(projectDir, "render/cover.png"),
      `--props=${path.join(projectDir, "render/props.json")}`,
      `--public-dir=${path.join(projectDir, "render/public")}`
    ]));
  });

  it("blocks the render CLI before preparing props when the render gate is not approved", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集"
    });

    const result = await execa(
      "npm",
      ["run", "story-diff", "--", "render", projectDir],
      { cwd: process.cwd(), reject: false }
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Render stage is blocked");
  }, 30_000);
});

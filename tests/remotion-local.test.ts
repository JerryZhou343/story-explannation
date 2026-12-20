import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { prepareRenderProps, renderVideo } from "../packages/media/src/remotion";

const runIntegration = process.env.RUN_REMOTION_INTEGRATION === "1";

describe.skipIf(!runIntegration)("Remotion local integration", () => {
  it("renders a one-shot sample with image and audio", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-local-"));
    for (const dir of ["assets/images", "assets/voice", "render"]) {
      await mkdir(path.join(projectDir, dir), { recursive: true });
    }

    await sharp({
      create: {
        width: 640,
        height: 360,
        channels: 3,
        background: "#1e3a8a"
      }
    }).png().toFile(path.join(projectDir, "assets/images/s1.png"));
    await execa("ffmpeg", [
      "-y",
      "-f", "lavfi",
      "-i", "sine=frequency=440:duration=1",
      "-ar", "16000",
      "-ac", "1",
      path.join(projectDir, "assets/voice/b1.wav")
    ]);

    const config = {
      ...DEFAULT_CONFIG,
      video: {
        ...DEFAULT_CONFIG.video,
        width: 640,
        height: 360,
        fps: 24,
        targetMinSeconds: 1,
        targetMaxSeconds: 2
      },
      render: { ...DEFAULT_CONFIG.render, crf: 28 }
    };
    await writeFile(
      path.join(projectDir, "config.effective.json"),
      JSON.stringify(config),
      "utf8"
    );
    await writeFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      JSON.stringify({
        version: 1,
        missing: [],
        assets: [{
          id: "asset_s1",
          shotId: "s1",
          kind: "manga_panel",
          path: "assets/images/s1.png",
          sha256: "a".repeat(64),
          provenance: {
            sourceId: "manga",
            locator: { sourceId: "manga", type: "page", page: 1 },
            aiGenerated: false
          }
        }]
      }),
      "utf8"
    );
    await writeFile(
      path.join(projectDir, "render/timeline.json"),
      JSON.stringify({
        version: 1,
        width: 640,
        height: 360,
        fps: 24,
        durationSeconds: 1,
        shots: [{
          id: "s1",
          beatId: "b1",
          order: 0,
          startSeconds: 0,
          endSeconds: 1,
          visual: {
            type: "manga_panel",
            sourceId: "manga",
            page: 1,
            evidenceIds: []
          },
          assetIds: ["asset_s1"],
          subtitleCueIds: ["cue_1"],
          aiLabel: null
        }],
        audio: [{
          id: "audio_voice_b1",
          beatId: "b1",
          assetId: null,
          path: "assets/voice/b1.wav",
          startSeconds: 0,
          endSeconds: 1,
          volume: 1
        }],
        subtitles: [{
          id: "cue_1",
          startSeconds: 0,
          endSeconds: 1,
          text: "本地渲染测试"
        }],
        clipStats: {
          originalClipSeconds: 0,
          totalDurationSeconds: 1,
          totalRatio: 0,
          violations: []
        }
      }),
      "utf8"
    );

    await prepareRenderProps(projectDir);
    await renderVideo({ projectDir });

    const output = await stat(path.join(projectDir, "render/final.mp4"));
    expect(output.isFile()).toBe(true);
    expect(output.size).toBeGreaterThan(1000);
  }, 120_000);
});

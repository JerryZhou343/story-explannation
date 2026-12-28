import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, mergeConfig } from "../packages/core/src/config";

describe("configuration", () => {
  it("uses the approved defaults", () => {
    expect(DEFAULT_CONFIG.video).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 30,
      targetMinSeconds: null,
      targetMaxSeconds: null,
      durationPolicy: {
        mode: "story-driven",
        baseSeconds: 60,
        secondsPerEpisode: 70,
        minimumSeconds: 180,
        maximumSeconds: null
      }
    });
    expect(DEFAULT_CONFIG.clips).toMatchObject({
      minSeconds: 3,
      maxSeconds: 10,
      maxTotalRatio: 0.75,
      allowAdjacentOriginalClips: true
    });
    expect(DEFAULT_CONFIG.pacing).toMatchObject({
      minOriginalRatioWhenAnimeAvailable: 0.4,
      maxNonOriginalRatio: 0.5,
      maxConsecutiveNonOriginalShots: 3,
      maxNonOriginalShotSeconds: 20
    });
    expect(DEFAULT_CONFIG.cover).toMatchObject({
      provider: "comfyui",
      width: 1920,
      height: 1080,
      workflow: "text2image"
    });
    expect(DEFAULT_CONFIG.models.vision).toBe("qwen4:35-a3b");
    expect(DEFAULT_CONFIG.models.visionContextWindow).toBe(1_000_000);
    expect(DEFAULT_CONFIG.audio).toMatchObject({
      backgroundMusicVolume: 0.32,
      backgroundMusicDuckedVolume: 0.52,
      duckUnderVoiceDb: 8,
      targetLufs: -16
    });
    expect(DEFAULT_CONFIG.research.allowedAudioLicenses).toContain("CC-BY-4.0");
  });

  it("merges nested patches and replaces arrays", () => {
    const config = mergeConfig(
      { video: { fps: 25 }, research: { allowedAudioLicenses: ["CC0-1.0"] } },
      { video: { width: 1280 } },
      { video: { fps: 60 } }
    );

    expect(config.video).toMatchObject({ width: 1280, height: 1080, fps: 60 });
    expect(config.research.allowedAudioLicenses).toEqual(["CC0-1.0"]);
  });

  it("rejects a duration maximum below its minimum", () => {
    expect(() => mergeConfig({
      video: {
        durationPolicy: {
          minimumSeconds: 600,
          maximumSeconds: 300
        }
      }
    })).toThrow(/maximumSeconds/);
  });
});

import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, mergeConfig } from "../packages/core/src/config";

describe("configuration", () => {
  it("uses the approved defaults", () => {
    expect(DEFAULT_CONFIG.video).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 30,
      targetMinSeconds: 300,
      targetMaxSeconds: 900
    });
    expect(DEFAULT_CONFIG.clips).toMatchObject({
      minSeconds: 3,
      maxSeconds: 8,
      maxTotalRatio: 0.2,
      allowAdjacentOriginalClips: false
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
});

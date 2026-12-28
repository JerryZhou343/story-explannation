import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import {
  estimateStoryDuration,
  optionDurationRange,
  resolveDurationWindow
} from "../packages/core/src/duration";
import {
  SourceManifestSchema,
  type SourceManifest
} from "../packages/core/src/schemas";

function manifest(
  sources: Array<{
    id: string;
    kind: SourceManifest["sources"][number]["kind"];
    sizeBytes?: number;
  }>
): SourceManifest {
  return SourceManifestSchema.parse({
    version: 1,
    generatedAt: "2026-12-20T00:00:00.000Z",
    sources: sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      relativePath: `sources/${source.id}`,
      sizeBytes: source.sizeBytes ?? 3,
      sha256: "a".repeat(64),
      metadata: {}
    })),
    gaps: []
  });
}

describe("story-driven duration", () => {
  it("scales by anime episode count and exposes a wider option range", () => {
    const sources = manifest(
      Array.from({ length: 12 }, (_, index) => ({
        id: `episode_${index + 1}`,
        kind: "anime_video" as const
      }))
    );
    const estimate = estimateStoryDuration(DEFAULT_CONFIG, sources);

    expect(estimate).toMatchObject({
      expectedSeconds: 900,
      targetMinSeconds: 675,
      targetMaxSeconds: 1125,
      basis: "anime-episodes",
      animeEpisodeCount: 12
    });
    expect(optionDurationRange(DEFAULT_CONFIG, sources)).toEqual({
      minimumSeconds: 450,
      maximumSeconds: 1800,
      expectedSeconds: 900,
      basis: "anime-episodes"
    });
  });

  it("falls back to subtitle count or novel character estimate", () => {
    const subtitles = manifest(
      Array.from({ length: 4 }, (_, index) => ({
        id: `subtitle_${index + 1}`,
        kind: "anime_subtitle" as const
      }))
    );
    expect(estimateStoryDuration(DEFAULT_CONFIG, subtitles)).toMatchObject({
      expectedSeconds: 340,
      targetMinSeconds: 255,
      targetMaxSeconds: 425,
      basis: "anime-subtitles",
      animeSubtitleCount: 4
    });

    const novel = manifest([{
      id: "novel_1",
      kind: "novel",
      sizeBytes: 300_000
    }]);
    expect(estimateStoryDuration(DEFAULT_CONFIG, novel)).toMatchObject({
      expectedSeconds: 260,
      targetMinSeconds: 195,
      targetMaxSeconds: 325,
      basis: "novel-characters",
      novelEstimatedChars: 100_000
    });
  });

  it("clamps short stories to the minimum and respects an explicit maximum", () => {
    const oneEpisode = manifest([{ id: "ep01", kind: "anime_video" }]);
    expect(estimateStoryDuration(DEFAULT_CONFIG, oneEpisode)).toMatchObject({
      expectedSeconds: 180,
      targetMinSeconds: 180,
      targetMaxSeconds: 225,
      basis: "anime-episodes"
    });
    expect(estimateStoryDuration(DEFAULT_CONFIG, null)).toMatchObject({
      expectedSeconds: 180,
      targetMinSeconds: 180,
      targetMaxSeconds: 225,
      basis: "fallback"
    });

    const capped = structuredClone(DEFAULT_CONFIG);
    capped.video.durationPolicy.maximumSeconds = 500;
    const twelveEpisodes = manifest(
      Array.from({ length: 12 }, (_, index) => ({
        id: `ep_i_${index}`,
        kind: "anime_video" as const
      }))
    );
    expect(estimateStoryDuration(capped, twelveEpisodes)).toMatchObject({
      expectedSeconds: 500,
      targetMinSeconds: 375,
      targetMaxSeconds: 500
    });
  });

  it("keeps legacy target ranges and fixed ranges compatible", () => {
    const legacy = structuredClone(DEFAULT_CONFIG);
    legacy.video.targetMinSeconds = 120;
    legacy.video.targetMaxSeconds = 300;
    expect(estimateStoryDuration(legacy)).toMatchObject({
      expectedSeconds: 210,
      targetMinSeconds: 120,
      targetMaxSeconds: 300,
      basis: "legacy-target-range"
    });
    expect(optionDurationRange(legacy)).toEqual({
      minimumSeconds: 120,
      maximumSeconds: 300,
      expectedSeconds: 210,
      basis: "legacy-target-range"
    });

    const fixed = structuredClone(legacy);
    fixed.video.durationPolicy.mode = "fixed-range";
    expect(estimateStoryDuration(fixed).basis).toBe("fixed-range");
  });

  it("uses the selected option target without treating it as a fixed global range", () => {
    expect(resolveDurationWindow(DEFAULT_CONFIG, 1000)).toMatchObject({
      expectedSeconds: 1000,
      targetMinSeconds: 750,
      targetMaxSeconds: 1250,
      basis: "selected-option"
    });
  });
});

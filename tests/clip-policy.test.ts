import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { evaluateClipPolicy } from "../packages/core/src/clip-policy";
import { findClipCandidates } from "../packages/media/src/clips";

describe("clip policy", () => {
  it("finds the segment window matching the query", () => {
    const candidates = findClipCandidates([
      { sourceId: "src_anime", startSeconds: 0, endSeconds: 3, text: "主角戴上草帽" },
      { sourceId: "src_anime", startSeconds: 3, endSeconds: 6, text: "伙伴们讨论航向" },
      { sourceId: "src_anime", startSeconds: 6, endSeconds: 10, text: "敌人出现" }
    ], "主角 草帽", { minSeconds: 2, maxSeconds: 5, limit: 3 });
    expect(candidates[0]).toMatchObject({
      sourceId: "src_anime",
      startSeconds: 0,
      endSeconds: 3,
      explanationPoint: "主角 草帽",
      reason: "关键词匹配: 主角、草帽"
    });
  });

  it("rejects invalid candidate limits", () => {
    expect(() =>
      findClipCandidates(
        [{ sourceId: "src_anime", startSeconds: 0, endSeconds: 3, text: "主角" }],
        "主角",
        { minSeconds: 1, maxSeconds: 4, limit: 0 }
      )
    ).toThrow(/limit/i);
    expect(() =>
      findClipCandidates(
        [{ sourceId: "src_anime", startSeconds: 0, endSeconds: 3, text: "主角" }],
        "主角",
        { minSeconds: 1, maxSeconds: 4, limit: 1.5 }
      )
    ).toThrow(/limit/i);
    expect(() =>
      findClipCandidates(
        [{ sourceId: "src_anime", startSeconds: 0, endSeconds: 3, text: "主角" }],
        "主角",
        { minSeconds: 0, maxSeconds: 4, limit: 2 }
      )
    ).toThrow(/minSeconds/i);
  });

  it("ranks candidates by score and then start time", () => {
    const candidates = findClipCandidates([
      { sourceId: "src_a", startSeconds: 5, endSeconds: 8, text: "主角登场" },
      { sourceId: "src_b", startSeconds: 1, endSeconds: 4, text: "主角登场" }
    ], "主角", { minSeconds: 2, maxSeconds: 4, limit: 2 });
    expect(candidates.map((candidate) => candidate.sourceId)).toEqual(["src_b", "src_a"]);
  });

  it("reports duration, ratio, and adjacency violations", () => {
    const stats = evaluateClipPolicy([
      { id: "s1", order: 0, startSeconds: 0, endSeconds: 9, kind: "original_clip" },
      { id: "s2", order: 1, startSeconds: 9, endSeconds: 18, kind: "original_clip" }
    ], 20, {
      ...DEFAULT_CONFIG,
      clips: {
        ...DEFAULT_CONFIG.clips,
        maxSeconds: 8,
        allowAdjacentOriginalClips: false
      }
    });
    expect(stats.violations.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "clip_duration_out_of_range",
        "original_clip_ratio_exceeded",
        "adjacent_original_clips"
      ])
    );
  });

  it("accepts a compliant clip sequence separated by non-original shots", () => {
    const stats = evaluateClipPolicy([
      { id: "s1", order: 0, startSeconds: 0, endSeconds: 4, kind: "original_clip" },
      { id: "s2", order: 1, startSeconds: 4, endSeconds: 8, kind: "other" },
      { id: "s3", order: 2, startSeconds: 8, endSeconds: 12, kind: "original_clip" }
    ], 50, DEFAULT_CONFIG);
    expect(stats.originalClipSeconds).toBe(8);
    expect(stats.totalRatio).toBeCloseTo(0.16);
    expect(stats.violations).toEqual([]);
  });

  it("allows adjacent original clips when the config override is enabled", () => {
    const stats = evaluateClipPolicy([
      { id: "s1", order: 0, startSeconds: 0, endSeconds: 3, kind: "original_clip" },
      { id: "s2", order: 1, startSeconds: 3, endSeconds: 6, kind: "original_clip" }
    ], 100, {
      ...DEFAULT_CONFIG,
      clips: { ...DEFAULT_CONFIG.clips, allowAdjacentOriginalClips: true }
    });
    expect(stats.violations).toEqual([]);
  });

  it("enforces visual pacing when anime footage is available", () => {
    const stats = evaluateClipPolicy([
      { id: "s1", order: 0, startSeconds: 0, endSeconds: 5, kind: "other" },
      { id: "s2", order: 1, startSeconds: 5, endSeconds: 26, kind: "other" },
      { id: "s3", order: 2, startSeconds: 26, endSeconds: 32, kind: "other" },
      { id: "s4", order: 3, startSeconds: 32, endSeconds: 38, kind: "other" },
      {
        id: "s5", order: 4, startSeconds: 38, endSeconds: 43, kind: "original_clip",
        clipDurationSeconds: 5
      }
    ], 43, DEFAULT_CONFIG, { hasAnimeSource: true });
    expect(stats.violations.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "original_clip_ratio_too_low",
        "non_original_ratio_exceeded",
        "non_original_shot_too_long",
        "too_many_consecutive_non_original_shots"
      ])
    );
  });
});

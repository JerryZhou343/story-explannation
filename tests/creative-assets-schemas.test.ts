import { describe, expect, it } from "vitest";
import {
  ScriptSchema,
  TimelineSchema
} from "../packages/core/src/schemas";

describe("creative and asset schemas", () => {
  it("rejects a factual beat without evidence", () => {
    const result = ScriptSchema.safeParse({
      version: 1,
      title: "测试",
      thesis: "测试",
      beats: [{
        id: "b1",
        order: 0,
        text: "动画修改了这段剧情。",
        claimType: "factual",
        plannedSeconds: 10,
        evidenceIds: [],
        visualIntent: "对比",
        spoiler: false
      }]
    });
    expect(result.success).toBe(false);
  });

  it("rejects a timeline shot whose end time is not after its start", () => {
    const result = TimelineSchema.safeParse({
      version: 1,
      width: 1920,
      height: 1080,
      fps: 30,
      durationSeconds: 5,
      shots: [{
        id: "s1",
        beatId: "b1",
        order: 0,
        startSeconds: 2,
        endSeconds: 2,
        visual: { type: "chapter_card", title: "开场" },
        assetIds: [],
        subtitleCueIds: [],
        aiLabel: null
      }],
      audio: [],
      subtitles: [],
      clipStats: {
        originalClipSeconds: 0,
        totalDurationSeconds: 5,
        totalRatio: 0,
        violations: []
      }
    });
    expect(result.success).toBe(false);
  });

  it("rejects timeline audio whose end time is not after its start", () => {
    const result = TimelineSchema.safeParse({
      version: 1,
      width: 1920,
      height: 1080,
      fps: 30,
      durationSeconds: 5,
      shots: [],
      audio: [{
        id: "audio_voice_b1",
        beatId: "b1",
        assetId: null,
        path: "assets/voice/b1.wav",
        startSeconds: 2,
        endSeconds: 2,
        volume: 1
      }],
      subtitles: [],
      clipStats: {
        originalClipSeconds: 0,
        totalDurationSeconds: 5,
        totalRatio: 0,
        violations: []
      }
    });
    expect(result.success).toBe(false);
  });
});

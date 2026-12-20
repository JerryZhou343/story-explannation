import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { auditScript } from "../packages/core/src/fact-audit";
import { validateEpisodePlan } from "../packages/core/src/creative";
import { validateStoryboard } from "../packages/core/src/storyboard";

describe("creative pipeline integration", () => {
  it("connects evidence, plan, script, and storyboard through shared ids", () => {
    const evidence = {
      version: 1 as const,
      items: [{
        id: "e1",
        claim: "动画在第三集新增了对峙",
        medium: "anime" as const,
        status: "verified" as const,
        locators: [{ sourceId: "src_anime", type: "time" as const, startSeconds: 1, endSeconds: 4 }]
      }]
    };
    const config = {
      ...DEFAULT_CONFIG,
      video: { ...DEFAULT_CONFIG.video, targetMinSeconds: 5, targetMaxSeconds: 60 },
      clips: { ...DEFAULT_CONFIG.clips, minSeconds: 1, maxSeconds: 4 }
    };
    const plan = {
      version: 1 as const,
      selectedOptionId: "o1",
      options: [
        { id: "o1", title: "A", thesis: "A", angle: "A", outline: ["一", "二"], estimatedSeconds: 20, evidenceIds: ["e1"], risks: [] },
        { id: "o2", title: "B", thesis: "B", angle: "B", outline: ["一", "二"], estimatedSeconds: 20, evidenceIds: ["e1"], risks: [] },
        { id: "o3", title: "C", thesis: "C", angle: "C", outline: ["一", "二"], estimatedSeconds: 20, evidenceIds: ["e1"], risks: [] }
      ]
    };
    const script = {
      version: 1 as const,
      title: "A",
      thesis: "A",
      beats: [{
        id: "b1", order: 0, text: "动画新增了对峙。", claimType: "factual" as const,
        plannedSeconds: 20, evidenceIds: ["e1"], visualIntent: "对比", spoiler: false
      }]
    };
    const storyboard = {
      version: 1 as const,
      shots: [{
        id: "s1", order: 0, beatId: "b1", plannedSeconds: 20, narration: "动画新增了对峙。",
        visual: { type: "original_clip" as const, sourceId: "src_anime", startSeconds: 1, endSeconds: 4, evidenceIds: ["e1"] }
      }]
    };

    expect(validateEpisodePlan(plan, evidence, config)).toEqual([]);
    expect(auditScript(script, evidence, config)).toEqual({ passed: true, issues: [] });
    expect(validateStoryboard(storyboard, script, evidence, config)).toEqual([]);
  });
});

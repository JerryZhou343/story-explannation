import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { validateStoryboard } from "../packages/core/src/storyboard";
import { writeJsonAtomic } from "../packages/core/src/io";
import {
  EvidenceStoreSchema,
  ScriptSchema,
  StoryboardSchema,
  type EvidenceStore,
  type Script,
  type Storyboard
} from "../packages/core/src/schemas";
import { initProject, validateProjectStage } from "../packages/cli/src/project-service";

const emptyEvidence: EvidenceStore = { version: 1, items: [] };

const script: Script = {
  version: 1,
  title: "测试",
  thesis: "测试",
  beats: [
    {
      id: "b1",
      order: 0,
      text: "第一句。",
      claimType: "transition",
      plannedSeconds: 10,
      evidenceIds: [],
      visualIntent: "开场",
      spoiler: false
    },
    {
      id: "b2",
      order: 1,
      text: "第二句。",
      claimType: "transition",
      plannedSeconds: 10,
      evidenceIds: [],
      visualIntent: "对比",
      spoiler: false
    }
  ]
};

const validStoryboard: Storyboard = {
  version: 1,
  shots: [
    {
      id: "s1",
      order: 0,
      beatId: "b1",
      plannedSeconds: 10,
      narration: "第一句。",
      visual: { type: "chapter_card", title: "开场" }
    },
    {
      id: "s2",
      order: 1,
      beatId: "b2",
      plannedSeconds: 10,
      narration: "第二句。",
      visual: { type: "diagram", diagramType: "timeline", data: {}, evidenceIds: [] }
    }
  ]
};

describe("storyboard validation", () => {
  it("accepts shots covering every beat", () => {
    expect(validateStoryboard(validStoryboard, script, emptyEvidence, DEFAULT_CONFIG)).toEqual([]);
  });

  it("accepts a beat split across shots when whitespace differs", () => {
    const splitScript: Script = {
      ...script,
      beats: [
        script.beats[0]!,
        { ...script.beats[1]!, text: "第二句 继续。" }
      ]
    };
    const splitStoryboard: Storyboard = {
      version: 1,
      shots: [
        validStoryboard.shots[0]!,
        {
          id: "s2",
          order: 1,
          beatId: "b2",
          plannedSeconds: 5,
          narration: "第二句",
          visual: { type: "chapter_card", title: "中段" }
        },
        {
          id: "s3",
          order: 2,
          beatId: "b2",
          plannedSeconds: 5,
          narration: "继续。",
          visual: { type: "chapter_card", title: "结尾" }
        }
      ]
    };
    expect(validateStoryboard(splitStoryboard, splitScript, emptyEvidence, DEFAULT_CONFIG)).toEqual([]);
  });

  it("rejects missing beats, narration drift, and adjacent original clips", () => {
    const storyboard: Storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 5,
          narration: "第一句。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 0,
            endSeconds: 3,
            evidenceIds: []
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b1",
          plannedSeconds: 5,
          narration: "改写后的句子。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 3,
            endSeconds: 6,
            evidenceIds: []
          }
        }
      ]
    };
    const issues = validateStoryboard(storyboard, script, emptyEvidence, {
      ...DEFAULT_CONFIG,
      clips: { ...DEFAULT_CONFIG.clips, allowAdjacentOriginalClips: false }
    });
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["beat_missing", "narration_mismatch", "adjacent_original_clips"])
    );
    expect(issues.every((issue) => issue.stage === "storyboard")).toBe(true);
  });

  it("reports duplicate shots, unknown beats and evidence, and timing violations", () => {
    const storyboard: Storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 10,
          narration: "第一句。",
          visual: { type: "chapter_card", title: "开场" }
        },
        {
          id: "s1",
          order: 0,
          beatId: "missing_beat",
          plannedSeconds: 0.1,
          narration: "不存在的脚本段。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 0,
            endSeconds: 9,
            evidenceIds: ["missing_evidence"]
          }
        },
        {
          id: "s3",
          order: 1,
          beatId: "b2",
          plannedSeconds: 10,
          narration: "第二句。",
          visual: { type: "chapter_card", title: "结尾" }
        }
      ]
    };
    const issues = validateStoryboard(storyboard, script, emptyEvidence, {
      ...DEFAULT_CONFIG,
      clips: { ...DEFAULT_CONFIG.clips, maxSeconds: 8 },
      pacing: {
        ...DEFAULT_CONFIG.pacing,
        minOriginalRatioWhenAnimeAvailable: 0,
        maxNonOriginalRatio: 1
      }
    });
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "duplicate_shot_id",
        "duplicate_shot_order",
        "unknown_beat",
        "unknown_evidence",
        "shot_too_short",
        "clip_duration_out_of_range"
      ])
    );
    expect(issues.every((issue) => issue.stage === "storyboard")).toBe(true);
  });

  it("honors project overrides for adjacent clips and clip duration", () => {
    const config = {
      ...DEFAULT_CONFIG,
      clips: {
        ...DEFAULT_CONFIG.clips,
        minSeconds: 1,
        maxSeconds: 4,
        allowAdjacentOriginalClips: true
      },
      timing: { ...DEFAULT_CONFIG.timing, minShotSeconds: 0.25 }
    };
    const storyboard: Storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 1,
          narration: "第一句。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 0,
            endSeconds: 2,
            evidenceIds: []
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b2",
          plannedSeconds: 1,
          narration: "第二句。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 2,
            endSeconds: 4,
            evidenceIds: []
          }
        }
      ]
    };
    expect(validateStoryboard(storyboard, script, emptyEvidence, config)).toEqual([]);
  });

  it("validates storyboards through the CLI stage validator", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-storyboard-"));
    await initProject({
      projectDir,
      workTitle: "测试",
      scope: "episode",
      scopeLabel: "第 1 集",
      configOverrides: {
        clips: { allowAdjacentOriginalClips: false }
      }
    });
    await writeJsonAtomic(
      path.join(projectDir, "analysis/evidence.json"),
      emptyEvidence,
      EvidenceStoreSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      script,
      ScriptSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/storyboard.json"),
      validStoryboard,
      StoryboardSchema
    );

    await expect(validateProjectStage(projectDir, "storyboard"))
      .resolves.toMatchObject({ relativePath: "creative/storyboard.json" });

    const adjacentStoryboard: Storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 5,
          narration: "第一句。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 0,
            endSeconds: 3,
            evidenceIds: []
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b2",
          plannedSeconds: 5,
          narration: "第二句。",
          visual: {
            type: "original_clip",
            sourceId: "src_a",
            startSeconds: 3,
            endSeconds: 6,
            evidenceIds: []
          }
        }
      ]
    };
    await writeJsonAtomic(
      path.join(projectDir, "creative/storyboard.json"),
      adjacentStoryboard,
      StoryboardSchema
    );
    await expect(validateProjectStage(projectDir, "storyboard"))
      .rejects.toThrow(/adjacent_original_clips/);
  });
});

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { validateEpisodePlan } from "../packages/core/src/creative";
import {
  EpisodePlanSchema,
  EvidenceStoreSchema,
  type EpisodePlan,
  type EvidenceStore
} from "../packages/core/src/schemas";
import { writeJsonAtomic } from "../packages/core/src/io";
import { initProject, validateProjectStage } from "../packages/cli/src/project-service";

const evidence: EvidenceStore = {
  version: 1,
  items: [{
    id: "e1",
    claim: "动画增加了一段原创对峙",
    medium: "anime",
    status: "verified",
    locators: [{ sourceId: "src_anime", type: "time", startSeconds: 1, endSeconds: 5 }]
  }]
};

const basePlan: EpisodePlan = {
  version: 1,
  selectedOptionId: null,
  options: [
    {
      id: "o1",
      title: "A",
      thesis: "A",
      angle: "A",
      outline: ["一", "二"],
      estimatedSeconds: 180,
      evidenceIds: ["e1"],
      risks: [],
      coreTheme: "主角从被动到主动",
      characterArcs: [{
        id: "arc1",
        character: "主角",
        start: "被动",
        turningPoint: "对峙",
        end: "主动"
      }],
      audienceQuestions: [{
        id: "q1",
        question: "主角为何改变",
        whyItMatters: "理解选择"
      }],
      causalChains: [{
        id: "chain1",
        character: "主角",
        situation: "对峙",
        belief: "必须行动",
        choice: "迎战",
        consequence: "成长",
        evidenceIds: ["e1"]
      }]
    },
    {
      id: "o2",
      title: "B",
      thesis: "B",
      angle: "B",
      outline: ["一", "二"],
      estimatedSeconds: 180,
      evidenceIds: ["e1"],
      risks: [],
      coreTheme: "主角从被动到主动",
      characterArcs: [{
        id: "arc1",
        character: "主角",
        start: "被动",
        turningPoint: "对峙",
        end: "主动"
      }],
      audienceQuestions: [{
        id: "q1",
        question: "主角为何改变",
        whyItMatters: "理解选择"
      }],
      causalChains: [{
        id: "chain1",
        character: "主角",
        situation: "对峙",
        belief: "必须行动",
        choice: "迎战",
        consequence: "成长",
        evidenceIds: ["e1"]
      }]
    },
    {
      id: "o3",
      title: "C",
      thesis: "C",
      angle: "C",
      outline: ["一", "二"],
      estimatedSeconds: 180,
      evidenceIds: ["e1"],
      risks: [],
      coreTheme: "主角从被动到主动",
      characterArcs: [{
        id: "arc1",
        character: "主角",
        start: "被动",
        turningPoint: "对峙",
        end: "主动"
      }],
      audienceQuestions: [{
        id: "q1",
        question: "主角为何改变",
        whyItMatters: "理解选择"
      }],
      causalChains: [{
        id: "chain1",
        character: "主角",
        situation: "对峙",
        belief: "必须行动",
        choice: "迎战",
        consequence: "成长",
        evidenceIds: ["e1"]
      }]
    }
  ]
};

describe("episode plan validation", () => {
  it("accepts three valid options", () => {
    expect(validateEpisodePlan(basePlan, evidence, DEFAULT_CONFIG)).toEqual([]);
  });

  it("rejects duplicate ids, unknown evidence, and out-of-range duration", () => {
    const issues = validateEpisodePlan({
      ...basePlan,
      options: [
        { ...basePlan.options[0]!, id: "dup", estimatedSeconds: 60, evidenceIds: ["missing"] },
        { ...basePlan.options[1]!, id: "dup" },
        basePlan.options[2]!
      ]
    }, evidence, DEFAULT_CONFIG);
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["duplicate_option_id", "unknown_evidence", "duration_out_of_range"])
    );
  });

  it("rejects evidence that is not verified and an unknown selected option", () => {
    const conflictEvidence: EvidenceStore = {
      version: 1,
      items: [{
        id: "e1",
        claim: "来源存在矛盾",
        medium: "anime",
        status: "conflict",
        locators: [
          { sourceId: "src_anime", type: "time", startSeconds: 1, endSeconds: 5 },
          { sourceId: "src_other", type: "time", startSeconds: 1, endSeconds: 5 }
        ]
      }]
    };
    const issues = validateEpisodePlan({
      ...basePlan,
      selectedOptionId: "does_not_exist"
    }, conflictEvidence, DEFAULT_CONFIG);
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["evidence_not_verified", "invalid_selected_option"])
    );
    expect(issues.every((issue) => issue.stage === "plan")).toBe(true);
  });

  it("rejects an invalid plan through CLI stage validation", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-plan-"));
    await initProject({
      projectDir,
      workTitle: "测试",
      scope: "episode",
      scopeLabel: "第 1 集"
    });
    await writeJsonAtomic(
      path.join(projectDir, "analysis/evidence.json"),
      evidence,
      EvidenceStoreSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/plan.json"),
      { ...basePlan, selectedOptionId: "missing" },
      EpisodePlanSchema
    );

    await expect(validateProjectStage(projectDir, "plan"))
      .rejects.toThrow(/invalid_selected_option/);
  });
});

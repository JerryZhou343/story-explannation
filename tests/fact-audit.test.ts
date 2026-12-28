import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { auditScript } from "../packages/core/src/fact-audit";
import { writeJsonAtomic } from "../packages/core/src/io";
import {
  EpisodePlanSchema,
  EvidenceStoreSchema,
  ScriptSchema,
  type EvidenceStore,
  type Script
} from "../packages/core/src/schemas";
import { initProject, validateProjectStage } from "../packages/cli/src/project-service";

const evidence: EvidenceStore = {
  version: 1,
  items: [{
    id: "e1",
    claim: "动画弱化了这段冲突",
    medium: "anime",
    status: "verified",
    locators: [{ sourceId: "src_anime", type: "time", startSeconds: 1, endSeconds: 3 }]
  }]
};

const script: Script = {
  version: 1,
  title: "测试脚本",
  thesis: "测试",
  beats: [{
    id: "b1",
    order: 0,
    text: "动画弱化了这段冲突。",
    claimType: "factual",
    plannedSeconds: 180,
    evidenceIds: ["e1"],
    visualIntent: "对比",
    spoiler: false,
    claimChecks: [{ evidenceId: "e1", support: "direct" }]
  }]
};

describe("fact audit", () => {
  it("passes verified factual claims", () => {
    expect(auditScript(script, evidence, DEFAULT_CONFIG)).toEqual({ passed: true, issues: [] });
  });

  it("rejects unverified factual evidence and duration outside target", () => {
    const result = auditScript({
      ...script,
      beats: [{ ...script.beats[0]!, plannedSeconds: 30, evidenceIds: ["e1"] }]
    }, {
      version: 1,
      items: [{
        ...evidence.items[0]!,
        status: "conflict",
        locators: [
          evidence.items[0]!.locators[0]!,
          { ...evidence.items[0]!.locators[0]!, sourceId: "src_other" }
        ]
      }]
    }, DEFAULT_CONFIG);
    expect(result.passed).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["unverified_evidence", "duration_out_of_range"])
    );
    expect(result.issues.every((issue) => issue.stage === "script")).toBe(true);
  });

  it("reports duplicate beat ids, duplicate orders, and unknown evidence", () => {
    const result = auditScript({
      ...script,
      beats: [
        { ...script.beats[0]!, plannedSeconds: 60 },
        { ...script.beats[0]!, plannedSeconds: 60, evidenceIds: ["missing"] },
        {
          ...script.beats[0]!,
          id: "b3",
          order: 2,
          claimType: "transition",
          plannedSeconds: 60,
          evidenceIds: ["e1"]
        }
      ]
    }, evidence, DEFAULT_CONFIG);
    expect(result.passed).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["duplicate_beat_id", "duplicate_beat_order", "unknown_evidence"])
    );
  });

  it("does not treat opinion or transition beats as factual claims", () => {
    const conflictEvidence: EvidenceStore = {
      version: 1,
      items: [{
        id: "e1",
        claim: "来源存在矛盾",
        medium: "anime",
        status: "conflict",
        locators: [
          { sourceId: "src_anime", type: "time", startSeconds: 1, endSeconds: 3 },
          { sourceId: "src_other", type: "time", startSeconds: 1, endSeconds: 3 }
        ]
      }]
    };
    const result = auditScript({
      ...script,
      beats: [
        {
          ...script.beats[0]!,
          claimType: "opinion",
          plannedSeconds: 90,
          evidenceIds: ["e1"]
        },
        {
          ...script.beats[0]!,
          id: "b2",
          order: 1,
          claimType: "transition",
          plannedSeconds: 90,
          evidenceIds: ["e1"]
        }
      ]
    }, conflictEvidence, DEFAULT_CONFIG);
    expect(result).toEqual({ passed: true, issues: [] });
  });

  it("rejects an invalid script through CLI stage validation", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-script-"));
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
      {
        version: 1,
        selectedOptionId: "o1",
        options: [1, 2, 3].map((index) => ({
          id: `o${index}`,
          title: `方案 ${index}`,
          thesis: "测试",
          angle: "测试",
          outline: ["一", "二"],
          estimatedSeconds: 180,
          evidenceIds: ["e1"],
          risks: []
        }))
      },
      EpisodePlanSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      {
        ...script,
        beats: [{ ...script.beats[0]!, plannedSeconds: 30, evidenceIds: ["missing"] }]
      },
      ScriptSchema
    );
    await expect(validateProjectStage(projectDir, "script"))
      .rejects.toThrow(/unknown_evidence/);
  });
});

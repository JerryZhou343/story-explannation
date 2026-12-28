import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  DiffMatrixSchema,
  EpisodePlanSchema,
  EvidenceStoreSchema,
  ResearchNotesSchema,
  ScriptSchema,
  SourceManifestSchema,
  writeJsonAtomic
} from "@story-diff/core";
import {
  completeProjectStage,
  initProject
} from "../packages/cli/src/project-service";

function runCli(args: string[]) {
  return execa("npm", ["run", "story-diff", "--", ...args], { cwd: process.cwd() });
}

describe("script checkpoint workflow", () => {
  it("completes the script stage before approving the script gate", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-script-workflow-"));
    await initProject({
      projectDir,
      workTitle: "测试",
      scope: "episode",
      scopeLabel: "第 1 集",
      configOverrides: { narrative: { requireCausalChains: false } }
    });

    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      {
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: [],
        gaps: []
      },
      SourceManifestSchema
    );
    await completeProjectStage(projectDir, "intake");

    await writeJsonAtomic(
      path.join(projectDir, "research/notes.json"),
      { version: 1, notes: [] },
      ResearchNotesSchema
    );
    await completeProjectStage(projectDir, "research");

    await writeJsonAtomic(
      path.join(projectDir, "analysis/evidence.json"),
      { version: 1, items: [] },
      EvidenceStoreSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "analysis/diff-matrix.json"),
      {
        version: 1,
        scopeLabel: "第 1 集",
        dimensions: [{
          id: "d1",
          name: "plot",
          cells: {
            anime: { status: "not_covered", summary: "缺少", evidenceIds: [] },
            manga: { status: "not_covered", summary: "缺少", evidenceIds: [] },
            novel: { status: "not_covered", summary: "缺少", evidenceIds: [] }
          },
          differenceSummary: "暂无",
          evidenceIds: []
        }],
        coverage: { anime: true, manga: true, novel: false },
        gaps: ["缺少小说"]
      },
      DiffMatrixSchema
    );
    await completeProjectStage(projectDir, "diff_matrix");

    await writeJsonAtomic(
      path.join(projectDir, "creative/plan.json"),
      {
        version: 1,
        selectedOptionId: "o1",
        options: [
          { id: "o1", title: "A", thesis: "A", angle: "A", outline: ["一", "二"], estimatedSeconds: 180, evidenceIds: [], risks: [], coreTheme: "主题", characterArcs: [{ id: "a1", character: "主角", start: "起点", turningPoint: "转折", end: "终点" }], audienceQuestions: [{ id: "q1", question: "为何", whyItMatters: "动机" }] },
          { id: "o2", title: "B", thesis: "B", angle: "B", outline: ["一", "二"], estimatedSeconds: 180, evidenceIds: [], risks: [], coreTheme: "主题", characterArcs: [{ id: "a1", character: "主角", start: "起点", turningPoint: "转折", end: "终点" }], audienceQuestions: [{ id: "q1", question: "为何", whyItMatters: "动机" }] },
          { id: "o3", title: "C", thesis: "C", angle: "C", outline: ["一", "二"], estimatedSeconds: 180, evidenceIds: [], risks: [], coreTheme: "主题", characterArcs: [{ id: "a1", character: "主角", start: "起点", turningPoint: "转折", end: "终点" }], audienceQuestions: [{ id: "q1", question: "为何", whyItMatters: "动机" }] }
        ]
      },
      EpisodePlanSchema
    );
    await runCli(["complete", projectDir, "plan"]);
    await runCli(["gate", projectDir, "topic", "--approve"]);

    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      {
        version: 1,
        title: "A",
        thesis: "A",
        beats: [{
          id: "b1",
          order: 0,
          text: "开场。",
          claimType: "transition",
          plannedSeconds: 180,
          evidenceIds: [],
          visualIntent: "开场",
          spoiler: false,
          answersQuestionIds: ["q1"],
          characterArcIds: ["a1"]
        }]
      },
      ScriptSchema
    );

    await runCli(["validate", projectDir, "--stage", "script"]);
    await runCli(["complete", projectDir, "script"]);
    await runCli(["gate", projectDir, "script", "--approve"]);
  }, 30_000);
});

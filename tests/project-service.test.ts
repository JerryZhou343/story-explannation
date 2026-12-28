import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  approveProjectGate,
  completeProjectStage,
  initProject,
  readProject,
  recordProjectStageFailure
} from "../packages/cli/src/project-service";

const sourceManifest = {
  version: 1,
  generatedAt: "2026-12-20T00:00:00.000Z",
  sources: [
    {
      id: "src_anime", kind: "anime_video", relativePath: "sources/anime/ep01.mp4",
      sizeBytes: 1, sha256: "a".repeat(64), metadata: {}
    },
    {
      id: "src_manga", kind: "manga", relativePath: "sources/manga/page1.png",
      sizeBytes: 1, sha256: "b".repeat(64), metadata: {}
    }
  ],
  gaps: [{ id: "g1", code: "missing_novel", description: "缺少小说", blocking: false }]
};

const plan = {
  version: 1,
  options: [
    { id: "o1", title: "A", thesis: "A", angle: "A", outline: ["a", "b"], estimatedSeconds: 180, evidenceIds: ["e1"], risks: [], coreTheme: "对峙改变主角", characterArcs: [{ id: "a1", character: "主角", start: "被动", turningPoint: "对峙", end: "主动" }], audienceQuestions: [{ id: "q1", question: "为何改变", whyItMatters: "理解动机" }], causalChains: [{ id: "c1", character: "主角", situation: "对峙", belief: "必须行动", choice: "迎战", consequence: "改变", evidenceIds: ["e1"] }] },
    { id: "o2", title: "B", thesis: "B", angle: "B", outline: ["a", "b"], estimatedSeconds: 180, evidenceIds: ["e1"], risks: [], coreTheme: "对峙改变主角", characterArcs: [{ id: "a1", character: "主角", start: "被动", turningPoint: "对峙", end: "主动" }], audienceQuestions: [{ id: "q1", question: "为何改变", whyItMatters: "理解动机" }], causalChains: [{ id: "c1", character: "主角", situation: "对峙", belief: "必须行动", choice: "迎战", consequence: "改变", evidenceIds: ["e1"] }] },
    { id: "o3", title: "C", thesis: "C", angle: "C", outline: ["a", "b"], estimatedSeconds: 180, evidenceIds: ["e1"], risks: [], coreTheme: "对峙改变主角", characterArcs: [{ id: "a1", character: "主角", start: "被动", turningPoint: "对峙", end: "主动" }], audienceQuestions: [{ id: "q1", question: "为何改变", whyItMatters: "理解动机" }], causalChains: [{ id: "c1", character: "主角", situation: "对峙", belief: "必须行动", choice: "迎战", consequence: "改变", evidenceIds: ["e1"] }] }
  ],
  selectedOptionId: "o1"
};

async function preparePlanProject(projectDir: string, planRelativePath: string): Promise<string> {
  await initProject({
    projectDir,
    workTitle: "测试作品",
    scope: "episode",
    scopeLabel: "第 1 集"
  });
  await writeFile(
    path.join(projectDir, "sources/source-manifest.json"),
    JSON.stringify(sourceManifest),
    "utf8"
  );
  await completeProjectStage(projectDir, "intake");
  await writeFile(
    path.join(projectDir, "research/notes.json"),
    JSON.stringify({ version: 1, notes: [] }),
    "utf8"
  );
  await completeProjectStage(projectDir, "research");
  await writeFile(path.join(projectDir, "analysis/evidence.json"), JSON.stringify({
    version: 1,
    items: [
      {
        id: "e1",
        claim: "动画存在对峙",
        medium: "anime",
        status: "verified",
        locators: [{ sourceId: "src_anime", type: "time", startSeconds: 0, endSeconds: 2 }]
      },
      {
        id: "e2",
        claim: "漫画存在对峙",
        medium: "manga",
        status: "verified",
        locators: [{ sourceId: "src_manga", type: "page", page: 1 }]
      }
    ]
  }), "utf8");
  await writeFile(path.join(projectDir, "analysis/diff-matrix.json"), JSON.stringify({
    version: 1,
    scopeLabel: "第 1 集",
    dimensions: [{
      id: "d1",
      name: "plot",
      cells: {
        anime: { status: "verified", summary: "动画有对峙", evidenceIds: ["e1"] },
        manga: { status: "verified", summary: "漫画有对峙", evidenceIds: ["e2"] },
        novel: { status: "not_covered", summary: "缺少小说", evidenceIds: [] }
      },
      differenceSummary: "动画新增对峙",
      evidenceIds: ["e1", "e2"]
    }],
    coverage: { anime: true, manga: true, novel: false },
    gaps: ["缺少小说"]
  }), "utf8");
  await completeProjectStage(projectDir, "diff_matrix");

  const absolutePlanPath = path.join(projectDir, planRelativePath);
  await mkdir(path.dirname(absolutePlanPath), { recursive: true });
  await writeFile(absolutePlanPath, JSON.stringify(plan), "utf8");
  await completeProjectStage(projectDir, "plan", [planRelativePath]);
  return absolutePlanPath;
}

describe("project service", () => {
  it("initializes a project and completes validated stages", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    await initProject({ projectDir, workTitle: "测试作品", scope: "episode", scopeLabel: "第 1 集" });
    const manifestPath = path.join(projectDir, "sources/source-manifest.json");
    await writeFile(manifestPath, JSON.stringify(sourceManifest), "utf8");
    await completeProjectStage(projectDir, "intake");
    const project = await readProject(projectDir);
    expect(project.state.stages.intake.status).toBe("complete");

    const researchPath = path.join(projectDir, "research/notes.json");
    await writeFile(researchPath, JSON.stringify({ version: 1, notes: [] }), "utf8");
    await completeProjectStage(projectDir, "research");

    await writeFile(path.join(projectDir, "analysis/evidence.json"), JSON.stringify({
      version: 1,
      items: [
        {
          id: "e1", claim: "动画存在对峙", medium: "anime", status: "verified",
          locators: [{ sourceId: "src_anime", type: "time", startSeconds: 0, endSeconds: 2 }]
        },
        {
          id: "e2", claim: "漫画没有对峙", medium: "manga", status: "verified",
          locators: [{ sourceId: "src_manga", type: "page", page: 1 }]
        }
      ]
    }), "utf8");

    const matrixPath = path.join(projectDir, "analysis/diff-matrix.json");
    await writeFile(matrixPath, JSON.stringify({
      version: 1,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot",
        cells: {
          anime: { status: "verified", summary: "动画有对峙", evidenceIds: ["e1"] },
          manga: { status: "verified", summary: "漫画无对峙", evidenceIds: ["e2"] },
          novel: { status: "not_covered", summary: "缺少小说", evidenceIds: [] }
        },
        differenceSummary: "动画新增对峙",
        evidenceIds: ["e1", "e2"]
      }],
      coverage: { anime: true, manga: true, novel: false },
      gaps: ["缺少小说"]
    }), "utf8");
    await completeProjectStage(projectDir, "diff_matrix");

    const planPath = path.join(projectDir, "creative/plan.json");
    await writeFile(planPath, JSON.stringify(plan), "utf8");
    await completeProjectStage(projectDir, "plan");
    await approveProjectGate(projectDir, "topic");
    expect((await readProject(projectDir)).state.gates.topic.status).toBe("approved");
  });

  it("recovers state from the last good backup when state.json is corrupted", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    const initialized = await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集"
    });
    await writeFile(path.join(projectDir, "state.json"), "{not-json", "utf8");

    const recovered = await readProject(projectDir);
    expect(recovered.state).toEqual(initialized.state);
    expect(JSON.parse(await readFile(path.join(projectDir, "state.json"), "utf8")))
      .toEqual(initialized.state);
  });

  it("blocks a stage after three recorded failures", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集"
    });

    const first = await recordProjectStageFailure(projectDir, "intake", "第一次失败");
    expect(first.stages.intake).toMatchObject({ status: "in_progress", retryCount: 1 });
    await recordProjectStageFailure(projectDir, "intake", "第二次失败");
    const third = await recordProjectStageFailure(projectDir, "intake", "第三次失败");
    expect(third.stages.intake).toMatchObject({ status: "blocked", retryCount: 3 });
  });

  it("approves a topic gate from recorded custom artifacts and rejects hash drift", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    const customPlanPath = "creative/plans/custom-plan.json";
    const absolutePlanPath = await preparePlanProject(projectDir, customPlanPath);

    const approved = await approveProjectGate(projectDir, "topic");
    expect(approved.gates.topic.status).toBe("approved");

    await writeFile(
      absolutePlanPath,
      JSON.stringify({ ...plan, selectedOptionId: "o2" }),
      "utf8"
    );
    await expect(approveProjectGate(projectDir, "topic"))
      .rejects.toThrow(/changed since stage plan was completed/);
  });

  it("refuses to overwrite an initialized project unless force is set", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    const input = {
      projectDir,
      workTitle: "测试作品",
      scope: "episode" as const,
      scopeLabel: "第 1 集"
    };
    await initProject(input);
    await recordProjectStageFailure(projectDir, "intake", "保留这次失败记录");

    await expect(initProject(input)).rejects.toThrow(/already initialized/);
    const preserved = await readProject(projectDir);
    expect(preserved.state.stages.intake).toMatchObject({
      status: "in_progress",
      retryCount: 1
    });

    const reinitialized = await initProject({ ...input, force: true });
    expect(reinitialized.state.stages.intake).toMatchObject({
      status: "pending",
      retryCount: 0
    });
  });
});

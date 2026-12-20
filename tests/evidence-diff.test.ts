import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { degradeCoverage, validateDiffMatrix } from "../packages/core/src/diff-matrix";
import { validateEvidenceStore, validateResearchNotes } from "../packages/core/src/evidence";
import {
  type DiffMatrix,
  type EvidenceStore,
  type ResearchNotes,
  type SourceManifest
} from "../packages/core/src/schemas";
import { initProject, validateProjectStage } from "../packages/cli/src/project-service";

const manifest: SourceManifest = {
  version: 1,
  generatedAt: "2026-12-20T00:00:00.000Z",
  sources: [
    {
      id: "src_anime",
      kind: "anime_video",
      relativePath: "sources/anime/ep01.mp4",
      sizeBytes: 1,
      sha256: "a".repeat(64),
      metadata: {}
    },
    {
      id: "src_manga",
      kind: "manga",
      relativePath: "sources/manga/page1.png",
      sizeBytes: 1,
      sha256: "b".repeat(64),
      metadata: {}
    }
  ],
  gaps: []
};

const evidence: EvidenceStore = {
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
};

const matrix: DiffMatrix = {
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
    differenceSummary: "表现方式不同",
    evidenceIds: ["e1", "e2"]
  }],
  coverage: { anime: true, manga: true, novel: false },
  gaps: ["缺少小说"]
};

describe("diff matrix rules", () => {
  it("degrades to the two available media", () => {
    expect(degradeCoverage({ anime: true, manga: true, novel: false })).toEqual({
      coverage: { anime: true, manga: true, novel: false },
      activeMediums: ["anime", "manga"],
      note: "按动画、漫画两版对照生成"
    });
  });

  it("rejects a verified cell that cites a non-verified evidence item", () => {
    const invalidMatrix = {
      version: 1 as const,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot" as const,
        cells: {
          anime: { status: "verified" as const, summary: "动画", evidenceIds: ["e1"] },
          manga: { status: "not_covered" as const, summary: "缺少", evidenceIds: [] },
          novel: { status: "not_covered" as const, summary: "缺少", evidenceIds: [] }
        },
        differenceSummary: "差异",
        evidenceIds: ["e1"]
      }],
      coverage: { anime: true, manga: false, novel: false },
      gaps: ["缺少漫画和小说"]
    };
    const issues = validateDiffMatrix(invalidMatrix, {
      version: 1,
      items: [{
        id: "e1",
        claim: "测试",
        medium: "anime",
        status: "conflict",
        locators: []
      }]
    } as never);
    expect(issues.some((issue) => issue.code === "evidence_not_verified")).toBe(true);
  });

  it("requires at least two mediums and marks missing mediums not_covered", () => {
    const invalidMatrix: DiffMatrix = {
      ...matrix,
      coverage: { anime: true, manga: false, novel: false }
    };
    const codes = validateDiffMatrix(invalidMatrix, evidence).map((issue) => issue.code);
    expect(codes).toContain("insufficient_mediums");
    expect(codes).toContain("missing_medium_must_be_not_covered");
  });

  it("reports duplicate dimensions and unknown evidence references", () => {
    const invalidMatrix: DiffMatrix = {
      ...matrix,
      dimensions: [
        matrix.dimensions[0]!,
        {
          ...matrix.dimensions[0]!,
          evidenceIds: ["missing-dimension-evidence"],
          cells: {
            ...matrix.dimensions[0]!.cells,
            anime: { status: "verified", summary: "动画", evidenceIds: ["missing-cell-evidence"] }
          }
        }
      ]
    };
    const codes = validateDiffMatrix(invalidMatrix, evidence).map((issue) => issue.code);
    expect(codes).toContain("duplicate_dimension");
    expect(codes.filter((code) => code === "unknown_evidence")).toHaveLength(2);
  });
});

describe("evidence and research validation", () => {
  it("accepts a valid evidence store and rejects duplicates and unknown sources", () => {
    expect(validateEvidenceStore(evidence, manifest)).toEqual([]);
    expect(validateEvidenceStore({
      version: 1,
      items: [{
        id: "e_url",
        claim: "公开资料",
        medium: "anime",
        status: "verified",
        locators: [{
          sourceId: "public_source",
          type: "url",
          url: "https://example.com/source"
        }]
      }]
    }, manifest)).toEqual([]);

    const invalidStore: EvidenceStore = {
      version: 1,
      items: [
        {
          id: "e1",
          claim: "第一条",
          medium: "anime",
          status: "verified",
          locators: [{ sourceId: "missing_source", type: "time", startSeconds: 0, endSeconds: 1 }]
        },
        {
          id: "e1",
          claim: "重复编号",
          medium: "manga",
          status: "verified",
          locators: [{ sourceId: "src_manga", type: "page", page: 1 }]
        }
      ]
    };
    const codes = validateEvidenceStore(invalidStore, manifest).map((issue) => issue.code);
    expect(codes).toContain("unknown_source");
    expect(codes).toContain("duplicate_evidence_id");
  });

  it("requires research notes to carry a URL or a known evidence id", () => {
    const notes: ResearchNotes = {
      version: 1,
      notes: [
        {
          id: "n1",
          title: "无定位",
          url: null,
          accessedAt: "2026-12-20T00:00:00.000Z",
          quote: "引文",
          finding: "发现",
          evidenceId: null
        },
        {
          id: "n2",
          title: "未知证据",
          url: null,
          accessedAt: "2026-12-20T00:00:00.000Z",
          quote: "引文",
          finding: "发现",
          evidenceId: "missing_evidence"
        }
      ]
    };
    const codes = validateResearchNotes(notes, evidence).map((issue) => issue.code);
    expect(codes).toContain("unlocatable_research");
    expect(codes).toContain("unknown_evidence");

    expect(validateResearchNotes({
      version: 1,
      notes: [
        {
          id: "n3",
          title: "公开访谈",
          url: "https://example.com/interview",
          accessedAt: "2026-12-20T00:00:00.000Z",
          quote: "引文",
          finding: "发现",
          evidenceId: null
        },
        {
          id: "n4",
          title: "已知证据",
          url: null,
          accessedAt: "2026-12-20T00:00:00.000Z",
          quote: "引文",
          finding: "发现",
          evidenceId: "e1"
        }
      ]
    }, evidence)).toEqual([]);
  });
});

describe("stage semantic validation", () => {
  it("rejects unlocatable research notes through CLI validation", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-stage-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode", scopeLabel: "第 1 集" });
    const notesPath = path.join(projectDir, "research/notes.json");
    await mkdir(path.dirname(notesPath), { recursive: true });
    await writeFile(notesPath, JSON.stringify({
      version: 1,
      notes: [{
        id: "n1",
        title: "无定位",
        url: null,
        accessedAt: "2026-12-20T00:00:00.000Z",
        quote: "引文",
        finding: "发现",
        evidenceId: null
      }]
    }), "utf8");

    await expect(validateProjectStage(projectDir, "research"))
      .rejects.toThrow(/unlocatable_research/);
  });

  it("rejects evidence that references an unregistered source during diff validation", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-stage-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode", scopeLabel: "第 1 集" });
    await writeFile(
      path.join(projectDir, "sources/source-manifest.json"),
      JSON.stringify(manifest),
      "utf8"
    );
    await writeFile(path.join(projectDir, "analysis/evidence.json"), JSON.stringify({
      version: 1,
      items: [{
        id: "e1",
        claim: "来源缺失",
        medium: "anime",
        status: "verified",
        locators: [{ sourceId: "missing_source", type: "time", startSeconds: 0, endSeconds: 1 }]
      }]
    }), "utf8");
    await writeFile(path.join(projectDir, "analysis/diff-matrix.json"), JSON.stringify({
      ...matrix,
      dimensions: [{
        ...matrix.dimensions[0]!,
        cells: {
          ...matrix.dimensions[0]!.cells,
          anime: { status: "verified", summary: "动画", evidenceIds: ["e1"] }
        },
        evidenceIds: ["e1"]
      }]
    }), "utf8");

    await expect(validateProjectStage(projectDir, "diff_matrix"))
      .rejects.toThrow(/unknown_source/);
  });
});

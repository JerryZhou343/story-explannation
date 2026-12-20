import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exportSchemas } from "../packages/core/src/export-schemas";
import { DiffMatrixSchema } from "../packages/core/src/schemas";

describe("evidence and diff schemas", () => {
  it("requires evidence ids on verified diff cells", () => {
    const result = DiffMatrixSchema.safeParse({
      version: 1,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot",
        cells: {
          anime: { status: "verified", summary: "A", evidenceIds: [] },
          manga: { status: "not_covered", summary: "缺少漫画", evidenceIds: [] },
          novel: { status: "not_covered", summary: "缺少小说", evidenceIds: [] }
        },
        differenceSummary: "A",
        evidenceIds: []
      }],
      coverage: { anime: true, manga: false, novel: false },
      gaps: ["缺少漫画与小说"]
    });
    expect(result.success).toBe(false);
  });

  it("exports JSON Schema files", async () => {
    const outputDir = await mkdtemp(path.join(tmpdir(), "story-diff-schemas-"));
    const files = await exportSchemas(outputDir);
    expect(files).toContain("source-manifest.schema.json");
    expect(files).toContain("diff-matrix.schema.json");
    expect(files).toContain("manga-index.schema.json");
    expect(files).toContain("novel-index.schema.json");
    const text = await readFile(path.join(outputDir, "diff-matrix.schema.json"), "utf8");
    expect(JSON.parse(text).type).toBe("object");
  });
});

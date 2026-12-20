import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  SourceManifestSchema,
  StoryboardSchema,
  sha256File,
  writeJsonAtomic,
  type AssetManifest
} from "@story-diff/core";
import { initProject, validateProjectStage } from "../packages/cli/src/project-service";
import { validateStageSemantics } from "../packages/cli/src/stage-validators";

const diagramShot = {
  id: "s1",
  order: 0,
  beatId: "b1",
  plannedSeconds: 2,
  narration: "图示",
  visual: {
    type: "diagram" as const,
    diagramType: "timeline" as const,
    data: { points: [1, 2] },
    evidenceIds: []
  }
};

async function createProject(prefix: string): Promise<string> {
  const projectDir = await mkdtemp(path.join(tmpdir(), prefix));
  await initProject({
    projectDir,
    workTitle: "测试",
    scope: "episode",
    scopeLabel: "第 1 集"
  });
  await writeJsonAtomic(
    path.join(projectDir, "creative/storyboard.json"),
    { version: 1, shots: [diagramShot] },
    StoryboardSchema
  );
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
  return projectDir;
}

async function writeDiagramAsset(
  projectDir: string,
  shotId = "s1"
): Promise<AssetManifest["assets"][number]> {
  const relativePath = `assets/diagrams/${shotId}.json`;
  const absolutePath = path.join(projectDir, relativePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, JSON.stringify({ version: 1, points: [1, 2] }), "utf8");
  return {
    id: `asset_${shotId}`,
    shotId,
    kind: "diagram",
    path: relativePath,
    sha256: await sha256File(absolutePath),
    provenance: { aiGenerated: false }
  };
}

async function writeManifest(
  projectDir: string,
  manifest: AssetManifest
): Promise<AssetManifest> {
  await writeJsonAtomic(
    path.join(projectDir, "assets/asset-manifest.json"),
    manifest,
    AssetManifestSchema
  );
  return manifest;
}

describe("assets stage validation", () => {
  it("accepts verified files, hashes, and storyboard coverage", async () => {
    const projectDir = await createProject("story-diff-assets-valid-");
    await writeJsonAtomic(
      path.join(projectDir, "creative/storyboard.json"),
      {
        version: 1,
        shots: [
          diagramShot,
          {
            id: "s2",
            order: 1,
            beatId: "b1",
            plannedSeconds: 1,
            narration: "章节卡",
            visual: { type: "chapter_card", title: "第一章" }
          }
        ]
      },
      StoryboardSchema
    );
    const manifest = await writeManifest(projectDir, {
      version: 1,
      assets: [await writeDiagramAsset(projectDir)],
      missing: []
    });

    await expect(validateStageSemantics(projectDir, "assets", manifest)).resolves.toEqual([]);
    await expect(validateProjectStage(projectDir, "assets")).resolves.toMatchObject({
      relativePath: "assets/asset-manifest.json"
    });
  });

  it("reports missing files and hash mismatches", async () => {
    const projectDir = await createProject("story-diff-assets-files-");
    const asset = await writeDiagramAsset(projectDir);

    const missingFile = await writeManifest(projectDir, {
      version: 1,
      assets: [{ ...asset, path: "assets/diagrams/missing.json" }],
      missing: []
    });
    expect(
      (await validateStageSemantics(projectDir, "assets", missingFile))
        .map((issue) => issue.code)
    ).toContain("asset_file_missing");
    await expect(validateProjectStage(projectDir, "assets")).rejects.toThrow(/asset_file_missing/);

    await writeFile(path.join(projectDir, asset.path), "tampered", "utf8");
    await writeManifest(projectDir, { version: 1, assets: [asset], missing: [] });
    expect(
      (await validateStageSemantics(projectDir, "assets", {
        version: 1,
        assets: [asset],
        missing: []
      })).map((issue) => issue.code)
    ).toContain("asset_hash_mismatch");
    await expect(validateProjectStage(projectDir, "assets")).rejects.toThrow(/asset_hash_mismatch/);
  });

  it("rejects asset paths outside the project and omitted storyboard coverage", async () => {
    const projectDir = await createProject("story-diff-assets-coverage-");
    const escaped = await writeManifest(projectDir, {
      version: 1,
      assets: [{
        id: "asset_escape",
        shotId: "s1",
        kind: "diagram",
        path: "../outside.json",
        sha256: "a".repeat(64),
        provenance: { aiGenerated: false }
      }],
      missing: []
    });
    expect(
      (await validateStageSemantics(projectDir, "assets", escaped))
        .map((issue) => issue.code)
    ).toContain("asset_path_outside_project");

    const omitted = await writeManifest(projectDir, {
      version: 1,
      assets: [],
      missing: []
    });
    expect(
      (await validateStageSemantics(projectDir, "assets", omitted))
        .map((issue) => issue.code)
    ).toContain("missing_asset");
    await expect(validateProjectStage(projectDir, "assets")).rejects.toThrow(/missing_asset/);

    const audioOnly = await writeManifest(projectDir, {
      version: 1,
      assets: [{
        id: "asset_audio_s1",
        shotId: "s1",
        kind: "audio",
        path: "assets/audio/s1.mp3",
        sha256: "b".repeat(64),
        provenance: { aiGenerated: false }
      }],
      missing: []
    });
    expect(
      (await validateStageSemantics(projectDir, "assets", audioOnly))
        .map((issue) => issue.code)
    ).toContain("missing_asset");
  });

  it("allows warning-only audio gaps and still blocks visual missing entries", async () => {
    const projectDir = await createProject("story-diff-assets-warnings-");
    const visualAsset = await writeDiagramAsset(projectDir);
    const warningManifest = await writeManifest(projectDir, {
      version: 1,
      assets: [visualAsset],
      missing: [{
        shotId: "s1",
        reason: "音频下载失败: timeout",
        severity: "warning"
      }]
    });
    const issues = await validateStageSemantics(projectDir, "assets", warningManifest);
    expect(issues).toEqual([
      expect.objectContaining({ code: "missing_audio", severity: "warning" })
    ]);
    await expect(validateProjectStage(projectDir, "assets")).resolves.toBeDefined();

    await writeManifest(projectDir, {
      version: 1,
      assets: [visualAsset],
      missing: [{ shotId: "s1", reason: "缺少画面" }]
    });
    await expect(validateProjectStage(projectDir, "assets")).rejects.toThrow(/missing_asset/);
  });

  it("build-assets exits zero for warning gaps and nonzero for missing visuals", async () => {
    const warningProject = await createProject("story-diff-build-assets-warning-");
    await writeManifest(warningProject, {
      version: 1,
      assets: [],
      missing: [{
        shotId: "s1",
        reason: "音频下载失败: timeout",
        severity: "warning"
      }]
    });
    const warningRun = await execa("npm", [
      "run", "story-diff", "--", "build-assets", warningProject
    ], { cwd: process.cwd(), reject: false });
    expect(warningRun.exitCode).toBe(0);
    expect(warningRun.stderr).toContain("[warning]");

    const errorProject = await createProject("story-diff-build-assets-error-");
    await writeJsonAtomic(
      path.join(errorProject, "creative/storyboard.json"),
      {
        version: 1,
        shots: [{
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 2,
          narration: "AI 示意",
          visual: { type: "ai_visual", prompt: "abstract", label: "AI 示意" }
        }]
      },
      StoryboardSchema
    );
    const errorRun = await execa("npm", [
      "run", "story-diff", "--", "build-assets", errorProject
    ], { cwd: process.cwd(), reject: false });
    expect(errorRun.exitCode).toBe(1);
    expect(errorRun.stderr).toContain("[error]");
  }, 15_000);
});

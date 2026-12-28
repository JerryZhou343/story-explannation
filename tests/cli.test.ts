import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { execa } from "execa";
import {
  SourceManifestSchema,
  writeJsonAtomic
} from "@story-diff/core";
import { initProject } from "../packages/cli/src/project-service";

describe("cli", () => {
  it("prints help", async () => {
    const result = await execa("npm", ["run", "story-diff", "--", "--help"], { cwd: process.cwd() });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("init <projectDir>");
    expect(result.stdout).toContain("build-assets <projectDir>");
    expect(result.stdout).toContain("estimate-duration <projectDir>");
    expect(result.stdout).toContain("voice-audition <projectDir>");
    expect(result.stdout).toContain("cover <projectDir>");
    expect(result.stdout).toContain("content-qa <projectDir>");
    expect(result.stdout).toContain("next <projectDir>");
    expect(result.stdout).toContain("diff|changes <projectDir>");
  });

  it("requires --force to reinitialize an existing project", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-cli-"));
    const args = [
      "run", "story-diff", "--", "init", projectDir,
      "--work", "测试作品", "--scope", "episode"
    ];
    await execa("npm", args, { cwd: process.cwd() });
    const rejected = await execa("npm", args, { cwd: process.cwd(), reject: false });
    expect(rejected.exitCode).not.toBe(0);
    expect(rejected.stderr).toContain("already initialized");

    const forced = await execa("npm", [...args, "--force"], { cwd: process.cwd() });
    expect(forced.exitCode).toBe(0);
  }, 30_000);

  it("estimates story-driven duration and reports the next action plus artifact drift", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-cli-duration-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "全季"
    });
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      {
        version: 1,
        generatedAt: "2026-12-20T00:00:00.000Z",
        sources: Array.from({ length: 12 }, (_, index) => ({
          id: `src_ep${index + 1}`,
          kind: "anime_video",
          relativePath: `sources/anime/ep${String(index + 1).padStart(2, "0")}.mp4`,
          sizeBytes: 3,
          sha256: "a".repeat(64),
          metadata: {}
        })),
        gaps: []
      },
      SourceManifestSchema
    );

    const estimated = await execa(
      "npm",
      ["run", "--silent", "story-diff", "--", "estimate-duration", projectDir],
      { cwd: process.cwd() }
    );
    expect(estimated.stdout).toContain("\"expectedSeconds\": 900");
    expect(estimated.stdout).toContain("\"basis\": \"anime-episodes\"");

    const next = await execa(
      "npm",
      ["run", "--silent", "story-diff", "--", "next", projectDir],
      { cwd: process.cwd() }
    );
    expect(next.stdout).toContain("Next: run the intake workflow");

    const clean = await execa(
      "npm",
      ["run", "--silent", "story-diff", "--", "diff", projectDir],
      { cwd: process.cwd() }
    );
    expect(clean.stdout).toContain("No recorded artifacts have changed.");

    const projectPath = path.join(projectDir, "project.json");
    const project = JSON.parse(await readFile(projectPath, "utf8")) as {
      workTitle: string;
    };
    project.workTitle = "改名后的作品";
    await writeFile(projectPath, JSON.stringify(project), "utf8");
    const drifted = await execa(
      "npm",
      ["run", "--silent", "story-diff", "--", "diff", projectDir],
      { cwd: process.cwd() }
    );
    expect(drifted.stdout).toContain("project.json");
    expect(drifted.stdout).toContain("stage init, changed");
    expect(drifted.stdout).toContain("Affected stages: init -> intake");
  }, 45_000);
});

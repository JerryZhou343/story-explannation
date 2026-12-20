import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { execa } from "execa";

describe("cli", () => {
  it("prints help", async () => {
    const result = await execa("npm", ["run", "story-diff", "--", "--help"], { cwd: process.cwd() });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("init <projectDir>");
    expect(result.stdout).toContain("build-assets <projectDir>");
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
  });
});

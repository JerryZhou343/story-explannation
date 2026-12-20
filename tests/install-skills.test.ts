import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installSkills } from "../packages/cli/src/install-skills";

describe("installSkills", () => {
  it("links skill directories and records the repository root", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "story-diff-repo-"));
    const codexHome = await mkdtemp(path.join(tmpdir(), "story-diff-codex-"));
    const configDir = await mkdtemp(path.join(tmpdir(), "story-diff-config-"));
    const skillDir = path.join(root, "skills/demo-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: demo-skill\ndescription: demo\n---\n", "utf8");

    const installed = await installSkills({ repoRoot: root, codexHome, configDir });
    expect(installed).toEqual(["demo-skill"]);
    const config = JSON.parse(await readFile(path.join(configDir, "config.json"), "utf8"));
    expect(config.repoRoot).toBe(root);
  });

  it("does not overwrite a non-symlink destination", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "story-diff-repo-"));
    const codexHome = await mkdtemp(path.join(tmpdir(), "story-diff-codex-"));
    const configDir = await mkdtemp(path.join(tmpdir(), "story-diff-config-"));
    const source = path.join(root, "skills/demo-skill");
    const target = path.join(codexHome, "skills/demo-skill");
    await mkdir(source, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(path.join(source, "SKILL.md"), "---\nname: demo-skill\ndescription: demo\n---\n", "utf8");

    await expect(installSkills({ repoRoot: root, codexHome, configDir, force: true }))
      .rejects.toThrow("Refusing to replace non-symlink");
  });
});

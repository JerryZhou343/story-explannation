import { lstat, mkdir, readdir, realpath, symlink, unlink } from "node:fs/promises";
import path from "node:path";
import { writeJsonAtomic } from "@story-diff/core";
import { z } from "zod";

export async function installSkills(input: {
  repoRoot: string;
  codexHome: string;
  configDir: string;
  force?: boolean;
}): Promise<string[]> {
  const repoRoot = path.resolve(input.repoRoot);
  const skillsRoot = path.join(repoRoot, "skills");
  const targetRoot = path.join(path.resolve(input.codexHome), "skills");
  await mkdir(targetRoot, { recursive: true });

  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const installed: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sourceDir = path.join(skillsRoot, entry.name);
    try {
      await lstat(path.join(sourceDir, "SKILL.md"));
    } catch {
      continue;
    }
    const target = path.join(targetRoot, entry.name);
    let targetExists = true;
    try {
      await lstat(target);
    } catch {
      targetExists = false;
    }

    if (targetExists) {
      const targetStat = await lstat(target);
      if (!targetStat.isSymbolicLink()) {
        throw new Error(`Refusing to replace non-symlink: ${target}`);
      }
      const resolvedTarget = await realpath(target);
      const resolvedSource = await realpath(sourceDir);
      if (resolvedTarget !== resolvedSource) {
        if (!input.force) throw new Error(`Skill already linked elsewhere: ${target}`);
        await unlink(target);
        await symlink(sourceDir, target, "dir");
      }
    } else {
      await symlink(sourceDir, target, "dir");
    }
    installed.push(entry.name);
  }

  await mkdir(path.resolve(input.configDir), { recursive: true });
  await writeJsonAtomic(
    path.join(path.resolve(input.configDir), "config.json"),
    { version: 1, repoRoot },
    z.object({ version: z.literal(1), repoRoot: z.string().min(1) }).strict()
  );
  return installed.sort();
}

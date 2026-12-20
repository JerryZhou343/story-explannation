import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { z } from "zod";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  TimelineSchema,
  VoiceTimingSchema,
  readJsonFile,
  validateTimelineAssetIntegrity,
  writeJsonAtomic
} from "@story-diff/core";
import type { VoiceTiming } from "@story-diff/core";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const TEMPLATE_ROOT = path.join(REPO_ROOT, "templates/remotion");
const REMOTION_ENTRY_POINT = path.join(TEMPLATE_ROOT, "src/index.ts");
const VISUAL_ASSET_KINDS = new Set(["original_clip", "manga_panel", "ai_visual"]);

const PublicPathMapSchema = z.record(z.string().min(1), z.string().min(1));

export const RenderPropsSchema = z.object({
  timeline: TimelineSchema,
  assetPublicPaths: PublicPathMapSchema,
  assetSourceLabels: PublicPathMapSchema,
  audioPublicPaths: PublicPathMapSchema,
  coverTitle: z.string().min(1)
}).strict();

export type RenderProps = z.infer<typeof RenderPropsSchema>;

export type RenderRunner = (
  command: string,
  args: string[]
) => Promise<{ stdout: string; stderr: string }>;

function resolveInsideProject(root: string, relativePath: string): string {
  const resolved = path.resolve(root, relativePath);
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Source path must stay inside project directory: ${relativePath}`);
  }
  return resolved;
}

function safeFileStem(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (!sanitized || sanitized === "." || sanitized === "..") return "item";
  return sanitized;
}

function uniquePublicName(base: string, extension: string, used: Set<string>): string {
  let candidate = `${base}${extension}`;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${suffix}${extension}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function sourceLabelForAsset(
  asset: z.infer<typeof AssetManifestSchema>["assets"][number]
): string {
  const locator = asset.provenance.locator;
  if (asset.provenance.aiGenerated) {
    const attribution = asset.provenance.attribution?.trim();
    if (!attribution) return "AI 示意";
    return /(?:\bAI\b|人工智能)/i.test(attribution)
      ? attribution
      : `AI 示意 · ${attribution}`;
  }
  if (locator?.type === "time") {
    return `${locator.sourceId} ${locator.startSeconds ?? 0}–${locator.endSeconds ?? 0}s`;
  }
  if (locator?.type === "page") {
    return `${locator.sourceId} p.${locator.page ?? "?"}`;
  }
  if (locator?.type === "chapter") {
    return `${locator.sourceId} · ${locator.chapter ?? "章节"}`;
  }
  if (locator?.type === "url" && locator.url) {
    return locator.url;
  }
  if (asset.provenance.sourceId) {
    return asset.provenance.sourceId;
  }
  return locator?.sourceId ?? "";
}

async function readCoverTitle(root: string): Promise<string> {
  const fallback = "动画 · 漫画 · 小说 差异解说";
  try {
    const release = JSON.parse(
      await readFile(path.join(root, "creative/release.json"), "utf8")
    ) as { titles?: unknown };
    if (
      Array.isArray(release.titles) &&
      typeof release.titles[0] === "string" &&
      release.titles[0].trim().length > 0
    ) {
      return release.titles[0].trim();
    }
  } catch {
    // Release metadata is optional before the render stage.
  }
  return fallback;
}

async function readVoiceTimingIfPresent(root: string): Promise<VoiceTiming | undefined> {
  const filePath = path.join(root, "assets/voice-timing.json");
  try {
    return await readJsonFile(filePath, VoiceTimingSchema);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return undefined;
    }
    throw error;
  }
}

async function runWithLog(input: {
  runner: RenderRunner;
  command: string;
  args: string[];
  logPath: string;
}): Promise<void> {
  await mkdir(path.dirname(input.logPath), { recursive: true });
  const commandLine = `${input.command} ${input.args.join(" ")}`;
  try {
    const result = await input.runner(input.command, input.args);
    const lines = [
      `command: ${commandLine}`,
      result.stdout.trimEnd(),
      result.stderr.trimEnd()
    ].filter((line) => line.length > 0);
    await writeFile(input.logPath, `${lines.join("\n")}\n`, "utf8");
  } catch (error) {
    const details = [
      `command: ${commandLine}`,
      error instanceof Error ? error.message : String(error)
    ];
    if (typeof error === "object" && error !== null) {
      const streamError = error as { stdout?: unknown; stderr?: unknown };
      if (typeof streamError.stdout === "string" && streamError.stdout.length > 0) {
        details.push(streamError.stdout.trimEnd());
      }
      if (typeof streamError.stderr === "string" && streamError.stderr.length > 0) {
        details.push(streamError.stderr.trimEnd());
      }
    }
    await writeFile(input.logPath, `${details.join("\n")}\n`, "utf8");
    throw error;
  }
}

export async function prepareRenderProps(projectDir: string): Promise<RenderProps> {
  const root = path.resolve(projectDir);
  const timeline = await readJsonFile(path.join(root, "render/timeline.json"), TimelineSchema);
  const assets = await readJsonFile(
    path.join(root, "assets/asset-manifest.json"),
    AssetManifestSchema
  );
  const voiceTiming = await readVoiceTimingIfPresent(root);
  const integrityIssues = await validateTimelineAssetIntegrity({
    projectDir: root,
    timeline,
    assets,
    voiceTiming
  });
  const integrityErrors = integrityIssues.filter(
    (issue) => issue.severity === "error"
  );
  if (integrityErrors.length > 0) {
    throw new Error(
      `Render props blocked: ${integrityErrors.map((issue) => `${issue.code}: ${issue.message}`).join("; ")}`
    );
  }
  const publicDir = path.join(root, "render/public");
  await mkdir(publicDir, { recursive: true });

  const assetPublicPaths: Record<string, string> = {};
  const assetSourceLabels: Record<string, string> = {};
  const audioPublicPaths: Record<string, string> = {};
  const usedPublicNames = new Set<string>();

  for (const asset of assets.assets.filter((item) => VISUAL_ASSET_KINDS.has(item.kind))) {
    const sourcePath = resolveInsideProject(root, asset.path);
    const publicName = uniquePublicName(
      safeFileStem(asset.id),
      path.extname(asset.path),
      usedPublicNames
    );
    await copyFile(sourcePath, path.join(publicDir, publicName));
    assetPublicPaths[asset.id] = publicName;
  }

  for (const asset of assets.assets) {
    const label = sourceLabelForAsset(asset);
    if (label) assetSourceLabels[asset.id] = label;
  }

  for (let index = 0; index < timeline.audio.length; index += 1) {
    const track = timeline.audio[index]!;
    const sourcePath = resolveInsideProject(root, track.path);
    const publicName = uniquePublicName(
      `audio_${String(index + 1).padStart(3, "0")}_${safeFileStem(track.id)}`,
      path.extname(track.path),
      usedPublicNames
    );
    await copyFile(sourcePath, path.join(publicDir, publicName));
    audioPublicPaths[track.id] = publicName;
  }

  const props = RenderPropsSchema.parse({
    timeline,
    assetPublicPaths,
    assetSourceLabels,
    audioPublicPaths,
    coverTitle: await readCoverTitle(root)
  });
  await writeJsonAtomic(path.join(root, "render/props.json"), props, RenderPropsSchema);
  return props;
}

export async function renderVideo(input: {
  projectDir: string;
  runner?: RenderRunner;
}): Promise<void> {
  const root = path.resolve(input.projectDir);
  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  const runner: RenderRunner = input.runner ??
    ((command, args) => execa(command, args, { cwd: TEMPLATE_ROOT }));
  const output = path.join(root, "render/final.mp4");
  await mkdir(path.dirname(output), { recursive: true });
  const args = [
    "remotion",
    "render",
    REMOTION_ENTRY_POINT,
    config.render.compositionId,
    output,
    `--props=${path.join(root, "render/props.json")}`,
    `--public-dir=${path.join(root, "render/public")}`,
    `--codec=${config.render.codec}`,
    "--audio-codec=aac",
    `--crf=${config.render.crf}`,
    "--overwrite"
  ];
  await runWithLog({
    runner,
    command: "npx",
    args,
    logPath: path.join(root, "render/render.log")
  });
}

export async function renderCover(input: {
  projectDir: string;
  runner?: RenderRunner;
}): Promise<void> {
  const root = path.resolve(input.projectDir);
  const runner: RenderRunner = input.runner ??
    ((command, args) => execa(command, args, { cwd: TEMPLATE_ROOT }));
  const output = path.join(root, "render/cover.png");
  await mkdir(path.dirname(output), { recursive: true });
  const args = [
    "remotion",
    "still",
    REMOTION_ENTRY_POINT,
    "StoryDiffCover",
    output,
    `--props=${path.join(root, "render/props.json")}`,
    `--public-dir=${path.join(root, "render/public")}`,
    "--overwrite"
  ];
  await runWithLog({
    runner,
    command: "npx",
    args,
    logPath: path.join(root, "render/cover.log")
  });
}

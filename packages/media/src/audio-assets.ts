import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  LicenseInfoSchema,
  readJsonFile,
  sha256File,
  validateAudioLicenses,
  writeJsonAtomic,
  type AssetManifest
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function assertSafeFileComponent(value: string, label: string): void {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\")
  ) {
    throw new Error(`${label} must be a single safe file-name component`);
  }
}

export async function downloadAudio(input: {
  url: string;
  outputPath: string;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
}): Promise<{ bytes: number }> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url);
  } catch {
    throw new Error(`Invalid audio source URL: ${input.url}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported audio URL protocol: ${parsedUrl.protocol}`);
  }
  const response = await (input.fetchImpl ?? fetch)(parsedUrl.toString());
  if (!response.ok) throw new Error(`Audio download failed: ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const maxBytes = input.maxBytes ?? 20 * 1024 * 1024;
  if (buffer.length > maxBytes) throw new Error("Audio file exceeds size limit");
  await mkdir(path.dirname(input.outputPath), { recursive: true });
  const tempPath = `${input.outputPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, buffer);
    await rename(tempPath, input.outputPath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
  return { bytes: buffer.length };
}

export async function addAudioAsset(projectDir: string, input: {
  shotId?: string | null;
  name?: string;
  audioPlacement?: {
    startBeatId: string;
    endBeatId: string;
    volume?: number;
    fadeInSeconds?: number;
    fadeOutSeconds?: number;
    duckUnderVoice?: boolean;
    mood?: string;
  };
  url: string;
  title: string;
  author: string;
  licenseId: string;
  attributionText: string;
  extension: string;
  fetchImpl?: typeof fetch;
}): Promise<AssetManifest> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  if (!config.research.allowNetwork) {
    throw new Error("Audio network download is disabled by config.research.allowNetwork");
  }

  const manifestPath = path.join(root, "assets/asset-manifest.json");
  let manifest: AssetManifest = { version: 1, assets: [], missing: [] };
  try {
    manifest = await readJsonFile(manifestPath, AssetManifestSchema);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }

  const fileStem = input.name ?? input.shotId;
  if (!fileStem) {
    throw new Error("Audio asset requires either a shotId or a name");
  }
  assertSafeFileComponent(fileStem, input.name ? "name" : "shotId");
  const extension = input.extension.startsWith(".")
    ? input.extension.slice(1)
    : input.extension;
  assertSafeFileComponent(extension, "extension");

  const audioDir = path.resolve(root, "assets/audio");
  const outputPath = path.resolve(audioDir, `${fileStem}.${extension}`);
  const relativeToAudio = path.relative(audioDir, outputPath);
  if (
    relativeToAudio.length === 0 ||
    relativeToAudio === ".." ||
    relativeToAudio.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToAudio)
  ) {
    throw new Error("Audio output path must stay inside assets/audio");
  }
  const relativePath = path.relative(root, outputPath).split(path.sep).join("/");

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(input.url);
  } catch {
    throw new Error(`Invalid audio source URL: ${input.url}`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(`Unsupported audio URL protocol: ${parsedUrl.protocol}`);
  }
  const sourceUrl = parsedUrl.toString();
  if (!config.research.allowedAudioLicenses.includes(input.licenseId)) {
    throw new Error(`Audio license ${input.licenseId} is not allowed`);
  }
  if (input.licenseId.startsWith("CC-BY") && input.attributionText.trim().length === 0) {
    throw new Error(`CC-BY audio ${fileStem} requires attribution`);
  }
  const audioPlacement = input.audioPlacement
    ? {
        ...input.audioPlacement,
        volume: input.audioPlacement.volume ?? (
          input.audioPlacement.duckUnderVoice
            ? config.audio.backgroundMusicDuckedVolume
            : config.audio.backgroundMusicVolume
        )
      }
    : undefined;

  const license = LicenseInfoSchema.parse({
    licenseId: input.licenseId,
    title: input.title,
    author: input.author,
    sourceUrl,
    attributionText: input.attributionText,
    obtainedAt: new Date().toISOString()
  });
  const assetId = `asset_audio_${fileStem}`;
  const provisionalAsset = {
    id: assetId,
    shotId: audioPlacement ? null : input.shotId ?? null,
    kind: "audio" as const,
    path: relativePath,
    sha256: "0".repeat(64),
    provenance: {
      license,
      aiGenerated: false
    },
    ...(audioPlacement ? { audioPlacement } : {})
  };
  const provisional = AssetManifestSchema.parse({
    ...manifest,
    assets: [
      ...manifest.assets.filter((item) => item.id !== assetId),
      provisionalAsset
    ]
  });
  const issues = validateAudioLicenses(provisional, config)
    .filter((issue) => issue.severity === "error");
  if (issues.length > 0) {
    throw new Error(issues.map((issue) => issue.message).join("\n"));
  }

  try {
    await downloadAudio({
      url: sourceUrl,
      outputPath,
      fetchImpl: input.fetchImpl
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const warning = {
      shotId: fileStem,
      reason: `音频下载失败: ${message}`,
      severity: "warning" as const
    };
    const nextMissing = [
      ...manifest.missing.filter(
        (item) => !(item.shotId === fileStem && item.severity === "warning")
      ),
      warning
    ];
    const failed = AssetManifestSchema.parse({
      ...manifest,
      missing: nextMissing
    });
    await writeJsonAtomic(manifestPath, failed, AssetManifestSchema);
    throw new Error(`Audio download failed for ${fileStem}; recorded warning gap: ${message}`);
  }
  const media = await probeMedia(outputPath).catch(() => null);
  const asset = {
    ...provisionalAsset,
    sha256: await sha256File(outputPath),
    ...(media && media.durationSeconds > 0
      ? { durationSeconds: Number(media.durationSeconds.toFixed(3)) }
      : {})
  };
  const next = AssetManifestSchema.parse({
    ...manifest,
    assets: [
      ...manifest.assets.filter((item) => item.id !== assetId),
      asset
    ],
    missing: manifest.missing.filter(
      (item) => !(item.shotId === fileStem && item.severity === "warning")
    )
  });
  await writeJsonAtomic(manifestPath, next, AssetManifestSchema);
  return next;
}

import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { z } from "zod";
import {
  VoiceTimingSchema,
  sha256File,
  writeJsonAtomic,
  type EffectiveConfig,
  type Script,
  type VoiceTiming
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

const VoiceRequestSchema = z.object({
  version: z.literal(1),
  repoPath: z.string().nullable(),
  modelVersion: z.enum(["v1", "v2"]),
  modelDir: z.string().nullable(),
  cfgPath: z.string().nullable(),
  referenceAudio: z.string().nullable(),
  device: z.string().min(1),
  speed: z.number().min(0.5).max(2),
  outputDir: z.string().min(1),
  segments: z.array(z.object({
    id: z.string().min(1),
    text: z.string().min(1)
  }).strict()).min(1)
}).strict();

const VoiceResponseSchema = z.object({
  version: z.literal(1),
  segments: z.array(z.object({
    id: z.string(),
    path: z.string(),
    status: z.enum(["ok", "failed"]),
    error: z.string().nullable()
  }).strict())
}).strict();

function resolveFromProject(projectDir: string, value: string | null): string | null {
  return value === null ? null : path.resolve(projectDir, value);
}

function roundSeconds(value: number): number {
  return Number(value.toFixed(3));
}

function isInside(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function relativeProjectPath(root: string, candidate: string): string | null {
  const absolute = path.resolve(root, candidate);
  const relative = path.relative(root, absolute);
  if (
    relative.length === 0 ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return null;
  }
  return relative.split(path.sep).join("/");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function synthesizeVoiceover(input: {
  projectDir: string;
  script: Script;
  config: EffectiveConfig;
  runnerPath?: string;
}): Promise<VoiceTiming> {
  const root = path.resolve(input.projectDir);
  const outputDir = path.join(root, "assets/voice");
  await mkdir(outputDir, { recursive: true });
  const beats = [...input.script.beats].sort((left, right) => left.order - right.order);
  const requestPath = path.join(outputDir, "request.json");
  const responsePath = path.join(outputDir, "response.json");
  const request = VoiceRequestSchema.parse({
    version: 1,
    repoPath: resolveFromProject(root, input.config.voice.repoPath),
    modelVersion: input.config.voice.modelVersion,
    modelDir: resolveFromProject(root, input.config.voice.modelDir),
    cfgPath: resolveFromProject(root, input.config.voice.cfgPath),
    referenceAudio: resolveFromProject(root, input.config.voice.referenceAudio),
    device: input.config.voice.device,
    speed: input.config.voice.speed,
    outputDir,
    segments: beats.map((beat) => ({ id: beat.id, text: beat.text }))
  });
  await writeJsonAtomic(requestPath, request, VoiceRequestSchema);
  await rm(responsePath, { force: true });

  const runnerPath = input.runnerPath ?? path.join(REPO_ROOT, "adapters/indextts/runner.py");
  await execa(input.config.voice.pythonPath, [
    runnerPath, "--request", requestPath, "--response", responsePath
  ]);
  const response = VoiceResponseSchema.parse(
    JSON.parse(await readFile(responsePath, "utf8"))
  );
  const responseById = new Map(response.segments.map((segment) => [segment.id, segment]));
  const segments: VoiceTiming["segments"] = [];
  let cursor = 0;

  const pushFailure = (beat: Script["beats"][number], segmentPath: string, error: string) => {
    const startSeconds = roundSeconds(cursor);
    const endSeconds = roundSeconds(startSeconds + 0.001);
    segments.push({
      id: `voice_${beat.id}`,
      beatId: beat.id,
      text: beat.text,
      path: segmentPath,
      startSeconds,
      endSeconds,
      durationSeconds: roundSeconds(endSeconds - startSeconds),
      status: "failed",
      error
    });
  };

  for (const beat of beats) {
    const result = responseById.get(beat.id);
    const fallbackPath = `assets/voice/missing-${beat.id}.wav`;
    if (!result) {
      pushFailure(beat, fallbackPath, "IndexTTS did not return a result");
      continue;
    }
    const relativePath = result.path ? relativeProjectPath(root, result.path) : null;
    if (result.status !== "ok") {
      pushFailure(
        beat,
        relativePath ?? fallbackPath,
        result.error ?? "IndexTTS synthesis failed"
      );
      continue;
    }
    const absolutePath = result.path ? path.resolve(root, result.path) : null;
    if (!absolutePath || !isInside(outputDir, absolutePath)) {
      pushFailure(beat, fallbackPath, "IndexTTS output path escapes assets/voice");
      continue;
    }
    try {
      const metadata = await probeMedia(absolutePath);
      const sha256 = await sha256File(absolutePath);
      const durationSeconds = roundSeconds(metadata.durationSeconds);
      if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
        pushFailure(beat, relativePath ?? fallbackPath, "IndexTTS produced audio with no duration");
        continue;
      }
      const startSeconds = roundSeconds(cursor);
      const endSeconds = roundSeconds(startSeconds + durationSeconds);
      segments.push({
        id: `voice_${beat.id}`,
        beatId: beat.id,
        text: beat.text,
        path: relativePath ?? fallbackPath,
        sha256,
        startSeconds,
        endSeconds,
        durationSeconds: roundSeconds(endSeconds - startSeconds),
        status: "ok"
      });
      cursor = endSeconds;
    } catch (error) {
      pushFailure(beat, relativePath ?? fallbackPath, errorMessage(error));
    }
  }

  const timing = VoiceTimingSchema.parse({
    version: 1,
    provider: "indextts",
    segments,
    totalDurationSeconds: roundSeconds(cursor)
  });
  await writeJsonAtomic(
    path.join(root, "assets/voice-timing.json"),
    timing,
    VoiceTimingSchema
  );
  return timing;
}

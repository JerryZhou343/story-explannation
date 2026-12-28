import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { z } from "zod";
import {
  VoiceAuditionSchema,
  VoiceTimingSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type EffectiveConfig,
  type Script,
  type VoiceAudition,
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

function sha256Text(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function computeVoiceFingerprint(
  projectDir: string,
  config: EffectiveConfig
): Promise<string> {
  const root = path.resolve(projectDir);
  const referencePath = resolveFromProject(root, config.voice.referenceAudio);
  let referenceSha256: string | null = null;
  if (referencePath) {
    referenceSha256 = await sha256File(referencePath).catch(() => null);
  }
  return sha256Text(JSON.stringify({
    provider: config.voice.provider,
    modelVersion: config.voice.modelVersion,
    modelDir: config.voice.modelDir,
    cfgPath: config.voice.cfgPath,
    referenceAudio: config.voice.referenceAudio,
    referenceSha256,
    device: config.voice.device,
    speed: config.voice.speed,
    profile: config.voice.profile
  }));
}

async function runIndexTts(input: {
  root: string;
  config: EffectiveConfig;
  segments: Array<{ id: string; text: string }>;
  outputDir: string;
  runnerPath?: string;
}): Promise<z.infer<typeof VoiceResponseSchema>> {
  await mkdir(input.outputDir, { recursive: true });
  const requestPath = path.join(input.outputDir, "request.json");
  const responsePath = path.join(input.outputDir, "response.json");
  const request = VoiceRequestSchema.parse({
    version: 1,
    repoPath: resolveFromProject(input.root, input.config.voice.repoPath),
    modelVersion: input.config.voice.modelVersion,
    modelDir: resolveFromProject(input.root, input.config.voice.modelDir),
    cfgPath: resolveFromProject(input.root, input.config.voice.cfgPath),
    referenceAudio: resolveFromProject(input.root, input.config.voice.referenceAudio),
    device: input.config.voice.device,
    speed: input.config.voice.speed,
    outputDir: input.outputDir,
    segments: input.segments
  });
  await writeJsonAtomic(requestPath, request, VoiceRequestSchema);
  await rm(responsePath, { force: true });

  const runnerPath = input.runnerPath ?? path.join(REPO_ROOT, "adapters/indextts/runner.py");
  await execa(input.config.voice.pythonPath, [
    runnerPath, "--request", requestPath, "--response", responsePath
  ]);
  return VoiceResponseSchema.parse(
    JSON.parse(await readFile(responsePath, "utf8"))
  );
}

async function validateAudioFile(
  root: string,
  outputDir: string,
  candidatePath: string
): Promise<{ relativePath: string; sha256: string; durationSeconds: number }> {
  const absolutePath = path.resolve(root, candidatePath);
  if (!isInside(outputDir, absolutePath)) {
    throw new Error("IndexTTS output path escapes the configured output directory");
  }
  const relativePath = relativeProjectPath(root, absolutePath);
  if (!relativePath) {
    throw new Error("IndexTTS output path escapes the project directory");
  }
  const metadata = await probeMedia(absolutePath);
  const sha256 = await sha256File(absolutePath);
  const durationSeconds = roundSeconds(metadata.durationSeconds);
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("IndexTTS produced audio with no duration");
  }
  return { relativePath, sha256, durationSeconds };
}

function selectAuditionBeats(script: Script): Script["beats"] {
  const ordered = [...script.beats].sort((left, right) => left.order - right.order);
  if (ordered.length <= 3) return ordered;
  const middleIndex = Math.floor(ordered.length / 2);
  const middle = [...ordered].sort((left, right) => {
    const leftMiddleDistance = Math.abs(ordered.indexOf(left) - middleIndex);
    const rightMiddleDistance = Math.abs(ordered.indexOf(right) - middleIndex);
    if (leftMiddleDistance !== rightMiddleDistance) {
      return leftMiddleDistance - rightMiddleDistance;
    }
    return right.text.length - left.text.length;
  })[0]!;
  return [ordered[0]!, middle, ordered.at(-1)!];
}

export async function createVoiceAudition(input: {
  projectDir: string;
  script: Script;
  config: EffectiveConfig;
  runnerPath?: string;
}): Promise<VoiceAudition> {
  const root = path.resolve(input.projectDir);
  const auditionDir = path.join(root, "assets/voice/audition");
  await mkdir(auditionDir, { recursive: true });
  const beats = selectAuditionBeats(input.script);
  const requestSegments = beats.map((beat, index) => ({
    id: `audition_${String(index + 1).padStart(2, "0")}`,
    text: beat.text
  }));
  const response = await runIndexTts({
    root,
    config: input.config,
    segments: requestSegments,
    outputDir: auditionDir,
    runnerPath: input.runnerPath
  });
  const responseById = new Map(response.segments.map((segment) => [segment.id, segment]));
  const segments: VoiceAudition["segments"] = [];
  const failures: string[] = [];

  for (let index = 0; index < beats.length; index += 1) {
    const beat = beats[index]!;
    const requestId = requestSegments[index]!.id;
    const result = responseById.get(requestId);
    if (!result || result.status !== "ok" || !result.path) {
      failures.push(`${beat.id}: ${result?.error ?? "IndexTTS did not return a result"}`);
      continue;
    }
    try {
      const validated = await validateAudioFile(root, auditionDir, result.path);
      segments.push({
        id: requestId,
        beatId: beat.id,
        text: beat.text,
        path: validated.relativePath,
        sha256: validated.sha256,
        durationSeconds: validated.durationSeconds
      });
    } catch (error) {
      failures.push(`${beat.id}: ${errorMessage(error)}`);
    }
  }
  if (failures.length > 0 || segments.length === 0) {
    throw new Error(`Voice audition synthesis failed: ${failures.join("; ")}`);
  }

  const audition = VoiceAuditionSchema.parse({
    version: 1,
    provider: "indextts",
    voiceFingerprint: await computeVoiceFingerprint(root, input.config),
    profile: input.config.voice.profile,
    status: "pending",
    createdAt: new Date().toISOString(),
    approvedAt: null,
    segments
  });
  await writeJsonAtomic(
    path.join(root, "assets/voice/audition.json"),
    audition,
    VoiceAuditionSchema
  );
  return audition;
}

export async function approveVoiceAudition(projectDir: string): Promise<VoiceAudition> {
  const root = path.resolve(projectDir);
  const audition = await readJsonFile(
    path.join(root, "assets/voice/audition.json"),
    VoiceAuditionSchema
  );
  for (const segment of audition.segments) {
    const absolutePath = path.resolve(root, segment.path);
    const info = await stat(absolutePath).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`Voice audition sample is missing: ${segment.path}`);
    }
    if (await sha256File(absolutePath) !== segment.sha256) {
      throw new Error(`Voice audition sample changed after generation: ${segment.path}`);
    }
  }
  const approved = VoiceAuditionSchema.parse({
    ...audition,
    status: "approved",
    approvedAt: new Date().toISOString()
  });
  await writeJsonAtomic(
    path.join(root, "assets/voice/audition.json"),
    approved,
    VoiceAuditionSchema
  );
  return approved;
}

async function assertVoiceAuditionApproved(
  root: string,
  config: EffectiveConfig
): Promise<void> {
  let audition: VoiceAudition;
  try {
    audition = await readJsonFile(
      path.join(root, "assets/voice/audition.json"),
      VoiceAuditionSchema
    );
  } catch {
    throw new Error(
      "Voice audition is required: run voice-audition, listen to the samples, then voice-audition --approve"
    );
  }
  if (audition.status !== "approved") {
    throw new Error(
      `Voice audition is ${audition.status}; run voice-audition --approve after user confirmation`
    );
  }
  const fingerprint = await computeVoiceFingerprint(root, config);
  if (audition.voiceFingerprint !== fingerprint) {
    throw new Error(
      "Voice configuration changed since audition approval; regenerate and approve a new audition"
    );
  }
  for (const segment of audition.segments) {
    const absolutePath = path.resolve(root, segment.path);
    const info = await stat(absolutePath).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`Approved voice audition sample is missing: ${segment.path}`);
    }
  }
}

async function readExistingTiming(root: string): Promise<VoiceTiming | null> {
  try {
    return await readJsonFile(
      path.join(root, "assets/voice-timing.json"),
      VoiceTimingSchema
    );
  } catch {
    return null;
  }
}

export async function synthesizeVoiceover(input: {
  projectDir: string;
  script: Script;
  config: EffectiveConfig;
  runnerPath?: string;
  skipAudition?: boolean;
  force?: boolean;
}): Promise<VoiceTiming> {
  const root = path.resolve(input.projectDir);
  const outputDir = path.join(root, "assets/voice");
  await mkdir(outputDir, { recursive: true });
  const voiceFingerprint = await computeVoiceFingerprint(root, input.config);
  if (input.config.voice.auditionRequired && !input.skipAudition) {
    await assertVoiceAuditionApproved(root, input.config);
  }

  const beats = [...input.script.beats].sort((left, right) => left.order - right.order);
  const existing = input.force ? null : await readExistingTiming(root);
  const existingByBeat = new Map(
    (existing?.segments ?? []).map((segment) => [segment.beatId, segment])
  );
  type PreparedSegment = {
    beat: Script["beats"][number];
    inputHash: string;
    reused?: VoiceTiming["segments"][number];
    result?: z.infer<typeof VoiceResponseSchema>["segments"][number];
  };
  const prepared: PreparedSegment[] = [];
  const toSynthesize: PreparedSegment[] = [];

  for (const beat of beats) {
    const inputHash = sha256Text(`${voiceFingerprint}\n${beat.text}`);
    const candidate = existingByBeat.get(beat.id);
    let canReuse = false;
    if (
      candidate &&
      candidate.status === "ok" &&
      candidate.text === beat.text &&
      candidate.inputHash === inputHash &&
      candidate.voiceFingerprint === voiceFingerprint &&
      candidate.sha256
    ) {
      const absolutePath = path.resolve(root, candidate.path);
      if (isInside(outputDir, absolutePath)) {
        const info = await stat(absolutePath).catch(() => null);
        if (
          info?.isFile() &&
          await sha256File(absolutePath).catch(() => null) === candidate.sha256
        ) {
          canReuse = true;
        }
      }
    }
    const segment = { beat, inputHash, ...(canReuse ? { reused: candidate! } : {}) };
    prepared.push(segment);
    if (!canReuse) toSynthesize.push(segment);
  }

  if (toSynthesize.length > 0) {
    const response = await runIndexTts({
      root,
      config: input.config,
      segments: toSynthesize.map((item) => ({ id: item.beat.id, text: item.beat.text })),
      outputDir,
      runnerPath: input.runnerPath
    });
    const responseById = new Map(response.segments.map((segment) => [segment.id, segment]));
    for (const item of toSynthesize) {
      item.result = responseById.get(item.beat.id);
    }
  }

  const segments: VoiceTiming["segments"] = [];
  let cursor = 0;
  for (const item of prepared) {
    const beat = item.beat;
    if (item.reused) {
      const startSeconds = roundSeconds(cursor);
      const endSeconds = roundSeconds(startSeconds + item.reused.durationSeconds);
      segments.push({
        ...item.reused,
        startSeconds,
        endSeconds
      });
      cursor = endSeconds;
      continue;
    }

    const result = item.result;
    const fallbackPath = `assets/voice/missing-${beat.id}.wav`;
    const pushFailure = (segmentPath: string, error: string) => {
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
        error,
        inputHash: item.inputHash,
        voiceFingerprint
      });
    };

    if (!result) {
      pushFailure(fallbackPath, "IndexTTS did not return a result");
      continue;
    }
    if (result.status !== "ok" || !result.path) {
      pushFailure(
        relativeProjectPath(root, result.path) ?? fallbackPath,
        result.error ?? "IndexTTS synthesis failed"
      );
      continue;
    }
    try {
      const validated = await validateAudioFile(root, outputDir, result.path);
      const startSeconds = roundSeconds(cursor);
      const endSeconds = roundSeconds(startSeconds + validated.durationSeconds);
      segments.push({
        id: `voice_${beat.id}`,
        beatId: beat.id,
        text: beat.text,
        path: validated.relativePath,
        sha256: validated.sha256,
        startSeconds,
        endSeconds,
        durationSeconds: roundSeconds(endSeconds - startSeconds),
        status: "ok",
        inputHash: item.inputHash,
        voiceFingerprint
      });
      cursor = endSeconds;
    } catch (error) {
      pushFailure(
        relativeProjectPath(root, result.path) ?? fallbackPath,
        errorMessage(error)
      );
    }
  }

  const timing = VoiceTimingSchema.parse({
    version: 1,
    provider: "indextts",
    segments,
    totalDurationSeconds: roundSeconds(cursor),
    voiceFingerprint
  });
  await writeJsonAtomic(
    path.join(root, "assets/voice-timing.json"),
    timing,
    VoiceTimingSchema
  );
  return timing;
}

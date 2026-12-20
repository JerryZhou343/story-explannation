import { mkdir } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";

export type ClipTranscriptSegment = {
  sourceId: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
};

export type ClipCandidateSeed = {
  sourceId: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
  score: number;
  explanationPoint: string;
  reason: string;
};

export type ClipCandidate = ClipCandidateSeed & {
  sceneBoundaries: number[];
  thumbnailPath: string;
};

export type ClipSourceInput = {
  id: string;
  inputPath: string;
  durationSeconds: number;
};

type CandidateOptions = {
  minSeconds: number;
  maxSeconds: number;
  limit: number;
};

function validateCandidateOptions(options: CandidateOptions): void {
  if (!Number.isFinite(options.minSeconds) || options.minSeconds <= 0) {
    throw new Error("Clip minSeconds must be a finite positive number");
  }
  if (!Number.isFinite(options.maxSeconds) || options.maxSeconds <= 0) {
    throw new Error("Clip maxSeconds must be a finite positive number");
  }
  if (options.maxSeconds < options.minSeconds) {
    throw new Error("Clip maxSeconds must be at least minSeconds");
  }
  if (!Number.isInteger(options.limit) || options.limit <= 0) {
    throw new Error("Clip limit must be a positive integer");
  }
}

function tokenize(text: string): string[] {
  const normalized = text.toLowerCase();
  const tokens = new Set<string>();
  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) tokens.add(word);
  for (const run of normalized.match(/[\p{Script=Han}]+/gu) ?? []) {
    if (run.length === 1) tokens.add(run);
    else for (let index = 0; index < run.length - 1; index += 1) tokens.add(run.slice(index, index + 2));
  }
  return [...tokens];
}

function collectClipCandidateSeeds(
  segments: ClipTranscriptSegment[],
  query: string,
  options: { minSeconds: number; maxSeconds: number }
): ClipCandidateSeed[] {
  const queryTokens = new Set(tokenize(query));
  const bySource = new Map<string, ClipTranscriptSegment[]>();
  for (const segment of segments) {
    if (!bySource.has(segment.sourceId)) bySource.set(segment.sourceId, []);
    bySource.get(segment.sourceId)!.push(segment);
  }

  const candidates: ClipCandidateSeed[] = [];
  for (const [sourceId, rawSegments] of bySource) {
    const sourceSegments = [...rawSegments].sort(
      (left, right) => left.startSeconds - right.startSeconds || left.endSeconds - right.endSeconds
    );
    for (let startIndex = 0; startIndex < sourceSegments.length; startIndex += 1) {
      const start = sourceSegments[startIndex]!;
      let endIndex = startIndex;
      while (endIndex < sourceSegments.length) {
        const end = sourceSegments[endIndex]!;
        const duration = end.endSeconds - start.startSeconds;
        if (duration > options.maxSeconds) break;
        if (duration >= options.minSeconds) {
          const text = sourceSegments.slice(startIndex, endIndex + 1).map((item) => item.text).join(" ");
          const matchedTokens = [...new Set(
            tokenize(text).filter((token) => queryTokens.has(token))
          )];
          if (matchedTokens.length > 0) {
            candidates.push({
              sourceId,
              startSeconds: start.startSeconds,
              endSeconds: end.endSeconds,
              text,
              score: matchedTokens.length / Math.max(queryTokens.size, 1),
              explanationPoint: query,
              reason: `关键词匹配: ${matchedTokens.join("、")}`
            });
          }
        }
        endIndex += 1;
      }
    }
  }

  return candidates.sort(
    (left, right) =>
      right.score - left.score ||
      left.startSeconds - right.startSeconds ||
      left.sourceId.localeCompare(right.sourceId) ||
      left.endSeconds - right.endSeconds
  );
}

export function findClipCandidates(
  segments: ClipTranscriptSegment[],
  query: string,
  options: CandidateOptions
): ClipCandidateSeed[] {
  validateCandidateOptions(options);
  return collectClipCandidateSeeds(segments, query, options).slice(0, options.limit);
}

function overlapRatio(left: { startSeconds: number; endSeconds: number }, right: { startSeconds: number; endSeconds: number }): number {
  const overlap = Math.max(0, Math.min(left.endSeconds, right.endSeconds) - Math.max(left.startSeconds, right.startSeconds));
  if (overlap <= 0) return 0;
  return overlap / Math.min(left.endSeconds - left.startSeconds, right.endSeconds - right.startSeconds);
}

function dedupeCandidates(seeds: ClipCandidateSeed[]): ClipCandidateSeed[] {
  const sorted = [...seeds].sort(
    (left, right) =>
      right.score - left.score ||
      left.startSeconds - right.startSeconds ||
      left.sourceId.localeCompare(right.sourceId) ||
      left.endSeconds - right.endSeconds
  );
  const kept: ClipCandidateSeed[] = [];
  for (const candidate of sorted) {
    if (!kept.some(
      (existing) =>
        existing.sourceId === candidate.sourceId &&
        overlapRatio(existing, candidate) > 0.5
    )) {
      kept.push(candidate);
    }
  }
  return kept;
}

function safePathSegment(value: string): string {
  const sanitized = value.replace(/[^\p{L}\p{N}._-]+/gu, "_");
  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error(`Invalid path segment: ${value}`);
  }
  return sanitized;
}

function formatTime(value: number): string {
  return String(Number(value.toFixed(3)));
}

export async function detectSceneBoundaries(inputPath: string, threshold = 0.3): Promise<number[]> {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error("Scene threshold must be between 0 and 1");
  }
  const result = await execa("ffmpeg", [
    "-hide_banner",
    "-nostats",
    "-i", inputPath,
    "-vf", `select='gt(scene,${threshold})',showinfo`,
    "-an",
    "-f", "null",
    "-"
  ], { reject: false });
  if (result.exitCode !== 0) {
    throw new Error(`Scene detection failed: ${result.stderr || result.stdout}`);
  }
  const times = [...result.stderr.matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g)]
    .map((match) => Number(match[1]))
    .filter((time) => Number.isFinite(time) && time > 0);
  return [...new Set(times)].sort((left, right) => left - right);
}

export async function createClipThumbnail(
  inputPath: string,
  atSeconds: number,
  outputPath: string
): Promise<void> {
  if (!Number.isFinite(atSeconds) || atSeconds < 0) {
    throw new Error("Thumbnail time must be a finite non-negative number");
  }
  await mkdir(path.dirname(outputPath), { recursive: true });
  await execa("ffmpeg", [
    "-y",
    "-ss", String(atSeconds),
    "-i", inputPath,
    "-frames:v", "1",
    "-vf", "scale=320:-2",
    "-q:v", "2",
    outputPath
  ]);
}

export async function buildClipCandidates(input: {
  sources: ClipSourceInput[];
  segments: ClipTranscriptSegment[];
  query: string;
  minSeconds: number;
  maxSeconds: number;
  limit: number;
  projectDir: string;
  thumbnailDirectory?: string;
  sceneThreshold?: number;
}): Promise<ClipCandidate[]> {
  validateCandidateOptions(input);
  const projectDir = path.resolve(input.projectDir);
  const thumbnailRoot = path.resolve(projectDir, input.thumbnailDirectory ?? "analysis/clip-candidates");
  const relativeThumbnailRoot = path.relative(projectDir, thumbnailRoot);
  if (
    !relativeThumbnailRoot ||
    relativeThumbnailRoot === ".." ||
    relativeThumbnailRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeThumbnailRoot)
  ) {
    throw new Error("Thumbnail directory must stay inside the project directory");
  }

  const sourceById = new Map(input.sources.map((source) => [source.id, source]));
  for (const source of input.sources) {
    if (!Number.isFinite(source.durationSeconds) || source.durationSeconds <= 0) {
      throw new Error(`Invalid source duration for ${source.id}`);
    }
  }

  const knownSegments = input.segments.filter((segment) => sourceById.has(segment.sourceId));
  const textSeeds = collectClipCandidateSeeds(knownSegments, input.query, input);
  const seedsBySource = new Map<string, ClipCandidateSeed[]>();
  for (const seed of textSeeds) {
    seedsBySource.set(seed.sourceId, [...(seedsBySource.get(seed.sourceId) ?? []), seed]);
  }

  const scenesBySource = new Map<string, number[]>();
  for (const source of input.sources) {
    const scenes = (await detectSceneBoundaries(source.inputPath, input.sceneThreshold))
      .filter((time) => time > 0 && time < source.durationSeconds);
    scenesBySource.set(source.id, scenes);
    const boundaries = [0, ...scenes, source.durationSeconds];
    for (let index = 0; index < boundaries.length - 1; index += 1) {
      const startSeconds = boundaries[index]!;
      const endSeconds = boundaries[index + 1]!;
      const duration = endSeconds - startSeconds;
      if (duration < input.minSeconds || duration > input.maxSeconds) continue;
      const text = knownSegments
        .filter(
          (segment) =>
            segment.sourceId === source.id &&
            segment.endSeconds > startSeconds &&
            segment.startSeconds < endSeconds
        )
        .sort((left, right) => left.startSeconds - right.startSeconds)
        .map((segment) => segment.text)
        .join(" ");
      seedsBySource.set(source.id, [
        ...(seedsBySource.get(source.id) ?? []),
        {
          sourceId: source.id,
          startSeconds,
          endSeconds,
          text,
          score: 0,
          explanationPoint: input.query,
          reason: "场景切换候选（无字幕关键词匹配）"
        }
      ]);
    }
  }

  const dedupedSeeds = input.sources
    .flatMap((source) => dedupeCandidates(seedsBySource.get(source.id) ?? []))
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.startSeconds - right.startSeconds ||
        left.sourceId.localeCompare(right.sourceId) ||
        left.endSeconds - right.endSeconds
    )
    .slice(0, input.limit);

  const candidates: ClipCandidate[] = [];
  for (const seed of dedupedSeeds) {
    const source = sourceById.get(seed.sourceId);
    if (!source) continue;
    const scenes = scenesBySource.get(seed.sourceId) ?? [];
    const folder = path.join(thumbnailRoot, safePathSegment(seed.sourceId));
    const outputPath = path.join(
      folder,
      `${formatTime(seed.startSeconds)}-${formatTime(seed.endSeconds)}.jpg`
    );
    const thumbnailTime = Math.min(
      Math.max(0, (seed.startSeconds + seed.endSeconds) / 2),
      Math.max(0, source.durationSeconds - 0.05)
    );
    await createClipThumbnail(source.inputPath, thumbnailTime, outputPath);
    candidates.push({
      ...seed,
      sceneBoundaries: scenes.filter(
        (time) => time >= seed.startSeconds && time <= seed.endSeconds
      ),
      thumbnailPath: path.relative(projectDir, outputPath).split(path.sep).join("/")
    });
  }
  return candidates;
}

export async function cutClip(input: {
  inputPath: string;
  startSeconds: number;
  endSeconds: number;
  outputPath: string;
}): Promise<void> {
  if (!Number.isFinite(input.startSeconds) || input.startSeconds < 0) {
    throw new Error("Clip startSeconds must be a finite non-negative number");
  }
  if (!Number.isFinite(input.endSeconds)) {
    throw new Error("Clip endSeconds must be a finite number");
  }
  if (input.endSeconds <= input.startSeconds) {
    throw new Error("Clip endSeconds must exceed startSeconds");
  }
  const duration = input.endSeconds - input.startSeconds;
  await mkdir(path.dirname(input.outputPath), { recursive: true });
  await execa("ffmpeg", [
    "-y",
    "-ss", String(input.startSeconds),
    "-i", input.inputPath,
    "-t", String(duration),
    "-map", "0:v:0",
    "-map", "0:a?",
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "18",
    "-c:a", "aac",
    "-b:a", "192k",
    "-movflags", "+faststart",
    input.outputPath
  ]);
}

import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  EffectiveConfigSchema,
  SubtitleFileSchema,
  VoiceTimingSchema,
  readJsonFile,
  writeJsonAtomic,
  type EffectiveConfig,
  type SubtitleFile,
  type VoiceTiming
} from "@story-diff/core";

const BREAKABLE_PUNCTUATION = /[。！？；，、,.!?;: ]/;

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

function roundSeconds(seconds: number): number {
  return Number(seconds.toFixed(3));
}

function wrapChunk(chunk: string, maxCharsPerLine: number): string {
  const characters = Array.from(chunk);
  const lines: string[] = [];
  for (let index = 0; index < characters.length; index += maxCharsPerLine) {
    lines.push(characters.slice(index, index + maxCharsPerLine).join(""));
  }
  return lines.join("\n");
}

export function splitCaptionChunks(
  text: string,
  maxCharsPerLine: number,
  maxLines: number
): string[] {
  assertPositiveInteger(maxCharsPerLine, "maxCharsPerLine");
  assertPositiveInteger(maxLines, "maxLines");
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return [];

  const maxCharacters = maxCharsPerLine * maxLines;
  const chunks: string[] = [];
  let rest = Array.from(normalized);
  while (rest.length > maxCharacters) {
    let cut = maxCharacters;
    for (
      let index = maxCharacters - 1;
      index >= Math.floor(maxCharacters / 2);
      index -= 1
    ) {
      if (BREAKABLE_PUNCTUATION.test(rest[index] ?? "")) {
        cut = index + 1;
        break;
      }
    }
    const chunk = rest.slice(0, cut).join("").trim();
    if (chunk.length > 0) chunks.push(chunk);
    rest = rest.slice(cut);
    while (rest.length > 0 && /\s/.test(rest[0] ?? "")) {
      rest = rest.slice(1);
    }
  }
  const tail = rest.join("").trim();
  if (tail.length > 0) chunks.push(tail);
  return chunks.map((chunk) => wrapChunk(chunk, maxCharsPerLine));
}

export function buildSubtitleCues(
  timing: VoiceTiming,
  config: EffectiveConfig
): SubtitleFile["cues"] {
  const cues: SubtitleFile["cues"] = [];
  for (const segment of timing.segments.filter((item) => item.status === "ok")) {
    const chunks = splitCaptionChunks(
      segment.text,
      config.subtitles.maxCharsPerLine,
      config.subtitles.maxLines
    );
    if (chunks.length === 0) continue;

    const weights = chunks.map((chunk) =>
      Math.max(1, Array.from(chunk.replace(/\s/g, "")).length)
    );
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const boundaries: number[] = [roundSeconds(segment.startSeconds)];
    let cumulativeWeight = 0;
    for (let index = 0; index < chunks.length - 1; index += 1) {
      cumulativeWeight += weights[index] ?? 1;
      boundaries.push(roundSeconds(
        segment.startSeconds +
        (segment.durationSeconds * cumulativeWeight) / totalWeight
      ));
    }
    boundaries.push(roundSeconds(segment.endSeconds));

    for (let index = 0; index < chunks.length; index += 1) {
      let startSeconds = boundaries[index] ?? segment.startSeconds;
      let endSeconds = boundaries[index + 1] ?? segment.endSeconds;
      if (endSeconds <= startSeconds) {
        if (index === chunks.length - 1) {
          endSeconds = roundSeconds(segment.endSeconds);
          startSeconds = roundSeconds(Math.max(segment.startSeconds, endSeconds - 0.001));
        } else {
          endSeconds = roundSeconds(startSeconds + 0.001);
        }
      }
      cues.push({
        id: `cue_${segment.id}_${String(index + 1).padStart(2, "0")}`,
        startSeconds,
        endSeconds,
        text: chunks[index]!
      });
    }
  }
  return cues;
}

function timestampSrt(seconds: number): string {
  const millis = Math.round(seconds * 1000);
  const hours = Math.floor(millis / 3_600_000);
  const minutes = Math.floor((millis % 3_600_000) / 60_000);
  const secs = Math.floor((millis % 60_000) / 1000);
  const ms = millis % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function timestampAss(seconds: number): string {
  const centis = Math.round(seconds * 100);
  const hours = Math.floor(centis / 360_000);
  const minutes = Math.floor((centis % 360_000) / 6000);
  const secs = Math.floor((centis % 6000) / 100);
  const cs = centis % 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function renderSrt(cues: SubtitleFile["cues"]): string {
  return cues.map((cue, index) => [
    index + 1,
    `${timestampSrt(cue.startSeconds)} --> ${timestampSrt(cue.endSeconds)}`,
    cue.text,
    ""
  ].join("\n")).join("\n");
}

export function renderAss(cues: SubtitleFile["cues"]): string {
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Noto Sans CJK SC,58,&H00FFFFFF,&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,80,80,70,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];
  const events = cues.map((cue) =>
    `Dialogue: 0,${timestampAss(cue.startSeconds)},${timestampAss(cue.endSeconds)},Default,,0,0,0,,${cue.text
      .replace(/\{/g, "｛")
      .replace(/\}/g, "｝")
      .replace(/\n/g, "\\N")}`
  );
  return [...header, ...events, ""].join("\n");
}

async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

export async function writeSubtitleFiles(projectDir: string): Promise<SubtitleFile> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  const timing = await readJsonFile(
    path.join(root, "assets/voice-timing.json"),
    VoiceTimingSchema
  );
  const cues = buildSubtitleCues(timing, config);
  const file = SubtitleFileSchema.parse({ version: 1, cues });
  const releaseDir = path.join(root, "release/subtitles");
  await writeJsonAtomic(
    path.join(root, "assets/subtitles.json"),
    file,
    SubtitleFileSchema
  );
  if (config.subtitles.formats.includes("srt")) {
    await writeTextAtomic(path.join(releaseDir, "final.srt"), renderSrt(cues));
  }
  if (config.subtitles.formats.includes("ass")) {
    await writeTextAtomic(path.join(releaseDir, "final.ass"), renderAss(cues));
  }
  return file;
}

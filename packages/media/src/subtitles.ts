import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  TranscriptIndexSchema,
  writeJsonAtomic,
  type TranscriptIndex
} from "@story-diff/core";

export type TranscriptSegment = {
  startSeconds: number;
  endSeconds: number;
  text: string;
};

function parseClock(value: string): number {
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{2,3})$/);
  if (!match) throw new Error(`Invalid subtitle timestamp: ${value}`);
  const hours = match[1];
  const minutes = match[2];
  const seconds = match[3];
  const fractionText = match[4];
  if (hours === undefined || minutes === undefined || seconds === undefined || fractionText === undefined) {
    throw new Error(`Invalid subtitle timestamp: ${value}`);
  }
  const fraction = fractionText.length === 2
    ? Number(fractionText) / 100
    : Number(fractionText) / 1000;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + fraction;
}

function cleanText(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/\{\\[^}]+\}/g, "")
    .replace(/\\N|\\n/g, "\n")
    .replace(/\r/g, "")
    .trim();
}

export function parseSrt(content: string): TranscriptSegment[] {
  return content
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n\r?\n+/)
    .map((block) => {
      const lines = block.split(/\r?\n/);
      const timeIndex = lines.findIndex((line) => line.includes("-->"));
      if (timeIndex < 0) return null;
      const timeLine = lines[timeIndex];
      if (!timeLine) return null;
      const [startRaw, endRaw] = timeLine.split("-->").map((item) => item.trim());
      const start = startRaw?.split(/\s+/)[0];
      const end = endRaw?.split(/\s+/)[0];
      const text = cleanText(lines.slice(timeIndex + 1).join("\n"));
      if (!start || !end || !text) return null;
      return {
        startSeconds: parseClock(start),
        endSeconds: parseClock(end),
        text
      };
    })
    .filter((item): item is TranscriptSegment => item !== null);
}

export function parseAss(content: string): TranscriptSegment[] {
  const eventsIndex = content.indexOf("[Events]");
  if (eventsIndex < 0) return [];
  const lines = content.slice(eventsIndex).split(/\r?\n/);
  const formatLine = lines.find((line) => line.trim().startsWith("Format:"));
  if (!formatLine) return [];
  const fields = formatLine.replace(/^Format:\s*/, "").split(",").map((item) => item.trim());
  const startIndex = fields.indexOf("Start");
  const endIndex = fields.indexOf("End");
  const textIndex = fields.indexOf("Text");
  if (startIndex < 0 || endIndex < 0 || textIndex < 0) return [];

  return lines
    .filter((line) => line.trim().startsWith("Dialogue:"))
    .map((line) => {
      const body = line.replace(/^Dialogue:\s*/, "");
      const values = body.split(",");
      const firstTextPart = values.slice(textIndex).join(",");
      const normalized = [...values.slice(0, textIndex), firstTextPart];
      const start = normalized[startIndex];
      const end = normalized[endIndex];
      if (!start || !end) return null;
      return {
        startSeconds: parseClock(start),
        endSeconds: parseClock(end),
        text: cleanText(normalized[textIndex] ?? "")
      };
    })
    .filter((item): item is TranscriptSegment => item !== null && Boolean(item.text));
}

export async function parseSubtitleFile(filePath: string): Promise<TranscriptSegment[]> {
  const content = await readFile(filePath, "utf8");
  return path.extname(filePath).toLowerCase() === ".ass" ? parseAss(content) : parseSrt(content);
}

export async function buildTranscriptIndex(projectDir: string, manifest: {
  sources: Array<{ id: string; kind: string; relativePath: string }>;
}): Promise<TranscriptIndex> {
  const root = path.resolve(projectDir);
  const subtitles = manifest.sources.filter((source) => source.kind === "anime_subtitle");
  const segments: Array<TranscriptSegment & { sourceId: string }> = [];
  for (const source of subtitles) {
    const parsed = await parseSubtitleFile(path.join(root, source.relativePath));
    for (const segment of parsed) {
      segments.push({ ...segment, sourceId: source.id });
    }
  }
  segments.sort((left, right) => left.startSeconds - right.startSeconds);
  const output = path.join(root, "analysis/source-index/transcript.json");
  return writeJsonAtomic(output, {
    version: 1,
    segments: segments.map((segment, index) => ({
      ...segment,
      id: `seg_${String(index + 1).padStart(4, "0")}`
    }))
  }, TranscriptIndexSchema);
}

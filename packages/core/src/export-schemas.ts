import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";
import {
  AssetManifestSchema,
  ContentQaPacketSchema,
  ContentQaReportSchema,
  ContentQaReviewSchema,
  CoverMetaSchema,
  CoverSpecSchema,
  DiffMatrixSchema,
  EpisodePlanSchema,
  MangaIndexSchema,
  NovelIndexSchema,
  QaReportSchema,
  ReleaseMetadataSchema,
  ResearchNotesSchema,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  TranscriptIndexSchema,
  VoiceAuditionSchema,
  VoiceTimingSchema
} from "./schemas/index";

const EXPORTS = {
  "source-manifest.schema.json": SourceManifestSchema,
  "research-notes.schema.json": ResearchNotesSchema,
  "diff-matrix.schema.json": DiffMatrixSchema,
  "episode-plan.schema.json": EpisodePlanSchema,
  "script.schema.json": ScriptSchema,
  "storyboard.schema.json": StoryboardSchema,
  "asset-manifest.schema.json": AssetManifestSchema,
  "voice-audition.schema.json": VoiceAuditionSchema,
  "voice-timing.schema.json": VoiceTimingSchema,
  "subtitles.schema.json": SubtitleFileSchema,
  "timeline.schema.json": TimelineSchema,
  "cover-spec.schema.json": CoverSpecSchema,
  "cover-meta.schema.json": CoverMetaSchema,
  "content-qa-packet.schema.json": ContentQaPacketSchema,
  "content-qa-review.schema.json": ContentQaReviewSchema,
  "content-qa-report.schema.json": ContentQaReportSchema,
  "transcript-index.schema.json": TranscriptIndexSchema,
  "manga-index.schema.json": MangaIndexSchema,
  "novel-index.schema.json": NovelIndexSchema,
  "qa-report.schema.json": QaReportSchema,
  "release-metadata.schema.json": ReleaseMetadataSchema
} as const;

export async function exportSchemas(outputDir: string): Promise<string[]> {
  await mkdir(outputDir, { recursive: true });
  const files: string[] = [];
  for (const [name, schema] of Object.entries(EXPORTS)) {
    const json = zodToJsonSchema(schema);
    await writeFile(path.join(outputDir, name), `${JSON.stringify(json, null, 2)}\n`, "utf8");
    files.push(name);
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outputDir = path.resolve(process.cwd(), "schemas");
  exportSchemas(outputDir).then((files) => {
    console.log(`Exported ${files.length} schema files to ${outputDir}`);
  });
}

import { z } from "zod";
import { MediumSchema } from "./common";

export const SourceKindSchema = z.enum([
  "anime_video", "anime_subtitle", "manga", "novel", "audio", "reference", "unknown"
]);
export type SourceKind = z.infer<typeof SourceKindSchema>;

export const SourceEntrySchema = z.object({
  id: z.string().min(1),
  kind: SourceKindSchema,
  relativePath: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  metadata: z.record(z.unknown())
}).strict();
export type SourceEntry = z.infer<typeof SourceEntrySchema>;

export const GapSchema = z.object({
  id: z.string().min(1),
  medium: MediumSchema.optional(),
  code: z.string().min(1),
  description: z.string().min(1),
  blocking: z.boolean()
}).strict();

export const SourceManifestSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string().datetime(),
  sources: z.array(SourceEntrySchema),
  gaps: z.array(GapSchema)
}).strict();

export type SourceManifest = z.infer<typeof SourceManifestSchema>;

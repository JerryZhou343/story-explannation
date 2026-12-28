import { z } from "zod";
import { QaIssueSchema } from "./common";
import { CoverMetaSchema } from "./cover";

export const ContentQaCategorySchema = z.enum([
  "black_frame",
  "duplicate_subtitle",
  "burned_subtitle",
  "crop",
  "ai_artifact",
  "pacing",
  "cover_typo",
  "character_consistency",
  "thumbnail_readability",
  "other"
]);

export const ContentQaFindingSchema = z.object({
  category: ContentQaCategorySchema,
  severity: z.enum(["error", "warning"]),
  message: z.string().min(1),
  timeSeconds: z.number().nonnegative().optional(),
  framePath: z.string().min(1).optional()
}).strict();

export const ContentQaPacketSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string().datetime(),
  model: z.string().min(1),
  contextWindow: z.number().int().positive(),
  videoPath: z.string().min(1),
  durationSeconds: z.number().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  contactSheetPath: z.string().min(1),
  keyframes: z.array(z.object({
    path: z.string().min(1),
    timeSeconds: z.number().nonnegative(),
    shotId: z.string().min(1).nullable(),
    shotKind: z.string().min(1).nullable()
  }).strict()),
  shots: z.array(z.object({
    id: z.string().min(1),
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
    visualType: z.string().min(1),
    sourceLabel: z.string().min(1).nullable()
  }).strict()),
  stats: z.object({
    shotCount: z.number().int().nonnegative(),
    originalClipSeconds: z.number().nonnegative(),
    originalClipRatio: z.number().min(0).max(1),
    nonOriginalRatio: z.number().min(0).max(1),
    maxConsecutiveNonOriginalShots: z.number().int().nonnegative(),
    longestNonOriginalShotSeconds: z.number().nonnegative()
  }).strict(),
  subtitles: z.array(z.object({
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
    text: z.string().min(1)
  }).strict()),
  coverPath: z.string().min(1).nullable(),
  coverMeta: CoverMetaSchema.nullable(),
  sources: z.array(z.object({
    id: z.string().min(1),
    kind: z.string().min(1),
    relativePath: z.string().min(1),
    displayName: z.string().min(1)
  }).strict()),
  reviewInstructions: z.array(z.string().min(1)).min(1)
}).strict();

export const ContentQaReviewSchema = z.object({
  version: z.literal(1).default(1),
  model: z.string().min(1),
  contextWindow: z.number().int().positive().optional(),
  passed: z.boolean(),
  summary: z.string().min(1),
  findings: z.array(ContentQaFindingSchema)
}).strict();

export const ContentQaReportSchema = z.object({
  version: z.literal(1),
  model: z.string().min(1),
  contextWindow: z.number().int().positive(),
  reviewedAt: z.string().datetime(),
  passed: z.boolean(),
  summary: z.string().min(1),
  packetPath: z.string().min(1),
  contactSheetPath: z.string().min(1),
  keyframePaths: z.array(z.string().min(1)),
  findings: z.array(ContentQaFindingSchema),
  issues: z.array(QaIssueSchema)
}).strict();

export type ContentQaPacket = z.infer<typeof ContentQaPacketSchema>;
export type ContentQaReview = z.infer<typeof ContentQaReviewSchema>;
export type ContentQaReport = z.infer<typeof ContentQaReportSchema>;

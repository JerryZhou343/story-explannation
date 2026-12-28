import { z } from "zod";
import { LocatorSchema, QaIssueSchema } from "./common";
import { VisualPlanSchema } from "./creative";

export const LicenseInfoSchema = z.object({
  licenseId: z.string().min(1),
  title: z.string().min(1),
  author: z.string().min(1),
  sourceUrl: z.string().url(),
  attributionText: z.string().min(1),
  obtainedAt: z.string().datetime()
}).strict();

export const AssetProvenanceSchema = z.object({
  sourceId: z.string().min(1).optional(),
  locator: LocatorSchema.optional(),
  license: LicenseInfoSchema.optional(),
  aiGenerated: z.boolean(),
  attribution: z.string().min(1).optional()
}).strict().superRefine((value, ctx) => {
  if (value.aiGenerated && value.attribution === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["attribution"],
      message: "AI generated assets require an attribution label"
    });
  }
});

export const AudioPlacementSchema = z.object({
  startBeatId: z.string().min(1),
  endBeatId: z.string().min(1),
  volume: z.number().min(0).max(1),
  fadeInSeconds: z.number().nonnegative().optional(),
  fadeOutSeconds: z.number().nonnegative().optional(),
  duckUnderVoice: z.boolean().optional(),
  mood: z.string().min(1).optional()
}).strict();

export const AssetEntrySchema = z.object({
  id: z.string().min(1),
  shotId: z.string().min(1).nullable(),
  kind: z.enum([
    "original_clip", "manga_panel", "novel_quote", "diagram",
    "ai_visual", "audio", "cover", "subtitle"
  ]),
  path: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  durationSeconds: z.number().positive().optional(),
  provenance: AssetProvenanceSchema,
  audioPlacement: AudioPlacementSchema.optional()
}).strict();

export const MissingAssetSchema = z.object({
  shotId: z.string().min(1),
  reason: z.string().min(1),
  severity: z.enum(["error", "warning"]).optional()
}).strict();

export const AssetManifestSchema = z.object({
  version: z.literal(1),
  assets: z.array(AssetEntrySchema),
  missing: z.array(MissingAssetSchema)
}).strict();

export const VoiceSegmentTimingSchema = z.object({
  id: z.string().min(1),
  beatId: z.string().min(1),
  text: z.string().min(1),
  path: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  durationSeconds: z.number().positive(),
  status: z.enum(["ok", "failed"]),
  error: z.string().optional(),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  voiceFingerprint: z.string().min(1).optional()
}).strict().superRefine((segment, ctx) => {
  if (segment.endSeconds <= segment.startSeconds) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["endSeconds"],
      message: "endSeconds must exceed startSeconds"
    });
  }
});

export const VoiceTimingSchema = z.object({
  version: z.literal(1),
  provider: z.literal("indextts"),
  segments: z.array(VoiceSegmentTimingSchema),
  totalDurationSeconds: z.number().nonnegative(),
  voiceFingerprint: z.string().min(1).optional()
}).strict();

export const VoiceAuditionSegmentSchema = z.object({
  id: z.string().min(1),
  beatId: z.string().min(1),
  text: z.string().min(1),
  path: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  durationSeconds: z.number().positive()
}).strict();

export const VoiceAuditionSchema = z.object({
  version: z.literal(1),
  provider: z.literal("indextts"),
  voiceFingerprint: z.string().min(1),
  profile: z.object({
    gender: z.enum(["male", "female", "neutral", "unspecified"]),
    ageRange: z.enum(["young", "adult", "mature", "elderly", "unspecified"]),
    description: z.string()
  }).strict(),
  status: z.enum(["pending", "approved", "rejected"]),
  createdAt: z.string().datetime(),
  approvedAt: z.string().datetime().nullable(),
  segments: z.array(VoiceAuditionSegmentSchema).min(1)
}).strict();

export const SubtitleCueSchema = z.object({
  id: z.string().min(1),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  text: z.string().min(1)
}).strict().refine((cue) => cue.endSeconds > cue.startSeconds, {
  message: "endSeconds must exceed startSeconds",
  path: ["endSeconds"]
});

export const SubtitleFileSchema = z.object({
  version: z.literal(1),
  cues: z.array(SubtitleCueSchema)
}).strict();

export const TimelineShotSchema = z.object({
  id: z.string().min(1),
  beatId: z.string().min(1),
  order: z.number().int().nonnegative(),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  visual: VisualPlanSchema,
  assetIds: z.array(z.string().min(1)),
  subtitleCueIds: z.array(z.string().min(1)),
  aiLabel: z.string().min(1).nullable()
}).strict().refine((shot) => shot.endSeconds > shot.startSeconds, {
  message: "endSeconds must exceed startSeconds",
  path: ["endSeconds"]
});

export const ClipStatsSchema = z.object({
  originalClipSeconds: z.number().nonnegative(),
  totalDurationSeconds: z.number().nonnegative(),
  totalRatio: z.number().min(0),
  violations: z.array(QaIssueSchema)
}).strict();

export const TimelineAudioSchema = z.object({
  id: z.string().min(1),
  beatId: z.string().min(1),
  assetId: z.string().min(1).nullable(),
  path: z.string().min(1),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  volume: z.number().min(0).max(1),
  fadeInSeconds: z.number().nonnegative().optional(),
  fadeOutSeconds: z.number().nonnegative().optional(),
  duckUnderVoice: z.boolean().optional(),
  mood: z.string().min(1).optional()
}).strict().refine((value) => value.endSeconds > value.startSeconds, {
  message: "endSeconds must exceed startSeconds",
  path: ["endSeconds"]
});

export const TimelineSchema = z.object({
  version: z.literal(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().positive(),
  durationSeconds: z.number().positive(),
  shots: z.array(TimelineShotSchema),
  audio: z.array(TimelineAudioSchema),
  subtitles: z.array(SubtitleCueSchema),
  clipStats: ClipStatsSchema,
  ducking: z.object({
    depthDb: z.number().min(0).max(30),
    attackSeconds: z.number().nonnegative(),
    releaseSeconds: z.number().nonnegative()
  }).strict().optional()
}).strict();

export const QaReportSchema = z.object({
  version: z.literal(1),
  phase: z.enum(["prerender", "postrender"]),
  passed: z.boolean(),
  issues: z.array(QaIssueSchema),
  metrics: z.record(z.union([z.number(), z.string(), z.boolean()]))
}).strict();

export type ClipStats = z.infer<typeof ClipStatsSchema>;
export type AssetManifest = z.infer<typeof AssetManifestSchema>;
export type VoiceTiming = z.infer<typeof VoiceTimingSchema>;
export type VoiceAudition = z.infer<typeof VoiceAuditionSchema>;
export type SubtitleFile = z.infer<typeof SubtitleFileSchema>;
export type TimelineAudio = z.infer<typeof TimelineAudioSchema>;
export type Timeline = z.infer<typeof TimelineSchema>;
export type QaReport = z.infer<typeof QaReportSchema>;

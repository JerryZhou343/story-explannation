import { z } from "zod";

export const EpisodePlanOptionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  thesis: z.string().min(1),
  angle: z.string().min(1),
  outline: z.array(z.string().min(1)).min(2),
  estimatedSeconds: z.number().positive(),
  evidenceIds: z.array(z.string().min(1)),
  risks: z.array(z.string().min(1))
}).strict();

export const EpisodePlanSchema = z.object({
  version: z.literal(1),
  options: z.array(EpisodePlanOptionSchema).min(3),
  selectedOptionId: z.string().nullable()
}).strict();

const CropSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().positive().max(1),
  height: z.number().positive().max(1)
}).strict().superRefine((crop, ctx) => {
  if (crop.x + crop.width > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["width"], message: "crop x + width must not exceed 1" });
  }
  if (crop.y + crop.height > 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["height"], message: "crop y + height must not exceed 1" });
  }
});

export const VisualPlanSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("original_clip"),
    sourceId: z.string().min(1),
    startSeconds: z.number().nonnegative(),
    endSeconds: z.number().positive(),
    evidenceIds: z.array(z.string().min(1))
  }).strict(),
  z.object({
    type: z.literal("manga_panel"),
    sourceId: z.string().min(1),
    page: z.number().int().positive(),
    crop: CropSchema.optional(),
    evidenceIds: z.array(z.string().min(1))
  }).strict(),
  z.object({
    type: z.literal("novel_quote"),
    sourceId: z.string().min(1),
    chapter: z.string().min(1),
    quote: z.string().min(1),
    evidenceIds: z.array(z.string().min(1))
  }).strict(),
  z.object({
    type: z.literal("diagram"),
    diagramType: z.enum(["timeline", "relationships", "setting", "comparison"]),
    data: z.record(z.unknown()),
    evidenceIds: z.array(z.string().min(1))
  }).strict(),
  z.object({
    type: z.literal("ai_visual"),
    prompt: z.string().min(1),
    label: z.string().min(1)
  }).strict(),
  z.object({
    type: z.literal("chapter_card"),
    title: z.string().min(1)
  }).strict()
]).superRefine((value, ctx) => {
  if (value.type === "original_clip" && value.endSeconds <= value.startSeconds) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["endSeconds"],
      message: "endSeconds must exceed startSeconds"
    });
  }
});

export const ScriptBeatSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().nonnegative(),
  text: z.string().min(1),
  claimType: z.enum(["factual", "opinion", "transition"]),
  plannedSeconds: z.number().positive(),
  evidenceIds: z.array(z.string().min(1)),
  visualIntent: z.string().min(1),
  spoiler: z.boolean()
}).strict().superRefine((beat, ctx) => {
  if (beat.claimType === "factual" && beat.evidenceIds.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["evidenceIds"],
      message: "factual beat requires at least one evidence id"
    });
  }
});

export const ScriptSchema = z.object({
  version: z.literal(1),
  title: z.string().min(1),
  thesis: z.string().min(1),
  beats: z.array(ScriptBeatSchema).min(1)
}).strict();

export const StoryboardShotSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().nonnegative(),
  beatId: z.string().min(1),
  plannedSeconds: z.number().positive(),
  narration: z.string().min(1),
  visual: VisualPlanSchema,
  transition: z.string().min(1).optional()
}).strict();

export const StoryboardSchema = z.object({
  version: z.literal(1),
  shots: z.array(StoryboardShotSchema).min(1)
}).strict();

export type VisualPlan = z.infer<typeof VisualPlanSchema>;
export type EpisodePlan = z.infer<typeof EpisodePlanSchema>;
export type Script = z.infer<typeof ScriptSchema>;
export type Storyboard = z.infer<typeof StoryboardSchema>;

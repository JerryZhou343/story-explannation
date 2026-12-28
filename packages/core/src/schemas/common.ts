import { z } from "zod";

export const StageIdSchema = z.enum([
  "init", "intake", "research", "diff_matrix", "plan", "script", "storyboard",
  "assets", "voiceover", "subtitles", "timeline", "cover", "render", "release_qa"
]);
export const GateIdSchema = z.enum(["topic", "script", "cover", "render"]);
export const MediumSchema = z.enum(["anime", "manga", "novel"]);
export const EvidenceStatusSchema = z.enum(["verified", "conflict", "not_covered", "opinion"]);

export const LocatorSchema = z.object({
  sourceId: z.string().min(1),
  type: z.enum(["time", "page", "chapter", "url", "other"]),
  startSeconds: z.number().nonnegative().optional(),
  endSeconds: z.number().nonnegative().optional(),
  page: z.number().int().positive().optional(),
  chapter: z.string().min(1).optional(),
  quote: z.string().min(1).optional(),
  url: z.string().url().optional(),
  snapshotPath: z.string().min(1).optional()
}).strict().superRefine((value, ctx) => {
  const issue = (field: string, message: string) => {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message });
  };
  if (value.type === "time") {
    if (value.startSeconds === undefined) issue("startSeconds", "time locator requires startSeconds");
    if (value.endSeconds === undefined) issue("endSeconds", "time locator requires endSeconds");
    if (
      value.startSeconds !== undefined &&
      value.endSeconds !== undefined &&
      value.endSeconds <= value.startSeconds
    ) {
      issue("endSeconds", "endSeconds must exceed startSeconds");
    }
  }
  if (value.type === "page" && value.page === undefined) issue("page", "page locator requires page");
  if (value.type === "chapter" && value.chapter === undefined) issue("chapter", "chapter locator requires chapter");
  if (value.type === "url" && value.url === undefined) issue("url", "url locator requires url");
});

export const QaIssueSchema = z.object({
  code: z.string().min(1),
  severity: z.enum(["error", "warning"]),
  message: z.string().min(1),
  stage: StageIdSchema.optional()
}).strict();

export type QaIssue = z.infer<typeof QaIssueSchema>;

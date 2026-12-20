import { z } from "zod";

export const TranscriptSegmentSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  text: z.string().min(1)
}).strict();

export const TranscriptIndexSchema = z.object({
  version: z.literal(1),
  segments: z.array(TranscriptSegmentSchema)
}).strict();

export const MangaPageSchema = z.object({
  page: z.number().int().positive(),
  imagePath: z.string().min(1),
  thumbnailPath: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive()
}).strict();

export const MangaIndexSchema = z.object({
  version: z.literal(1),
  sourceId: z.string().min(1),
  pageCount: z.number().int().nonnegative(),
  pages: z.array(MangaPageSchema)
}).strict();

export const NovelChapterSchema = z.object({
  index: z.number().int().positive(),
  title: z.string().min(1),
  text: z.string(),
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().nonnegative()
}).strict();

export const NovelIndexSchema = z.object({
  version: z.literal(1),
  sourceId: z.string().min(1),
  encoding: z.string().min(1),
  chapters: z.array(NovelChapterSchema)
}).strict();

export type TranscriptIndex = z.infer<typeof TranscriptIndexSchema>;
export type MangaPage = z.infer<typeof MangaPageSchema>;
export type MangaIndex = z.infer<typeof MangaIndexSchema>;
export type NovelChapter = z.infer<typeof NovelChapterSchema>;
export type NovelIndex = z.infer<typeof NovelIndexSchema>;

import { z } from "zod";
import {
  EvidenceStatusSchema,
  LocatorSchema,
  MediumSchema
} from "./common";

export const EvidenceRecordSchema = z.object({
  id: z.string().min(1),
  claim: z.string().min(1),
  medium: MediumSchema,
  status: EvidenceStatusSchema,
  locators: z.array(LocatorSchema),
  notes: z.string().optional()
}).strict().superRefine((value, ctx) => {
  if (value.status === "verified" && value.locators.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["locators"], message: "verified evidence requires a locator" });
  }
  if (value.status === "conflict" && value.locators.length < 2) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["locators"], message: "conflict evidence requires at least two locators" });
  }
});

export const EvidenceStoreSchema = z.object({
  version: z.literal(1),
  items: z.array(EvidenceRecordSchema)
}).strict();

export const ResearchNoteSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  url: z.string().url().nullable(),
  accessedAt: z.string().datetime(),
  quote: z.string().min(1),
  finding: z.string().min(1),
  evidenceId: z.string().nullable()
}).strict();

export const ResearchNotesSchema = z.object({
  version: z.literal(1),
  notes: z.array(ResearchNoteSchema)
}).strict();

export const DiffCellSchema = z.object({
  status: EvidenceStatusSchema,
  summary: z.string().min(1),
  evidenceIds: z.array(z.string().min(1))
}).strict().superRefine((value, ctx) => {
  if (value.status === "verified" && value.evidenceIds.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["evidenceIds"], message: "verified cell requires evidenceIds" });
  }
  if (value.status === "conflict" && value.evidenceIds.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["evidenceIds"], message: "conflict cell requires evidenceIds" });
  }
});

export const DiffDimensionSchema = z.object({
  id: z.string().min(1),
  name: z.enum(["plot", "character", "setting", "order", "omission", "addition", "ending", "theme", "presentation"]),
  cells: z.object({
    anime: DiffCellSchema,
    manga: DiffCellSchema,
    novel: DiffCellSchema
  }).strict(),
  differenceSummary: z.string().min(1),
  evidenceIds: z.array(z.string().min(1))
}).strict();

export const DiffMatrixSchema = z.object({
  version: z.literal(1),
  scopeLabel: z.string().min(1),
  dimensions: z.array(DiffDimensionSchema).min(1),
  coverage: z.object({
    anime: z.boolean(),
    manga: z.boolean(),
    novel: z.boolean()
  }).strict(),
  gaps: z.array(z.string().min(1))
}).strict();

export type ResearchNotes = z.infer<typeof ResearchNotesSchema>;
export type EvidenceStore = z.infer<typeof EvidenceStoreSchema>;
export type DiffMatrix = z.infer<typeof DiffMatrixSchema>;

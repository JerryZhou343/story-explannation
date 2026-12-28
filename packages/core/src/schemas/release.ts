import { z } from "zod";
import { LicenseInfoSchema } from "./assets";

export const PlatformReleaseMetadataSchema = z.object({
  title: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).optional()
}).strict();

export const ReleaseMetadataSchema = z.object({
  version: z.literal(1),
  titles: z.array(z.string().min(1)).min(1),
  description: z.string().min(1),
  tags: z.array(z.string().min(1)),
  platforms: z.record(PlatformReleaseMetadataSchema).optional()
}).strict();

export const LicenseReportItemSchema = z.object({
  id: z.string().min(1),
  license: LicenseInfoSchema,
  attribution: z.string().min(1).nullable()
}).strict();

export const LicenseReportSchema = z.object({
  version: z.literal(1),
  assets: z.array(LicenseReportItemSchema)
}).strict();

export type ReleaseMetadata = z.infer<typeof ReleaseMetadataSchema>;
export type LicenseReportItem = z.infer<typeof LicenseReportItemSchema>;
export type LicenseReport = z.infer<typeof LicenseReportSchema>;

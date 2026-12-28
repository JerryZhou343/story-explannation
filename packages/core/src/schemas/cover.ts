import { z } from "zod";

export const CoverSpecSchema = z.object({
  version: z.literal(1),
  prompt: z.string().min(1),
  negativePrompt: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  subtitle: z.string().min(1).optional(),
  inputImage: z.string().min(1).optional(),
  seed: z.number().int().nonnegative().optional(),
  steps: z.number().int().min(1).max(80).optional(),
  cfg: z.number().min(0).max(20).optional()
}).strict();

export const CoverMetaSchema = z.object({
  version: z.literal(1),
  provider: z.enum(["comfyui", "import", "remotion"]),
  workflow: z.enum(["text2image", "edit_plus", "import", "remotion"]),
  model: z.string().min(1),
  prompt: z.string(),
  negativePrompt: z.string().nullable(),
  seed: z.number().int().nonnegative().nullable(),
  steps: z.number().int().positive().nullable(),
  cfg: z.number().nonnegative().nullable(),
  samplerName: z.string().nullable(),
  scheduler: z.string().nullable(),
  jobId: z.string().nullable(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  generatedAt: z.string().datetime(),
  sourceImage: z.string().nullable()
}).strict();

export type CoverSpec = z.infer<typeof CoverSpecSchema>;
export type CoverMeta = z.infer<typeof CoverMetaSchema>;

import { z } from "zod";

export const EffectiveConfigSchema = z.object({
  video: z.object({
    width: z.number().int().min(640).max(7680),
    height: z.number().int().min(360).max(4320),
    fps: z.number().int().min(24).max(60),
    targetMinSeconds: z.number().positive(),
    targetMaxSeconds: z.number().positive()
  }).strict(),
  clips: z.object({
    minSeconds: z.number().positive(),
    maxSeconds: z.number().positive(),
    maxTotalRatio: z.number().min(0).max(1),
    allowAdjacentOriginalClips: z.boolean()
  }).strict(),
  subtitles: z.object({
    maxLines: z.number().int().min(1).max(3),
    maxCharsPerLine: z.number().int().min(8).max(40),
    formats: z.array(z.enum(["srt", "ass"])).min(1)
  }).strict(),
  timing: z.object({
    minShotSeconds: z.number().positive(),
    maxSilencePaddingSeconds: z.number().nonnegative()
  }).strict(),
  aiVisuals: z.object({
    enabled: z.boolean(),
    label: z.string().min(1)
  }).strict(),
  research: z.object({
    allowNetwork: z.boolean(),
    allowedAudioLicenses: z.array(z.string().min(1))
  }).strict(),
  voice: z.object({
    provider: z.literal("indextts"),
    pythonPath: z.string().min(1),
    repoPath: z.string().nullable(),
    modelVersion: z.enum(["v1", "v2"]),
    modelDir: z.string().nullable(),
    cfgPath: z.string().nullable(),
    referenceAudio: z.string().nullable(),
    device: z.string().min(1),
    speed: z.number().min(0.5).max(2)
  }).strict(),
  render: z.object({
    compositionId: z.string().min(1),
    codec: z.literal("h264"),
    crf: z.number().int().min(0).max(51)
  }).strict()
}).strict();

export type EffectiveConfig = z.infer<typeof EffectiveConfigSchema>;
export const ConfigPatchSchema = EffectiveConfigSchema.deepPartial();
export type ConfigPatch = z.infer<typeof ConfigPatchSchema>;

export const DEFAULT_CONFIG: EffectiveConfig = EffectiveConfigSchema.parse({
  video: { width: 1920, height: 1080, fps: 30, targetMinSeconds: 300, targetMaxSeconds: 900 },
  clips: { minSeconds: 3, maxSeconds: 8, maxTotalRatio: 0.2, allowAdjacentOriginalClips: false },
  subtitles: { maxLines: 2, maxCharsPerLine: 18, formats: ["srt", "ass"] },
  timing: { minShotSeconds: 0.5, maxSilencePaddingSeconds: 0.75 },
  aiVisuals: { enabled: true, label: "AI 示意" },
  research: {
    allowNetwork: true,
    allowedAudioLicenses: ["CC0-1.0", "PDM-1.0", "CC-BY-3.0", "CC-BY-4.0"]
  },
  voice: {
    provider: "indextts",
    pythonPath: "python3",
    repoPath: null,
    modelVersion: "v2",
    modelDir: null,
    cfgPath: null,
    referenceAudio: null,
    device: "cuda:0",
    speed: 1
  },
  render: { compositionId: "StoryDiffVideo", codec: "h264", crf: 18 }
});

export const SCOPE_PRESETS: Record<"episode" | "arc", ConfigPatch> = {
  episode: { video: { targetMinSeconds: 300, targetMaxSeconds: 900 } },
  arc: { video: { targetMinSeconds: 300, targetMaxSeconds: 900 } }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepMerge(base: unknown, patch: unknown): unknown {
  if (!isRecord(base) || !isRecord(patch)) {
    return patch === undefined ? base : structuredClone(patch);
  }
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    result[key] = isRecord(value) && isRecord(result[key])
      ? deepMerge(result[key], value)
      : structuredClone(value);
  }
  return result;
}

export function mergeConfig(...patches: ConfigPatch[]): EffectiveConfig {
  const merged = patches.reduce<unknown>(
    (current, patch) => deepMerge(current, patch),
    structuredClone(DEFAULT_CONFIG)
  );
  return EffectiveConfigSchema.parse(merged);
}

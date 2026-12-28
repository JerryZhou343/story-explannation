import { z } from "zod";

export const DurationPolicySchema = z.object({
  mode: z.enum(["story-driven", "fixed-range"]),
  baseSeconds: z.number().nonnegative(),
  secondsPerEpisode: z.number().positive(),
  secondsPerNovelThousandChars: z.number().positive(),
  toleranceRatio: z.number().min(0).max(1),
  optionMinRatio: z.number().positive().max(1),
  optionMaxRatio: z.number().min(1).max(5),
  minimumSeconds: z.number().positive(),
  maximumSeconds: z.number().positive().nullable()
}).strict();

export const DEFAULT_DURATION_POLICY: z.infer<typeof DurationPolicySchema> = {
  mode: "story-driven",
  baseSeconds: 60,
  secondsPerEpisode: 70,
  secondsPerNovelThousandChars: 2,
  toleranceRatio: 0.25,
  optionMinRatio: 0.5,
  optionMaxRatio: 2,
  minimumSeconds: 180,
  maximumSeconds: null
};

export const CoverConfigSchema = z.object({
  provider: z.enum(["comfyui", "import", "remotion"]),
  width: z.number().int().min(256).max(4096),
  height: z.number().int().min(256).max(4096),
  comfyuiUrl: z.string().url(),
  unetName: z.string().min(1),
  clipName: z.string().min(1),
  vaeName: z.string().min(1),
  workflow: z.enum(["text2image", "edit_plus"]),
  steps: z.number().int().min(1).max(80),
  cfg: z.number().min(0).max(20),
  samplerName: z.string().min(1),
  scheduler: z.string().min(1),
  seed: z.number().int().nonnegative(),
  timeoutSeconds: z.number().positive(),
  allowRemotionFallback: z.boolean()
}).strict();

const DEFAULT_COVER_CONFIG: z.infer<typeof CoverConfigSchema> = {
  provider: "comfyui",
  width: 1920,
  height: 1080,
  comfyuiUrl: "http://127.0.0.1:8188",
  unetName: "qwen_image_2.1_int8_convrot.safetensors",
  clipName: "qwen3vl_8b_int8_convrot.safetensors",
  vaeName: "qwen_image_2.1_vae_bf16.safetensors",
  workflow: "text2image",
  steps: 25,
  cfg: 1,
  samplerName: "euler",
  scheduler: "simple",
  seed: 20261227,
  timeoutSeconds: 1500,
  allowRemotionFallback: false
};

const VideoConfigSchema = z.object({
  width: z.number().int().min(640).max(7680),
  height: z.number().int().min(360).max(4320),
  fps: z.number().int().min(24).max(60),
  targetMinSeconds: z.number().positive().nullable(),
  targetMaxSeconds: z.number().positive().nullable(),
  durationPolicy: DurationPolicySchema
}).strict();

const EffectiveConfigFields = z.object({
  video: VideoConfigSchema,
  clips: z.object({
    minSeconds: z.number().positive(),
    maxSeconds: z.number().positive(),
    maxTotalRatio: z.number().min(0).max(1),
    allowAdjacentOriginalClips: z.boolean()
  }).strict(),
  pacing: z.object({
    minOriginalRatioWhenAnimeAvailable: z.number().min(0).max(1),
    maxNonOriginalRatio: z.number().min(0).max(1),
    maxConsecutiveNonOriginalShots: z.number().int().min(1),
    maxNonOriginalShotSeconds: z.number().positive()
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
  factAudit: z.object({
    requireClaimChecks: z.boolean(),
    requireQuoteMatch: z.boolean(),
    allowInferenceInFactual: z.boolean()
  }).strict(),
  narrative: z.object({
    requireCoreTheme: z.boolean(),
    requireCharacterArcs: z.boolean(),
    requireAudienceQuestions: z.boolean(),
    requireCausalChains: z.boolean()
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
    speed: z.number().min(0.5).max(2),
    auditionRequired: z.boolean(),
    profile: z.object({
      gender: z.enum(["male", "female", "neutral", "unspecified"]),
      ageRange: z.enum(["young", "adult", "mature", "elderly", "unspecified"]),
      description: z.string()
    }).strict()
  }).strict(),
  render: z.object({
    compositionId: z.string().min(1),
    codec: z.literal("h264"),
    crf: z.number().int().min(0).max(51),
    sourceBadgeMode: z.enum(["off", "friendly", "debug"]),
    previewScale: z.number().min(0.25).max(1),
    previewCrf: z.number().int().min(0).max(51)
  }).strict(),
  cover: CoverConfigSchema,
  audio: z.object({
    backgroundMusicVolume: z.number().min(0).max(1),
    backgroundMusicDuckedVolume: z.number().min(0).max(1),
    duckUnderVoiceDb: z.number().min(0).max(30),
    duckAttackSeconds: z.number().nonnegative(),
    duckReleaseSeconds: z.number().nonnegative(),
    targetLufs: z.number()
  }).strict(),
  models: z.object({
    vision: z.string().min(1),
    visionContextWindow: z.number().int().positive(),
    image: z.string().min(1),
    voice: z.string().min(1)
  }).strict(),
  qa: z.object({
    requireContentReview: z.boolean()
  }).strict()
}).strict();

const DEFAULT_CONFIG_OBJECT = {
  video: {
    width: 1920,
    height: 1080,
    fps: 30,
    targetMinSeconds: null,
    targetMaxSeconds: null,
    durationPolicy: DEFAULT_DURATION_POLICY
  },
  clips: {
    minSeconds: 3,
    maxSeconds: 10,
    maxTotalRatio: 0.75,
    allowAdjacentOriginalClips: true
  },
  pacing: {
    minOriginalRatioWhenAnimeAvailable: 0.4,
    maxNonOriginalRatio: 0.5,
    maxConsecutiveNonOriginalShots: 3,
    maxNonOriginalShotSeconds: 20
  },
  subtitles: { maxLines: 2, maxCharsPerLine: 18, formats: ["srt", "ass"] },
  timing: { minShotSeconds: 0.5, maxSilencePaddingSeconds: 0.75 },
  aiVisuals: { enabled: true, label: "AI 示意" },
  factAudit: {
    requireClaimChecks: true,
    requireQuoteMatch: true,
    allowInferenceInFactual: false
  },
  narrative: {
    requireCoreTheme: true,
    requireCharacterArcs: true,
    requireAudienceQuestions: true,
    requireCausalChains: true
  },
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
    speed: 1,
    auditionRequired: true,
    profile: { gender: "unspecified", ageRange: "unspecified", description: "" }
  },
  render: {
    compositionId: "StoryDiffVideo",
    codec: "h264",
    crf: 18,
    sourceBadgeMode: "friendly",
    previewScale: 0.5,
    previewCrf: 28
  },
  cover: DEFAULT_COVER_CONFIG,
  audio: {
    backgroundMusicVolume: 0.32,
    backgroundMusicDuckedVolume: 0.52,
    duckUnderVoiceDb: 8,
    duckAttackSeconds: 0.15,
    duckReleaseSeconds: 0.25,
    targetLufs: -16
  },
  models: {
    vision: "qwen4:35-a3b",
    visionContextWindow: 1_000_000,
    image: "qwen_image_2.1_int8_convrot",
    voice: "indextts"
  },
  qa: { requireContentReview: true }
} as const;

const EffectiveConfigObjectSchema = EffectiveConfigFields.superRefine((config, ctx) => {
  const video = config.video;
  const policy = video.durationPolicy;
  if (policy.maximumSeconds !== null && policy.maximumSeconds < policy.minimumSeconds) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["video", "durationPolicy", "maximumSeconds"],
      message: "maximumSeconds must be greater than or equal to minimumSeconds"
    });
  }
  if (policy.mode !== "fixed-range") return;
  if (video.targetMinSeconds === null || video.targetMaxSeconds === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["video", "durationPolicy", "mode"],
      message: "fixed-range duration policy requires targetMinSeconds and targetMaxSeconds"
    });
  } else if (video.targetMinSeconds >= video.targetMaxSeconds) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["video", "targetMaxSeconds"],
      message: "targetMaxSeconds must exceed targetMinSeconds"
    });
  }
});

export const EffectiveConfigSchema = z.preprocess(
  (value) => deepMerge(DEFAULT_CONFIG_OBJECT, value),
  EffectiveConfigObjectSchema
);

export type EffectiveConfig = z.infer<typeof EffectiveConfigSchema>;

type DeepPartial<T> = T extends (infer Item)[]
  ? Item[]
  : T extends object
    ? { [Key in keyof T]?: DeepPartial<T[Key]> }
    : T;

export type ConfigPatch = DeepPartial<EffectiveConfig>;
// Zod's deepPartial inference keeps nested defaults as required. The runtime
// schema is still the deep-partial validator, while this type describes the
// accepted patch shape accurately.
export const ConfigPatchSchema = EffectiveConfigFields.deepPartial() as unknown as z.ZodType<ConfigPatch>;

export const DEFAULT_CONFIG: EffectiveConfig = EffectiveConfigSchema.parse(
  DEFAULT_CONFIG_OBJECT
);

export const SCOPE_PRESETS: Record<"episode" | "arc", ConfigPatch> = {
  episode: {},
  arc: {}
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

# Story Diff Video Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立可运行的项目配置、Artifact Schema、状态机、确定性 CLI 和 Codex 技能安装机制。

**Architecture:** 使用 npm workspaces 组织 TypeScript 包；`@story-diff/core` 提供配置、Schema、状态与原子 I/O，`@story-diff/cli` 提供所有状态推进命令。阶段产物写入独立项目目录，CLI 是唯一允许修改 `state.json` 的组件。

**Tech Stack:** Node.js 22、TypeScript ESM、npm workspaces、Zod、Commander、Vitest、tsx。

**Spec:** `docs/superpowers/specs/2026-12-20-story-diff-video-repo-design.md`

## Global Constraints

- 默认视频参数：1920×1080、30fps、5–15 分钟。
- 默认片段规则：单段 3–8 秒、原片总占比不超过 20%、禁止连续原片镜头。
- JSON 是机器可信源；Markdown 不得替代 JSON。
- 同一问题最多自动修复 2 次，之后必须阻塞并报告。
- 测试必须离线运行，不依赖 GPU、IndexTTS 模型或 Remotion 浏览器。
- 未经用户明确要求，不创建 Git 提交。

---

### Task 1: Workspace and Configuration

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `packages/core/package.json`
- Create: `packages/core/src/config.ts`
- Create: `tests/config.test.ts`

**Interfaces:**
- Consumes: 无。
- Produces: `DEFAULT_CONFIG: EffectiveConfig`、`EffectiveConfig`、`ConfigPatch`、`mergeConfig(...patches: ConfigPatch[]): EffectiveConfig`。

- [ ] **Step 1: Write the failing configuration tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, mergeConfig } from "../packages/core/src/config";

describe("configuration", () => {
  it("uses the approved defaults", () => {
    expect(DEFAULT_CONFIG.video).toMatchObject({
      width: 1920,
      height: 1080,
      fps: 30,
      targetMinSeconds: 300,
      targetMaxSeconds: 900
    });
    expect(DEFAULT_CONFIG.clips).toMatchObject({
      minSeconds: 3,
      maxSeconds: 8,
      maxTotalRatio: 0.2,
      allowAdjacentOriginalClips: false
    });
    expect(DEFAULT_CONFIG.research.allowedAudioLicenses).toContain("CC-BY-4.0");
  });

  it("merges nested patches and replaces arrays", () => {
    const config = mergeConfig(
      { video: { fps: 25 }, research: { allowedAudioLicenses: ["CC0-1.0"] } },
      { video: { width: 1280 } },
      { video: { fps: 60 } }
    );

    expect(config.video).toMatchObject({ width: 1280, height: 1080, fps: 60 });
    expect(config.research.allowedAudioLicenses).toEqual(["CC0-1.0"]);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/config.test.ts`

Expected: FAIL because the workspace and configuration module do not exist.

- [ ] **Step 3: Create the workspace and configuration module**

Create `package.json`:

```json
{
  "name": "story-diff-video",
  "private": true,
  "type": "module",
  "workspaces": ["packages/*"],
  "scripts": {
    "story-diff": "tsx packages/cli/src/main.ts",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "export-schemas": "tsx packages/core/src/export-schemas.ts"
  },
  "dependencies": {
    "commander": "^13.1.0",
    "execa": "^9.5.2",
    "fast-glob": "^3.3.3",
    "zod": "^3.24.2"
  },
  "devDependencies": {
    "@types/node": "^22.13.1",
    "tsx": "^4.19.2",
    "typescript": "^5.7.3",
    "vitest": "^3.0.5",
    "zod-to-json-schema": "^3.24.5"
  }
}
```

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "jsx": "react-jsx",
    "types": ["node"]
  },
  "include": ["packages/**/*.ts", "packages/**/*.tsx", "templates/**/*.ts", "templates/**/*.tsx", "tests/**/*.ts"]
}
```

Create `vitest.config.ts`:

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"]
  }
});
```

Create `.gitignore`:

```text
node_modules/
projects/
.venv/
__pycache__/
.DS_Store
*.log
```

Create `packages/core/package.json`:

```json
{
  "name": "@story-diff/core",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  }
}
```

Create `packages/core/src/config.ts`:

```ts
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
```

- [ ] **Step 4: Install dependencies, run tests, and typecheck**

Run:

```bash
npm install
npm test -- tests/config.test.ts
npm run typecheck
```

Expected: the configuration tests pass and TypeScript reports no errors.

---

### Task 2: Source, Evidence, Research, and Diff Schemas

**Files:**
- Create: `packages/core/src/schemas/common.ts`
- Create: `packages/core/src/schemas/sources.ts`
- Create: `packages/core/src/schemas/evidence.ts`
- Create: `packages/core/src/schemas/index.ts`
- Create: `packages/core/src/export-schemas.ts`
- Create: `tests/evidence-schemas.test.ts`

**Interfaces:**
- Consumes: `zod`。
- Produces: `SourceManifestSchema`、`ResearchNotesSchema`、`EvidenceStoreSchema`、`DiffMatrixSchema`、`exportSchemas(outputDir: string): Promise<string[]>`。

- [ ] **Step 1: Write failing schema tests**

```ts
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exportSchemas } from "../packages/core/src/export-schemas";
import { DiffMatrixSchema } from "../packages/core/src/schemas";

describe("evidence and diff schemas", () => {
  it("requires evidence ids on verified diff cells", () => {
    const result = DiffMatrixSchema.safeParse({
      version: 1,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot",
        cells: {
          anime: { status: "verified", summary: "A", evidenceIds: [] },
          manga: { status: "not_covered", summary: "缺少漫画", evidenceIds: [] },
          novel: { status: "not_covered", summary: "缺少小说", evidenceIds: [] }
        },
        differenceSummary: "A",
        evidenceIds: []
      }],
      coverage: { anime: true, manga: false, novel: false },
      gaps: ["缺少漫画与小说"]
    });
    expect(result.success).toBe(false);
  });

  it("exports JSON Schema files", async () => {
    const outputDir = await mkdtemp(path.join(tmpdir(), "story-diff-schemas-"));
    const files = await exportSchemas(outputDir);
    expect(files).toContain("source-manifest.schema.json");
    expect(files).toContain("diff-matrix.schema.json");
    const text = await readFile(path.join(outputDir, "diff-matrix.schema.json"), "utf8");
    expect(JSON.parse(text).type).toBe("object");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/evidence-schemas.test.ts`

Expected: FAIL because the schema modules do not exist.

- [ ] **Step 3: Implement the schemas**

Create `packages/core/src/schemas/common.ts`:

```ts
import { z } from "zod";

export const StageIdSchema = z.enum([
  "init", "intake", "research", "diff_matrix", "plan", "script", "storyboard",
  "assets", "voiceover", "subtitles", "timeline", "render", "release_qa"
]);
export const GateIdSchema = z.enum(["topic", "script", "render"]);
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
```

Create `packages/core/src/schemas/sources.ts`:

```ts
import { z } from "zod";
import { MediumSchema } from "./common";

export const SourceKindSchema = z.enum([
  "anime_video", "anime_subtitle", "manga", "novel", "audio", "reference", "unknown"
]);
export type SourceKind = z.infer<typeof SourceKindSchema>;

export const SourceEntrySchema = z.object({
  id: z.string().min(1),
  kind: SourceKindSchema,
  relativePath: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  metadata: z.record(z.unknown())
}).strict();

export const GapSchema = z.object({
  id: z.string().min(1),
  medium: MediumSchema.optional(),
  code: z.string().min(1),
  description: z.string().min(1),
  blocking: z.boolean()
}).strict();

export const SourceManifestSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string().datetime(),
  sources: z.array(SourceEntrySchema),
  gaps: z.array(GapSchema)
}).strict();

export type SourceManifest = z.infer<typeof SourceManifestSchema>;
```

Create `packages/core/src/schemas/evidence.ts`:

```ts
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
```

Create `packages/core/src/schemas/index.ts` with the current exports and later tasks append to it:

```ts
export * from "./common";
export * from "./sources";
export * from "./evidence";
```

Create `packages/core/src/export-schemas.ts`:

```ts
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { zodToJsonSchema } from "zod-to-json-schema";
import {
  DiffMatrixSchema,
  ResearchNotesSchema,
  SourceManifestSchema
} from "./schemas/index";

const EXPORTS = {
  "source-manifest.schema.json": SourceManifestSchema,
  "research-notes.schema.json": ResearchNotesSchema,
  "diff-matrix.schema.json": DiffMatrixSchema
} as const;

export async function exportSchemas(outputDir: string): Promise<string[]> {
  await mkdir(outputDir, { recursive: true });
  const files: string[] = [];
  for (const [name, schema] of Object.entries(EXPORTS)) {
    const json = zodToJsonSchema(schema);
    await writeFile(path.join(outputDir, name), `${JSON.stringify(json, null, 2)}\n`, "utf8");
    files.push(name);
  }
  return files;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outputDir = path.resolve(process.cwd(), "schemas");
  exportSchemas(outputDir).then((files) => {
    console.log(`Exported ${files.length} schema files to ${outputDir}`);
  });
}
```

- [ ] **Step 4: Run schema tests and typecheck**

Run:

```bash
npm test -- tests/evidence-schemas.test.ts
npm run typecheck
```

Expected: both tests pass and typecheck succeeds.

---

### Task 3: Creative, Asset, Timing, Timeline, and QA Schemas

**Files:**
- Create: `packages/core/src/schemas/creative.ts`
- Create: `packages/core/src/schemas/assets.ts`
- Modify: `packages/core/src/schemas/index.ts`
- Modify: `packages/core/src/export-schemas.ts`
- Create: `tests/creative-assets-schemas.test.ts`

**Interfaces:**
- Consumes: `common.ts` 中的 `EvidenceStatusSchema`、`LocatorSchema`、`MediumSchema`、`QaIssueSchema`。
- Produces: `EpisodePlanSchema`、`ScriptSchema`、`StoryboardSchema`、`AssetManifestSchema`、`VoiceTimingSchema`、`SubtitleFileSchema`、`TimelineSchema`、`QaReportSchema`。

- [ ] **Step 1: Write failing tests for fact and timeline constraints**

```ts
import { describe, expect, it } from "vitest";
import {
  ScriptSchema,
  TimelineSchema
} from "../packages/core/src/schemas";

describe("creative and asset schemas", () => {
  it("rejects a factual beat without evidence", () => {
    const result = ScriptSchema.safeParse({
      version: 1,
      title: "测试",
      thesis: "测试",
      beats: [{
        id: "b1",
        order: 0,
        text: "动画修改了这段剧情。",
        claimType: "factual",
        plannedSeconds: 10,
        evidenceIds: [],
        visualIntent: "对比",
        spoiler: false
      }]
    });
    expect(result.success).toBe(false);
  });

  it("rejects a timeline shot whose end time is not after its start", () => {
    const result = TimelineSchema.safeParse({
      version: 1,
      width: 1920,
      height: 1080,
      fps: 30,
      durationSeconds: 5,
      shots: [{
        id: "s1",
        beatId: "b1",
        order: 0,
        startSeconds: 2,
        endSeconds: 2,
        visual: { type: "chapter_card", title: "开场" },
        assetIds: [],
        subtitleCueIds: [],
        aiLabel: null
      }],
      subtitles: [],
      clipStats: {
        originalClipSeconds: 0,
        totalDurationSeconds: 5,
        totalRatio: 0,
        violations: []
      }
    });
    expect(result.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/creative-assets-schemas.test.ts`

Expected: FAIL because the schemas are not exported.

- [ ] **Step 3: Implement the remaining schemas**

Create `packages/core/src/schemas/creative.ts`:

```ts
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
```

Create `packages/core/src/schemas/assets.ts`:

```ts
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
  provenance: AssetProvenanceSchema
}).strict();

export const MissingAssetSchema = z.object({
  shotId: z.string().min(1),
  reason: z.string().min(1)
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
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  durationSeconds: z.number().positive(),
  status: z.enum(["ok", "failed"]),
  error: z.string().optional()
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
  totalDurationSeconds: z.number().nonnegative()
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

export const TimelineSchema = z.object({
  version: z.literal(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().positive(),
  durationSeconds: z.number().positive(),
  shots: z.array(TimelineShotSchema),
  subtitles: z.array(SubtitleCueSchema),
  clipStats: ClipStatsSchema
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
export type SubtitleFile = z.infer<typeof SubtitleFileSchema>;
export type Timeline = z.infer<typeof TimelineSchema>;
export type QaReport = z.infer<typeof QaReportSchema>;
```

Update `packages/core/src/schemas/index.ts`:

```ts
export * from "./common";
export * from "./sources";
export * from "./evidence";
export * from "./creative";
export * from "./assets";
```

Update `packages/core/src/export-schemas.ts` to export all artifact schemas:

```ts
import {
  AssetManifestSchema,
  DiffMatrixSchema,
  EpisodePlanSchema,
  QaReportSchema,
  ResearchNotesSchema,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceTimingSchema
} from "./schemas/index";

export const EXPORTS = {
  "source-manifest.schema.json": SourceManifestSchema,
  "research-notes.schema.json": ResearchNotesSchema,
  "diff-matrix.schema.json": DiffMatrixSchema,
  "episode-plan.schema.json": EpisodePlanSchema,
  "script.schema.json": ScriptSchema,
  "storyboard.schema.json": StoryboardSchema,
  "asset-manifest.schema.json": AssetManifestSchema,
  "voice-timing.schema.json": VoiceTimingSchema,
  "subtitles.schema.json": SubtitleFileSchema,
  "timeline.schema.json": TimelineSchema,
  "qa-report.schema.json": QaReportSchema
} as const;
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/creative-assets-schemas.test.ts tests/evidence-schemas.test.ts
npm run typecheck
```

Expected: all tests pass and typecheck succeeds.

---

### Task 4: Project State Machine and Atomic I/O

**Files:**
- Create: `packages/core/src/io.ts`
- Create: `packages/core/src/state.ts`
- Create: `packages/core/src/index.ts`
- Create: `tests/state.test.ts`

**Interfaces:**
- Consumes: `StageIdSchema`、`GateIdSchema`、`QaIssueSchema`。
- Produces: `STAGE_ORDER`、`STAGE_DEPENDENCIES`、`GATE_STAGE`、`STAGE_REQUIRED_GATES`、`STAGE_ARTIFACT_PATHS`、`ProjectStateSchema`、`createInitialState`、`completeStage`、`approveGate`、`isGateValid`、`canStartStage`、`recordStageFailure`、`readJsonFile`、`readJsonFileWithFallback`、`writeJsonAtomic`、`sha256File`。

- [ ] **Step 1: Write failing state transition tests**

```ts
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  approveGate,
  completeStage,
  createInitialState,
  isGateValid
} from "../packages/core/src/state";
import { readJsonFileWithFallback, writeJsonAtomic } from "../packages/core/src/io";

describe("project state machine", () => {
  it("invalidates downstream stages and gates after an upstream change", () => {
    let state = createInitialState("demo", "2026-12-20T00:00:00.000Z");
    state = completeStage(state, "intake", {
      artifactPaths: ["sources/source-manifest.json"],
      artifactHashes: { "sources/source-manifest.json": "a".repeat(64) },
      now: "2026-12-20T00:01:00.000Z"
    });
    state = completeStage(state, "research", {
      artifactPaths: ["research/notes.json"],
      artifactHashes: { "research/notes.json": "b".repeat(64) },
      now: "2026-12-20T00:02:00.000Z"
    });
    state = completeStage(state, "diff_matrix", {
      artifactPaths: ["analysis/diff-matrix.json"],
      artifactHashes: { "analysis/diff-matrix.json": "c".repeat(64) },
      now: "2026-12-20T00:03:00.000Z"
    });
    state = completeStage(state, "plan", {
      artifactPaths: ["creative/plan.json"],
      artifactHashes: { "creative/plan.json": "d".repeat(64) },
      now: "2026-12-20T00:04:00.000Z"
    });
    state = approveGate(state, "topic", "2026-12-20T00:05:00.000Z");
    state = completeStage(state, "script", {
      artifactPaths: ["creative/script.json"],
      artifactHashes: { "creative/script.json": "e".repeat(64) },
      now: "2026-12-20T00:06:00.000Z"
    });

    expect(isGateValid(state, "topic")).toBe(true);

    state = completeStage(state, "plan", {
      artifactPaths: ["creative/plan.json"],
      artifactHashes: { "creative/plan.json": "f".repeat(64) },
      now: "2026-12-20T00:07:00.000Z"
    });

    expect(state.stages.script.status).toBe("stale");
    expect(isGateValid(state, "topic")).toBe(false);
  });

  it("writes JSON atomically and leaves the previous file when validation fails", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-io-"));
    const target = path.join(dir, "state.json");
    const schema = z.object({ value: z.number() });
    await writeJsonAtomic(target, { value: 1 }, schema);
    await expect(writeJsonAtomic(target, { value: "bad" }, schema)).rejects.toThrow();
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ value: 1 });
    expect(JSON.parse(await readFile(`${target}.last-good`, "utf8"))).toEqual({ value: 1 });
  });

  it("recovers a corrupted primary JSON file from its last good backup", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-io-"));
    const target = path.join(dir, "state.json");
    const schema = z.object({ value: z.number() });
    await writeJsonAtomic(target, { value: 1 }, schema);
    await writeFile(target, "{broken", "utf8");

    await expect(readJsonFileWithFallback(target, schema)).resolves.toEqual({ value: 1 });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ value: 1 });
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/state.test.ts`

Expected: FAIL because the state and I/O modules do not exist.

- [ ] **Step 3: Implement atomic I/O and state transitions**

Create `packages/core/src/io.ts`:

```ts
import { createHash, randomUUID } from "node:crypto";
import { copyFile, readFile, rename, rm, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { ZodType } from "zod";

export async function sha256File(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  return createHash("sha256").update(content).digest("hex");
}

export async function readJsonFile<T>(filePath: string, schema: ZodType<T>): Promise<T> {
  return schema.parse(JSON.parse(await readFile(filePath, "utf8")));
}

export async function readJsonFileWithFallback<T>(
  filePath: string,
  schema: ZodType<T>
): Promise<T> {
  try {
    return await readJsonFile(filePath, schema);
  } catch (primaryError) {
    try {
      const recovered = await readJsonFile(`${filePath}.last-good`, schema);
      await writeJsonAtomic(filePath, recovered, schema);
      return recovered;
    } catch {
      throw primaryError;
    }
  }
}

export async function writeJsonAtomic<T>(
  filePath: string,
  value: unknown,
  schema: ZodType<T>
): Promise<T> {
  const parsed = schema.parse(value);
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  const backupPath = `${filePath}.last-good`;
  const backupTempPath = `${backupPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    await rename(tempPath, filePath);
    await copyFile(filePath, backupTempPath);
    await rename(backupTempPath, backupPath);
    return parsed;
  } catch (error) {
    await rm(tempPath, { force: true });
    await rm(backupTempPath, { force: true });
    throw error;
  }
}
```

Create `packages/core/src/state.ts`:

```ts
import { z } from "zod";
import { GateIdSchema, StageIdSchema } from "./schemas/common";

export const STAGE_ORDER = [
  "init", "intake", "research", "diff_matrix", "plan", "script", "storyboard",
  "assets", "voiceover", "subtitles", "timeline", "render", "release_qa"
] as const;

export const STAGE_DEPENDENCIES: Record<z.infer<typeof StageIdSchema>, z.infer<typeof StageIdSchema>[]> = {
  init: [],
  intake: ["init"],
  research: ["intake"],
  diff_matrix: ["research"],
  plan: ["diff_matrix"],
  script: ["plan"],
  storyboard: ["script"],
  assets: ["storyboard"],
  voiceover: ["script"],
  subtitles: ["voiceover"],
  timeline: ["assets", "subtitles"],
  render: ["timeline"],
  release_qa: ["render"]
};

export const GATE_STAGE = {
  topic: "plan",
  script: "script",
  render: "timeline"
} as const;

export const STAGE_REQUIRED_GATES: Partial<Record<z.infer<typeof StageIdSchema>, Array<keyof typeof GATE_STAGE>>> = {
  script: ["topic"],
  storyboard: ["script"],
  voiceover: ["script"],
  render: ["render"]
};

export const STAGE_ARTIFACT_PATHS = {
  init: "project.json",
  intake: "sources/source-manifest.json",
  research: "research/notes.json",
  diff_matrix: "analysis/diff-matrix.json",
  plan: "creative/plan.json",
  script: "creative/script.json",
  storyboard: "creative/storyboard.json",
  assets: "assets/asset-manifest.json",
  voiceover: "assets/voice-timing.json",
  subtitles: "assets/subtitles.json",
  timeline: "render/timeline.json",
  render: "render/final.mp4",
  release_qa: "reports/qa-report.json"
} as const;

export const StageStatusSchema = z.enum(["pending", "in_progress", "complete", "stale", "blocked"]);
export const StageRecordSchema = z.object({
  status: StageStatusSchema,
  revision: z.number().int().nonnegative(),
  artifactPaths: z.array(z.string()),
  artifactHashes: z.record(z.string()),
  retryCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  updatedAt: z.string().datetime()
}).strict();

export const GateRecordSchema = z.object({
  status: z.enum(["pending", "approved", "invalid"]),
  approvedRevision: z.number().int().nonnegative().nullable(),
  approvedAt: z.string().datetime().nullable()
}).strict();

const StageRecordsSchema = z.object({
  init: StageRecordSchema,
  intake: StageRecordSchema,
  research: StageRecordSchema,
  diff_matrix: StageRecordSchema,
  plan: StageRecordSchema,
  script: StageRecordSchema,
  storyboard: StageRecordSchema,
  assets: StageRecordSchema,
  voiceover: StageRecordSchema,
  subtitles: StageRecordSchema,
  timeline: StageRecordSchema,
  render: StageRecordSchema,
  release_qa: StageRecordSchema
}).strict();

const GateRecordsSchema = z.object({
  topic: GateRecordSchema,
  script: GateRecordSchema,
  render: GateRecordSchema
}).strict();

export const ProjectStateSchema = z.object({
  version: z.literal(1),
  projectId: z.string().min(1),
  stages: StageRecordsSchema,
  gates: GateRecordsSchema,
  updatedAt: z.string().datetime()
}).strict();

export type StageId = z.infer<typeof StageIdSchema>;
export type GateId = z.infer<typeof GateIdSchema>;
export type ProjectState = z.infer<typeof ProjectStateSchema>;

export function createInitialState(projectId: string, now = new Date().toISOString()): ProjectState {
  const stages = Object.fromEntries(STAGE_ORDER.map((stage) => [stage, {
    status: stage === "init" ? "complete" : "pending",
    revision: stage === "init" ? 1 : 0,
    artifactPaths: stage === "init" ? [STAGE_ARTIFACT_PATHS.init] : [],
    artifactHashes: {},
    retryCount: 0,
    lastError: null,
    updatedAt: now
  }])) as ProjectState["stages"];

  return ProjectStateSchema.parse({
    version: 1,
    projectId,
    stages,
    gates: {
      topic: { status: "pending", approvedRevision: null, approvedAt: null },
      script: { status: "pending", approvedRevision: null, approvedAt: null },
      render: { status: "pending", approvedRevision: null, approvedAt: null }
    },
    updatedAt: now
  });
}

function isDownstream(upstream: StageId, candidate: StageId): boolean {
  if (upstream === candidate) return false;
  return STAGE_DEPENDENCIES[candidate].some(
    (dependency) => dependency === upstream || isDownstream(upstream, dependency)
  );
}

export function isGateValid(state: ProjectState, gateId: GateId): boolean {
  const gate = state.gates[gateId];
  const stage = state.stages[GATE_STAGE[gateId]];
  return gate.status === "approved" &&
    stage.status === "complete" &&
    gate.approvedRevision === stage.revision;
}

export function canStartStage(state: ProjectState, stage: StageId): boolean {
  const dependenciesReady = STAGE_DEPENDENCIES[stage].every(
    (dependency) => state.stages[dependency].status === "complete"
  );
  const gatesReady = (STAGE_REQUIRED_GATES[stage] ?? []).every(
    (gateId) => isGateValid(state, gateId)
  );
  return dependenciesReady && gatesReady;
}

function invalidateGatesForStage(state: ProjectState, stage: StageId): void {
  for (const [gateId, gateStage] of Object.entries(GATE_STAGE) as Array<[GateId, StageId]>) {
    if (gateStage === stage || isDownstream(stage, gateStage)) {
      state.gates[gateId] = { status: "invalid", approvedRevision: null, approvedAt: null };
    }
  }
}

export function completeStage(
  currentState: ProjectState,
  stage: StageId,
  input: {
    artifactPaths: string[];
    artifactHashes: Record<string, string>;
    now?: string;
  }
): ProjectState {
  if (!canStartStage(currentState, stage)) {
    throw new Error(`Stage ${stage} cannot start before its dependencies and gates are complete`);
  }
  const state = structuredClone(currentState);
  const now = input.now ?? new Date().toISOString();
  const previous = state.stages[stage];
  const unchanged = previous.status === "complete" &&
    JSON.stringify(previous.artifactHashes) === JSON.stringify(input.artifactHashes);
  if (unchanged) return currentState;

  state.stages[stage] = {
    status: "complete",
    revision: previous.revision + 1,
    artifactPaths: input.artifactPaths,
    artifactHashes: input.artifactHashes,
    retryCount: 0,
    lastError: null,
    updatedAt: now
  };

  for (const candidate of STAGE_ORDER) {
    if (isDownstream(stage, candidate) && state.stages[candidate].status === "complete") {
      state.stages[candidate] = {
        ...state.stages[candidate],
        status: "stale",
        updatedAt: now
      };
    }
  }
  invalidateGatesForStage(state, stage);
  state.updatedAt = now;
  return ProjectStateSchema.parse(state);
}

export function approveGate(state: ProjectState, gateId: GateId, now = new Date().toISOString()): ProjectState {
  const stageId = GATE_STAGE[gateId];
  const stage = state.stages[stageId];
  if (stage.status !== "complete") {
    throw new Error(`Gate ${gateId} requires stage ${stageId} to be complete`);
  }
  const next = structuredClone(state);
  next.gates[gateId] = {
    status: "approved",
    approvedRevision: stage.revision,
    approvedAt: now
  };
  next.updatedAt = now;
  return ProjectStateSchema.parse(next);
}

export function recordStageFailure(
  state: ProjectState,
  stage: StageId,
  message: string,
  maxAutoAttempts = 2,
  now = new Date().toISOString()
): ProjectState {
  const next = structuredClone(state);
  const record = next.stages[stage];
  const retryCount = record.retryCount + 1;
  next.stages[stage] = {
    ...record,
    retryCount,
    lastError: message,
    status: retryCount > maxAutoAttempts ? "blocked" : "in_progress",
    updatedAt: now
  };
  next.updatedAt = now;
  return ProjectStateSchema.parse(next);
}
```

Create `packages/core/src/index.ts`:

```ts
export * from "./config";
export * from "./io";
export * from "./state";
export * from "./schemas";
```

- [ ] **Step 4: Run state tests and typecheck**

Run:

```bash
npm test -- tests/state.test.ts
npm run typecheck
```

Expected: both state tests pass and typecheck succeeds.

---

### Task 5: Project Lifecycle CLI

**Files:**
- Create: `packages/cli/package.json`
- Create: `packages/cli/src/project-service.ts`
- Create: `packages/cli/src/main.ts`
- Create: `tests/project-service.test.ts`
- Create: `tests/cli.test.ts`

**Interfaces:**
- Consumes: `@story-diff/core` 的配置、Schema、状态和 I/O 接口。
- Produces: `initProject(input)`、`readProject(projectDir)`、`reconfigureProject(projectDir)`、`completeProjectStage(projectDir, stage, artifactPaths?)`、`validateProjectStage(projectDir, stage)`、`approveProjectGate(projectDir, gateId)`、`recordProjectStageFailure(projectDir, stage, message)`。

- [ ] **Step 1: Write failing project lifecycle tests**

```ts
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  approveProjectGate,
  completeProjectStage,
  initProject,
  readProject,
  recordProjectStageFailure
} from "../packages/cli/src/project-service";

const sourceManifest = {
  version: 1,
  generatedAt: "2026-12-20T00:00:00.000Z",
  sources: [
    {
      id: "src_anime", kind: "anime_video", relativePath: "sources/anime/ep01.mp4",
      sizeBytes: 1, sha256: "a".repeat(64), metadata: {}
    },
    {
      id: "src_manga", kind: "manga", relativePath: "sources/manga/page1.png",
      sizeBytes: 1, sha256: "b".repeat(64), metadata: {}
    }
  ],
  gaps: [{ id: "g1", code: "missing_novel", description: "缺少小说", blocking: false }]
};

const plan = {
  version: 1,
  options: [
    { id: "o1", title: "A", thesis: "A", angle: "A", outline: ["a", "b"], estimatedSeconds: 600, evidenceIds: ["e1"], risks: [] },
    { id: "o2", title: "B", thesis: "B", angle: "B", outline: ["a", "b"], estimatedSeconds: 600, evidenceIds: ["e1"], risks: [] },
    { id: "o3", title: "C", thesis: "C", angle: "C", outline: ["a", "b"], estimatedSeconds: 600, evidenceIds: ["e1"], risks: [] }
  ],
  selectedOptionId: "o1"
};

describe("project service", () => {
  it("initializes a project and completes validated stages", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    await initProject({ projectDir, workTitle: "测试作品", scope: "episode", scopeLabel: "第 1 集" });
    const manifestPath = path.join(projectDir, "sources/source-manifest.json");
    await writeFile(manifestPath, JSON.stringify(sourceManifest), "utf8");
    await completeProjectStage(projectDir, "intake");
    const project = await readProject(projectDir);
    expect(project.state.stages.intake.status).toBe("complete");

    const researchPath = path.join(projectDir, "research/notes.json");
    await writeFile(researchPath, JSON.stringify({ version: 1, notes: [] }), "utf8");
    await completeProjectStage(projectDir, "research");

    await writeFile(path.join(projectDir, "analysis/evidence.json"), JSON.stringify({
      version: 1,
      items: [
        {
          id: "e1", claim: "动画存在对峙", medium: "anime", status: "verified",
          locators: [{ sourceId: "src_anime", type: "time", startSeconds: 0, endSeconds: 2 }]
        },
        {
          id: "e2", claim: "漫画没有对峙", medium: "manga", status: "verified",
          locators: [{ sourceId: "src_manga", type: "page", page: 1 }]
        }
      ]
    }), "utf8");

    const matrixPath = path.join(projectDir, "analysis/diff-matrix.json");
    await writeFile(matrixPath, JSON.stringify({
      version: 1,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot",
        cells: {
          anime: { status: "verified", summary: "动画有对峙", evidenceIds: ["e1"] },
          manga: { status: "verified", summary: "漫画无对峙", evidenceIds: ["e2"] },
          novel: { status: "not_covered", summary: "缺少小说", evidenceIds: [] }
        },
        differenceSummary: "动画新增对峙",
        evidenceIds: ["e1", "e2"]
      }],
      coverage: { anime: true, manga: true, novel: false },
      gaps: ["缺少小说"]
    }), "utf8");
    await completeProjectStage(projectDir, "diff_matrix");

    const planPath = path.join(projectDir, "creative/plan.json");
    await writeFile(planPath, JSON.stringify(plan), "utf8");
    await completeProjectStage(projectDir, "plan");
    await approveProjectGate(projectDir, "topic");
    expect((await readProject(projectDir)).state.gates.topic.status).toBe("approved");
  });

  it("recovers state from the last good backup when state.json is corrupted", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    const initialized = await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集"
    });
    await writeFile(path.join(projectDir, "state.json"), "{not-json", "utf8");

    const recovered = await readProject(projectDir);
    expect(recovered.state).toEqual(initialized.state);
    expect(JSON.parse(await readFile(path.join(projectDir, "state.json"), "utf8")))
      .toEqual(initialized.state);
  });

  it("blocks a stage after three recorded failures", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-project-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集"
    });

    const first = await recordProjectStageFailure(projectDir, "intake", "第一次失败");
    expect(first.stages.intake).toMatchObject({ status: "in_progress", retryCount: 1 });
    await recordProjectStageFailure(projectDir, "intake", "第二次失败");
    const third = await recordProjectStageFailure(projectDir, "intake", "第三次失败");
    expect(third.stages.intake).toMatchObject({ status: "blocked", retryCount: 3 });
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/project-service.test.ts`

Expected: FAIL because the CLI project service does not exist.

- [ ] **Step 3: Implement project service and CLI**

Create `packages/cli/package.json`:

```json
{
  "name": "@story-diff/cli",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/main.ts"
  },
  "dependencies": {
    "@story-diff/core": "*",
    "commander": "^13.1.0"
  }
}
```

Create `packages/cli/src/project-service.ts`:

```ts
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  AssetManifestSchema,
  ConfigPatchSchema,
  DiffMatrixSchema,
  EffectiveConfigSchema,
  EpisodePlanSchema,
  GATE_STAGE,
  ProjectStateSchema,
  QaReportSchema,
  ResearchNotesSchema,
  SCOPE_PRESETS,
  STAGE_ARTIFACT_PATHS,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceTimingSchema,
  approveGate,
  canStartStage,
  completeStage,
  createInitialState,
  mergeConfig,
  readJsonFile,
  readJsonFileWithFallback,
  recordStageFailure,
  sha256File,
  writeJsonAtomic,
  type ConfigPatch,
  type GateId,
  type ProjectState,
  type StageId
} from "@story-diff/core";

const PROJECT_DIRS = [
  "sources", "research", "analysis/source-index", "creative",
  "assets", "render", "reports", "release"
];

export const ProjectInputSchema = z.object({
  version: z.literal(1),
  projectId: z.string().min(1),
  workTitle: z.string().min(1),
  scope: z.enum(["episode", "arc"]),
  scopeLabel: z.string().min(1),
  configOverrides: ConfigPatchSchema,
  createdAt: z.string().datetime()
}).strict();

export type ProjectInput = z.infer<typeof ProjectInputSchema>;

export const STAGE_SCHEMAS = {
  intake: SourceManifestSchema,
  research: ResearchNotesSchema,
  diff_matrix: DiffMatrixSchema,
  plan: EpisodePlanSchema,
  script: ScriptSchema,
  storyboard: StoryboardSchema,
  assets: AssetManifestSchema,
  voiceover: VoiceTimingSchema,
  subtitles: SubtitleFileSchema,
  timeline: TimelineSchema,
  release_qa: QaReportSchema
} as const;

function slugify(input: string): string {
  const slug = input.trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "project";
}

export async function initProject(input: {
  projectDir: string;
  workTitle: string;
  scope: "episode" | "arc";
  scopeLabel?: string;
  configOverrides?: ConfigPatch;
}): Promise<{ project: ProjectInput; state: ProjectState }> {
  const projectDir = path.resolve(input.projectDir);
  await mkdir(projectDir, { recursive: true });
  await Promise.all(PROJECT_DIRS.map((dir) => mkdir(path.join(projectDir, dir), { recursive: true })));

  const now = new Date().toISOString();
  const project = ProjectInputSchema.parse({
    version: 1,
    projectId: slugify(path.basename(projectDir)),
    workTitle: input.workTitle,
    scope: input.scope,
    scopeLabel: input.scopeLabel ?? (input.scope === "episode" ? "单集" : "篇章"),
    configOverrides: ConfigPatchSchema.parse(input.configOverrides ?? {}),
    createdAt: now
  });
  const config = mergeConfig(SCOPE_PRESETS[input.scope], project.configOverrides);
  const state = createInitialState(project.projectId, now);

  await writeJsonAtomic(path.join(projectDir, "project.json"), project, ProjectInputSchema);
  await writeJsonAtomic(
    path.join(projectDir, "config.effective.json"),
    config,
    EffectiveConfigSchema
  );
  await writeJsonAtomic(path.join(projectDir, "state.json"), state, ProjectStateSchema);
  return { project, state };
}

export async function readProject(projectDir: string): Promise<{
  project: ProjectInput;
  config: ReturnType<typeof mergeConfig>;
  state: ProjectState;
}> {
  const root = path.resolve(projectDir);
  const [project, config, state] = await Promise.all([
    readJsonFile(path.join(root, "project.json"), ProjectInputSchema),
    readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema),
    readJsonFileWithFallback(path.join(root, "state.json"), ProjectStateSchema)
  ]);
  return { project, config, state };
}

export async function reconfigureProject(projectDir: string): Promise<ReturnType<typeof mergeConfig>> {
  const root = path.resolve(projectDir);
  const project = await readJsonFile(path.join(root, "project.json"), ProjectInputSchema);
  const config = mergeConfig(SCOPE_PRESETS[project.scope], project.configOverrides);
  await writeJsonAtomic(
    path.join(root, "config.effective.json"),
    config,
    EffectiveConfigSchema
  );
  return config;
}

function artifactRelativePath(projectDir: string, filePath: string): string {
  const relative = path.relative(projectDir, path.resolve(projectDir, filePath));
  if (relative.startsWith("..")) {
    throw new Error(`Artifact must be inside project directory: ${filePath}`);
  }
  return relative.split(path.sep).join("/");
}

export async function validateProjectStage(
  projectDir: string,
  stage: StageId,
  artifactPath: string = STAGE_ARTIFACT_PATHS[stage]
): Promise<{ relativePath: string; hash: string }> {
  const root = path.resolve(projectDir);
  const absolutePath = path.resolve(root, artifactPath);
  await access(absolutePath);
  if (stage === "render") {
    return { relativePath: artifactRelativePath(root, absolutePath), hash: await sha256File(absolutePath) };
  }
  const schema = (STAGE_SCHEMAS as Record<string, z.ZodTypeAny | undefined>)[stage];
  if (schema) await readJsonFile(absolutePath, schema);
  else JSON.parse(await readFile(absolutePath, "utf8"));
  return { relativePath: artifactRelativePath(root, absolutePath), hash: await sha256File(absolutePath) };
}

export async function completeProjectStage(
  projectDir: string,
  stage: StageId,
  artifactPaths?: string[]
): Promise<ProjectState> {
  const root = path.resolve(projectDir);
  const { state } = await readProject(root);
  if (!canStartStage(state, stage)) {
    throw new Error(`Stage ${stage} is blocked by incomplete dependencies or gates`);
  }
  const paths = artifactPaths?.length ? artifactPaths : [STAGE_ARTIFACT_PATHS[stage]];
  const validated = [];
  for (const artifactPath of paths) {
    validated.push(await validateProjectStage(root, stage, artifactPath));
  }
  const artifactPathsRelative = validated.map((item) => item.relativePath);
  const artifactHashes = Object.fromEntries(validated.map((item) => [item.relativePath, item.hash]));
  const nextState = completeStage(state, stage, {
    artifactPaths: artifactPathsRelative,
    artifactHashes
  });
  await writeJsonAtomic(path.join(root, "state.json"), nextState, ProjectStateSchema);
  return nextState;
}

export async function approveProjectGate(projectDir: string, gateId: GateId): Promise<ProjectState> {
  const root = path.resolve(projectDir);
  const { state } = await readProject(root);
  const stageId = GATE_STAGE[gateId];
  await validateProjectStage(root, stageId);
  if (gateId === "topic") {
    const plan = await readJsonFile(path.join(root, STAGE_ARTIFACT_PATHS.plan), EpisodePlanSchema);
    if (!plan.selectedOptionId || !plan.options.some((option) => option.id === plan.selectedOptionId)) {
      throw new Error("Topic gate requires a valid selectedOptionId");
    }
  }
  const nextState = approveGate(state, gateId);
  await writeJsonAtomic(path.join(root, "state.json"), nextState, ProjectStateSchema);
  return nextState;
}

export async function recordProjectStageFailure(
  projectDir: string,
  stage: StageId,
  message: string
): Promise<ProjectState> {
  const root = path.resolve(projectDir);
  const { state } = await readProject(root);
  const nextState = recordStageFailure(state, stage, message);
  await writeJsonAtomic(path.join(root, "state.json"), nextState, ProjectStateSchema);
  return nextState;
}
```

Create `packages/cli/src/main.ts`:

```ts
#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { Command, Help } from "commander";
import {
  approveProjectGate,
  completeProjectStage,
  initProject,
  reconfigureProject,
  recordProjectStageFailure,
  readProject,
  validateProjectStage
} from "./project-service";
import type { GateId, StageId } from "@story-diff/core";

const program = new Command();
program.name("story-diff").description("Story diff video production CLI");
program.configureHelp({
  subcommandTerm(command) {
    return Help.prototype.subcommandTerm.call(this, command).replace(" [options]", "");
  }
});

program.command("init <projectDir>")
  .requiredOption("--work <title>", "work title")
  .requiredOption("--scope <scope>", "episode or arc")
  .option("--scope-label <label>", "human-readable scope")
  .option("--config <file>", "JSON config overrides")
  .action(async (projectDir, options) => {
    if (options.scope !== "episode" && options.scope !== "arc") {
      throw new Error("--scope must be episode or arc");
    }
    const configOverrides = options.config
      ? JSON.parse(await readFile(options.config, "utf8"))
      : {};
    const result = await initProject({
      projectDir,
      workTitle: options.work,
      scope: options.scope,
      scopeLabel: options.scopeLabel,
      configOverrides
    });
    console.log(`Initialized ${result.project.projectId}`);
  });

program.command("status <projectDir>")
  .option("--json", "print JSON")
  .action(async (projectDir, options) => {
    const project = await readProject(projectDir);
    if (options.json) {
      console.log(JSON.stringify(project, null, 2));
      return;
    }
    for (const [stage, record] of Object.entries(project.state.stages)) {
      console.log(`${stage.padEnd(12)} ${record.status.padEnd(12)} rev=${record.revision}`);
    }
    for (const [gate, record] of Object.entries(project.state.gates)) {
      console.log(`gate:${gate.padEnd(8)} ${record.status}`);
    }
  });

program.command("validate <projectDir>")
  .requiredOption("--stage <stage>", "stage id")
  .action(async (projectDir, options) => {
    const result = await validateProjectStage(projectDir, options.stage as StageId);
    console.log(`Valid ${result.relativePath} (${result.hash})`);
  });

program.command("complete <projectDir> <stage>")
  .option("--artifact <path>", "artifact path, repeatable", (value, previous: string[]) => [...previous, value], [])
  .action(async (projectDir, stage, options) => {
    const next = await completeProjectStage(projectDir, stage as StageId, options.artifact);
    console.log(`Completed ${stage} at revision ${next.stages[stage as StageId].revision}`);
  });

program.command("reconfigure <projectDir>")
  .action(async (projectDir) => {
    await reconfigureProject(projectDir);
    console.log("Effective configuration updated");
  });

program.command("gate <projectDir> <gate>")
  .requiredOption("--approve", "approve the current stage revision")
  .action(async (projectDir, gate) => {
    const next = await approveProjectGate(projectDir, gate as GateId);
    console.log(`Gate ${gate} is ${next.gates[gate as GateId].status}`);
  });

program.command("fail <projectDir> <stage>")
  .requiredOption("--message <message>", "failure reason")
  .action(async (projectDir, stage, options) => {
    const next = await recordProjectStageFailure(
      projectDir,
      stage as StageId,
      options.message
    );
    const record = next.stages[stage as StageId];
    console.log(`Recorded failure for ${stage}: ${record.status} (attempt ${record.retryCount})`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
```

Create `tests/cli.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { execa } from "execa";

describe("cli", () => {
  it("prints help", async () => {
    const result = await execa("npm", ["run", "story-diff", "--", "--help"], { cwd: process.cwd() });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("init <projectDir>");
  });
});
```

- [ ] **Step 4: Run lifecycle tests, CLI test, and typecheck**

Run:

```bash
npm install
npm test -- tests/project-service.test.ts tests/cli.test.ts
npm run typecheck
```

Expected: both test files pass and typecheck succeeds.

---

### Task 6: Skill Installation and Orchestrator Entry

**Files:**
- Create: `packages/cli/src/install-skills.ts`
- Create: `skills/story-diff-video/SKILL.md`
- Create: `install.sh`
- Create: `README.md`
- Modify: `packages/cli/src/main.ts`
- Create: `tests/install-skills.test.ts`

**Interfaces:**
- Consumes: `skills/*/SKILL.md`。
- Produces: `installSkills({ repoRoot, codexHome, configDir, force }): Promise<string[]>` 和 `$story-diff-video` 顶层技能。

- [ ] **Step 1: Write failing installer tests**

```ts
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installSkills } from "../packages/cli/src/install-skills";

describe("installSkills", () => {
  it("links skill directories and records the repository root", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "story-diff-repo-"));
    const codexHome = await mkdtemp(path.join(tmpdir(), "story-diff-codex-"));
    const configDir = await mkdtemp(path.join(tmpdir(), "story-diff-config-"));
    const skillDir = path.join(root, "skills/demo-skill");
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: demo-skill\ndescription: demo\n---\n", "utf8");

    const installed = await installSkills({ repoRoot: root, codexHome, configDir });
    expect(installed).toEqual(["demo-skill"]);
    const config = JSON.parse(await readFile(path.join(configDir, "config.json"), "utf8"));
    expect(config.repoRoot).toBe(root);
  });

  it("does not overwrite a non-symlink destination", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "story-diff-repo-"));
    const codexHome = await mkdtemp(path.join(tmpdir(), "story-diff-codex-"));
    const configDir = await mkdtemp(path.join(tmpdir(), "story-diff-config-"));
    const source = path.join(root, "skills/demo-skill");
    const target = path.join(codexHome, "skills/demo-skill");
    await mkdir(source, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(path.join(source, "SKILL.md"), "---\nname: demo-skill\ndescription: demo\n---\n", "utf8");

    await expect(installSkills({ repoRoot: root, codexHome, configDir, force: true }))
      .rejects.toThrow("Refusing to replace non-symlink");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/install-skills.test.ts`

Expected: FAIL because the installer does not exist.

- [ ] **Step 3: Implement the installer and orchestrator skill**

Create `packages/cli/src/install-skills.ts`:

```ts
import { lstat, mkdir, readdir, readlink, realpath, symlink, unlink } from "node:fs/promises";
import path from "node:path";
import { writeJsonAtomic } from "@story-diff/core";
import { z } from "zod";

export async function installSkills(input: {
  repoRoot: string;
  codexHome: string;
  configDir: string;
  force?: boolean;
}): Promise<string[]> {
  const repoRoot = path.resolve(input.repoRoot);
  const skillsRoot = path.join(repoRoot, "skills");
  const targetRoot = path.join(path.resolve(input.codexHome), "skills");
  await mkdir(targetRoot, { recursive: true });

  const entries = await readdir(skillsRoot, { withFileTypes: true });
  const installed: string[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sourceDir = path.join(skillsRoot, entry.name);
    try {
      await lstat(path.join(sourceDir, "SKILL.md"));
    } catch {
      continue;
    }
    const target = path.join(targetRoot, entry.name);
    let targetExists = true;
    try {
      await lstat(target);
    } catch {
      targetExists = false;
    }

    if (targetExists) {
      const targetStat = await lstat(target);
      if (!targetStat.isSymbolicLink()) {
        throw new Error(`Refusing to replace non-symlink: ${target}`);
      }
      const resolvedTarget = await realpath(target);
      const resolvedSource = await realpath(sourceDir);
      if (resolvedTarget !== resolvedSource) {
        if (!input.force) throw new Error(`Skill already linked elsewhere: ${target}`);
        await unlink(target);
        await symlink(sourceDir, target, "dir");
      }
    } else {
      await symlink(sourceDir, target, "dir");
    }
    installed.push(entry.name);
  }

  await mkdir(path.resolve(input.configDir), { recursive: true });
  await writeJsonAtomic(
    path.join(path.resolve(input.configDir), "config.json"),
    { version: 1, repoRoot },
    z.object({ version: z.literal(1), repoRoot: z.string().min(1) }).strict()
  );
  return installed.sort();
}
```

Add the `install` command to `packages/cli/src/main.ts`:

```ts
import os from "node:os";
import path from "node:path";
import { installSkills } from "./install-skills";

program.command("install")
  .option("--codex-home <dir>", "Codex home", path.join(os.homedir(), ".codex"))
  .option("--config-dir <dir>", "config directory", path.join(os.homedir(), ".config/story-diff-video"))
  .option("--force", "replace symlinks that point to another checkout")
  .action(async (options) => {
    const installed = await installSkills({
      repoRoot: process.cwd(),
      codexHome: options.codexHome,
      configDir: options.configDir,
      force: options.force
    });
    console.log(`Installed skills: ${installed.join(", ")}`);
  });
```

Create `skills/story-diff-video/SKILL.md`:

```markdown
---
name: story-diff-video
description: "编排动画、漫画和小说差异解说视频的完整 agent loop：从素材登记到成片与发布包。"
---

# 动画差异解说总编排

## 入口

1. 读取项目当前状态：`npm run story-diff -- status <projectDir> --json`。
2. 根据 `state.json` 计算下一个可执行阶段；如果依赖或检查点未满足，先处理阻塞。
3. 从仓库 `skills/` 目录加载对应专业技能的 `SKILL.md` 并执行。
4. 用 `npm run story-diff -- complete <projectDir> <stage>` 校验并推进阶段，禁止手工把状态改为 `complete`。
5. 在 `topic`、`script`、`render` 三个人工检查点等待用户确认，再执行 `gate ... --approve`。

## 阶段路由

| 阶段 | 专业技能 | 检查点 |
| --- | --- | --- |
| intake | source-intake | 无 |
| research | canon-research | 无 |
| diff_matrix | diff-matrix | 无 |
| plan | episode-plan | topic |
| script | script-writer、fact-audit | script |
| storyboard | storyboard | 无 |
| assets | asset-builder | 无 |
| voiceover | voiceover-indextts | 无 |
| subtitles | subtitle-timing | 无 |
| timeline | remotion-compose 的前置校验 | render |
| render | remotion-compose | 无 |
| release_qa | release-qa | 无 |

## 硬性规则

- 任何事实性结论都必须绑定 `verified` 证据；缺失资料必须标记 `not_covered`。
- 动画原片单段 3–8 秒、总占比不超过 20%、不连续拼接；项目配置可覆盖。
- 每次自动修复失败后运行 `npm run story-diff -- fail <projectDir> <stage> --message "<原因>"` 记录；同一阶段第 3 次失败后状态变为 `blocked`，必须暂停并说明阻塞原因。
- 本地素材未经明确授权不得上传外部服务。
- 不自动发布到任何平台。
```

Create `install.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"
npm run story-diff -- install "$@"
```

Run `chmod +x install.sh`.

Create `README.md`:

````markdown
# Story Diff Video

面向 Codex 的动画、漫画和小说差异解说技能仓库。

## 当前能力

- 初始化项目工作区。
- 合并默认与项目配置。
- 校验 Artifact Schema。
- 通过 CLI 推进项目状态和人工检查点。
- 将顶层技能安装到 Codex 技能目录。

## 本地命令

```bash
npm install
npm test
npm run typecheck
npm run story-diff -- init ./projects/demo --work "示例作品" --scope episode --scope-label "第 1 集"
npm run story-diff -- status ./projects/demo
./install.sh
```

完整设计和后续阶段见 `docs/superpowers/specs/` 与 `docs/superpowers/plans/`。
````

- [ ] **Step 4: Run installer tests, full test suite, and typecheck**

Run:

```bash
npm test
npm run typecheck
```

Expected: all tests and typecheck pass; `skills/story-diff-video/SKILL.md` and `install.sh` exist.

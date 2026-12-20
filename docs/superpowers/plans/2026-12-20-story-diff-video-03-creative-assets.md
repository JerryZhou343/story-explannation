# Story Diff Video Creative and Assets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从差异矩阵生成可选选题、带事实约束的脚本和分镜，并构建符合片段规则与许可证规则的视觉和音频素材。

**Architecture:** `@story-diff/core` 提供选题、脚本、分镜、片段策略和许可证的语义验证；`@story-diff/media` 负责定位片段、FFmpeg 截片、漫画裁剪、原文核验、网络音频下载和素材清单构建。Codex 负责创意选择，CLI 只执行确定性构建和规则检查。

**Tech Stack:** Node.js 22、TypeScript、FFmpeg/ffprobe、sharp、execa、Zod、Vitest。

**Spec:** `docs/superpowers/specs/2026-12-20-story-diff-video-repo-design.md`

## Global Constraints

- 选题、脚本和分镜必须引用 `analysis/evidence.json` 中已存在的证据编号。
- 事实性脚本段落只能引用 `verified` 证据；`opinion` 和 `transition` 不冒充事实。
- 动画原片默认单段 3–8 秒、总占比不超过 20%、禁止相邻原片镜头；项目配置可覆盖。
- 小说原文必须与解析文本匹配，漫画裁剪必须保留来源页码。
- AI 画面只能作为解释型示意，并记录 `aiGenerated` 和可见标签。
- BGM/音效必须保存许可证、来源、作者和署名；许可证不明时阻止使用。
- 未经用户明确要求，不创建 Git 提交。

---

### Task 1: Episode Plan Validation and Topic Selection

**Files:**
- Create: `packages/core/src/creative.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `skills/episode-plan/SKILL.md`
- Create: `tests/episode-plan.test.ts`

**Interfaces:**
- Consumes: `EpisodePlan`、`EvidenceStore`、`EffectiveConfig`、`QaIssue`。
- Produces: `validateEpisodePlan(plan, evidence, config): QaIssue[]`。

- [ ] **Step 1: Write failing episode-plan tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { validateEpisodePlan } from "../packages/core/src/creative";

const evidence = {
  version: 1 as const,
  items: [{
    id: "e1",
    claim: "动画增加了一段原创对峙",
    medium: "anime" as const,
    status: "verified" as const,
    locators: [{ sourceId: "src_anime", type: "time" as const, startSeconds: 1, endSeconds: 5 }]
  }]
};

const basePlan = {
  version: 1 as const,
  selectedOptionId: null,
  options: [
    { id: "o1", title: "A", thesis: "A", angle: "A", outline: ["一", "二"], estimatedSeconds: 600, evidenceIds: ["e1"], risks: [] },
    { id: "o2", title: "B", thesis: "B", angle: "B", outline: ["一", "二"], estimatedSeconds: 600, evidenceIds: ["e1"], risks: [] },
    { id: "o3", title: "C", thesis: "C", angle: "C", outline: ["一", "二"], estimatedSeconds: 600, evidenceIds: ["e1"], risks: [] }
  ]
};

describe("episode plan validation", () => {
  it("accepts three valid options", () => {
    expect(validateEpisodePlan(basePlan, evidence, DEFAULT_CONFIG)).toEqual([]);
  });

  it("rejects duplicate ids, unknown evidence, and out-of-range duration", () => {
    const issues = validateEpisodePlan({
      ...basePlan,
      options: [
        { ...basePlan.options[0]!, id: "dup", estimatedSeconds: 60, evidenceIds: ["missing"] },
        { ...basePlan.options[1]!, id: "dup" },
        basePlan.options[2]!
      ]
    }, evidence, DEFAULT_CONFIG);
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["duplicate_option_id", "unknown_evidence", "duration_out_of_range"])
    );
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/episode-plan.test.ts`

Expected: FAIL because `validateEpisodePlan` does not exist.

- [ ] **Step 3: Implement episode-plan validation and skill contract**

Create `packages/core/src/creative.ts`:

```ts
import type {
  EffectiveConfig,
  EpisodePlan,
  EvidenceStore,
  QaIssue
} from "./index";

export function validateEpisodePlan(
  plan: EpisodePlan,
  evidence: EvidenceStore,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const optionIds = new Set<string>();

  for (const option of plan.options) {
    if (optionIds.has(option.id)) {
      issues.push({
        code: "duplicate_option_id",
        severity: "error",
        message: `选题编号重复: ${option.id}`,
        stage: "plan"
      });
    }
    optionIds.add(option.id);

    if (
      option.estimatedSeconds < config.video.targetMinSeconds ||
      option.estimatedSeconds > config.video.targetMaxSeconds
    ) {
      issues.push({
        code: "duration_out_of_range",
        severity: "error",
        message: `选题 ${option.id} 预计时长 ${option.estimatedSeconds} 秒不在目标范围`,
        stage: "plan"
      });
    }

    for (const evidenceId of option.evidenceIds) {
      const item = evidenceById.get(evidenceId);
      if (!item) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `选题 ${option.id} 引用了不存在的证据 ${evidenceId}`,
          stage: "plan"
        });
      } else if (item.status !== "verified") {
        issues.push({
          code: "evidence_not_verified",
          severity: "error",
          message: `选题 ${option.id} 引用了未核实证据 ${evidenceId}`,
          stage: "plan"
        });
      }
    }
  }

  if (plan.selectedOptionId !== null && !optionIds.has(plan.selectedOptionId)) {
    issues.push({
      code: "invalid_selected_option",
      severity: "error",
      message: `已选选题 ${plan.selectedOptionId} 不存在`,
      stage: "plan"
    });
  }
  return issues;
}
```

Modify `packages/cli/src/stage-validators.ts` to validate `plan`:

```ts
if (stage === "plan") {
  const plan = EpisodePlanSchema.parse(artifact);
  const evidence = await readJsonFile(
    path.join(projectDir, "analysis/evidence.json"),
    EvidenceStoreSchema
  );
  const config = await readJsonFile(
    path.join(projectDir, "config.effective.json"),
    EffectiveConfigSchema
  );
  return validateEpisodePlan(plan, evidence, config);
}
```

Create `skills/episode-plan/SKILL.md`:

```markdown
---
name: episode-plan
description: "基于差异矩阵生成三个选题方案，等待用户选择后推进 topic 检查点。"
---

# 选题策划

1. 读取 `analysis/diff-matrix.json`、`analysis/evidence.json` 和 `sources/source-manifest.json`。
2. 生成恰好 3 个差异明显的选题方案，写入 `creative/plan.json`：
   - 每个方案包含标题、核心命题、切入角度、至少两个结构段落、预计时长、证据编号和风险。
   - 预计时长必须处于 `config.effective.json` 的目标范围。
   - 不引用 `not_covered` 或 `conflict` 证据作为已证实卖点。
3. 向用户展示 3 个方案并推荐一个，但不得替用户选择。
4. 用户选择后写入 `selectedOptionId`。
5. 运行 `npm run story-diff -- complete <projectDir> plan`，再运行 `npm run story-diff -- gate <projectDir> topic --approve`。

规则：
- 资料不足时把选题缩到已覆盖范围，不编造差异。
- 选择前不得进入脚本阶段。
```

- [ ] **Step 4: Run the tests and typecheck**

Run:

```bash
npm test -- tests/episode-plan.test.ts
npm run typecheck
```

Expected: tests pass and typecheck succeeds.

---

### Task 2: Script Validation and Fact Audit

**Files:**
- Create: `packages/core/src/fact-audit.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `skills/script-writer/SKILL.md`
- Create: `skills/fact-audit/SKILL.md`
- Create: `tests/fact-audit.test.ts`

**Interfaces:**
- Consumes: `Script`、`EvidenceStore`、`EffectiveConfig`、`QaIssue`。
- Produces: `auditScript(script, evidence, config): { passed: boolean; issues: QaIssue[] }`。

- [ ] **Step 1: Write failing fact-audit tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { auditScript } from "../packages/core/src/fact-audit";

const evidence = {
  version: 1 as const,
  items: [{
    id: "e1",
    claim: "动画弱化了这段冲突",
    medium: "anime" as const,
    status: "verified" as const,
    locators: [{ sourceId: "src_anime", type: "time" as const, startSeconds: 1, endSeconds: 3 }]
  }]
};

const script = {
  version: 1 as const,
  title: "测试脚本",
  thesis: "测试",
  beats: [{
    id: "b1",
    order: 0,
    text: "动画弱化了这段冲突。",
    claimType: "factual" as const,
    plannedSeconds: 600,
    evidenceIds: ["e1"],
    visualIntent: "对比",
    spoiler: false
  }]
};

describe("fact audit", () => {
  it("passes verified factual claims", () => {
    expect(auditScript(script, evidence, DEFAULT_CONFIG)).toEqual({ passed: true, issues: [] });
  });

  it("rejects unverified factual evidence and duration outside target", () => {
    const result = auditScript({
      ...script,
      beats: [{ ...script.beats[0]!, plannedSeconds: 30, evidenceIds: ["e1"] }]
    }, {
      version: 1,
      items: [{ ...evidence.items[0]!, status: "conflict", locators: [
        evidence.items[0]!.locators[0]!,
        { ...evidence.items[0]!.locators[0]!, sourceId: "src_other" }
      ] }]
    }, DEFAULT_CONFIG);
    expect(result.passed).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["unverified_evidence", "duration_out_of_range"])
    );
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/fact-audit.test.ts`

Expected: FAIL because `auditScript` does not exist.

- [ ] **Step 3: Implement fact audit and script skills**

Create `packages/core/src/fact-audit.ts`:

```ts
import type {
  EffectiveConfig,
  EvidenceStore,
  QaIssue,
  Script
} from "./index";

export function auditScript(
  script: Script,
  evidence: EvidenceStore,
  config: EffectiveConfig
): { passed: boolean; issues: QaIssue[] } {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const beatIds = new Set<string>();
  const orderIds = new Set<number>();
  let totalSeconds = 0;

  for (const beat of script.beats) {
    if (beatIds.has(beat.id)) {
      issues.push({ code: "duplicate_beat_id", severity: "error", message: `脚本段编号重复: ${beat.id}`, stage: "script" });
    }
    if (orderIds.has(beat.order)) {
      issues.push({ code: "duplicate_beat_order", severity: "error", message: `脚本段顺序重复: ${beat.order}`, stage: "script" });
    }
    beatIds.add(beat.id);
    orderIds.add(beat.order);
    totalSeconds += beat.plannedSeconds;

    for (const evidenceId of beat.evidenceIds) {
      const item = evidenceById.get(evidenceId);
      if (!item) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `脚本段 ${beat.id} 引用了不存在的证据 ${evidenceId}`,
          stage: "script"
        });
      } else if (beat.claimType === "factual" && item.status !== "verified") {
        issues.push({
          code: "unverified_evidence",
          severity: "error",
          message: `事实段 ${beat.id} 引用了未核实证据 ${evidenceId}`,
          stage: "script"
        });
      }
    }
  }

  if (
    totalSeconds < config.video.targetMinSeconds ||
    totalSeconds > config.video.targetMaxSeconds
  ) {
    issues.push({
      code: "duration_out_of_range",
      severity: "error",
      message: `脚本预计总时长 ${totalSeconds} 秒不在目标范围`,
      stage: "script"
    });
  }

  return { passed: issues.every((issue) => issue.severity !== "error"), issues };
}
```

Modify `packages/cli/src/stage-validators.ts` to validate `script`:

```ts
if (stage === "script") {
  const script = ScriptSchema.parse(artifact);
  const evidence = await readJsonFile(
    path.join(projectDir, "analysis/evidence.json"),
    EvidenceStoreSchema
  );
  const config = await readJsonFile(
    path.join(projectDir, "config.effective.json"),
    EffectiveConfigSchema
  );
  return auditScript(script, evidence, config).issues;
}
```

Create `skills/script-writer/SKILL.md`:

```markdown
---
name: script-writer
description: "根据已选选题和差异矩阵撰写出事实可追溯、符合目标时长的口播稿。"
---

# 脚本撰写

1. 读取已批准的 `creative/plan.json`、`analysis/diff-matrix.json` 和 `analysis/evidence.json`。
2. 将结构写成 `creative/script.json` 的 `beats`：
   - `claimType` 使用 `factual`、`opinion` 或 `transition`。
   - 每个 `factual` 段落至少绑定一个 `verified` 证据编号。
   - 目标总时长处于 `config.effective.json` 的范围。
3. 运行事实审查和阶段校验，修复所有错误后请求用户确认脚本。
4. 用户确认后先运行 `npm run story-diff -- complete <projectDir> script`，再运行 `npm run story-diff -- gate <projectDir> script --approve`。

规则：
- 不把推测写成事实；无法证实的句子改成明确观点或删除。
- 不改变已选选题的核心命题。
- 不通过加速语音或硬截断掩盖时长问题。
```

Create `skills/fact-audit/SKILL.md`:

```markdown
---
name: fact-audit
description: "独立审查脚本中的事实性表述、证据状态和来源绑定。"
---

# 事实审查

1. 运行 `npm run story-diff -- validate <projectDir> --stage script`。
2. 逐条检查错误：
   - `unknown_evidence`：修正编号或回到证据阶段补建证据。
   - `unverified_evidence`：改为观点、缩小结论或补充可核实来源。
   - `duration_out_of_range`：返回 `script-writer` 调整脚本长度。
3. 修复后重新运行校验，直到没有 error。

规则：
- 不通过修改证据状态把 `conflict` 伪装成 `verified`。
- 不删除事实来源来让校验通过；应修改或删除无依据的表述。
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/fact-audit.test.ts
npm run typecheck
```

Expected: tests pass and typecheck succeeds.

---

### Task 3: Storyboard Validation

**Files:**
- Create: `packages/core/src/storyboard.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `skills/storyboard/SKILL.md`
- Create: `tests/storyboard.test.ts`

**Interfaces:**
- Consumes: `Storyboard`、`Script`、`EvidenceStore`、`EffectiveConfig`。
- Produces: `validateStoryboard(storyboard, script, evidence, config): QaIssue[]`。

- [ ] **Step 1: Write failing storyboard tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { validateStoryboard } from "../packages/core/src/storyboard";

const script = {
  version: 1 as const,
  title: "测试",
  thesis: "测试",
  beats: [
    { id: "b1", order: 0, text: "第一句。", claimType: "transition" as const, plannedSeconds: 10, evidenceIds: [], visualIntent: "开场", spoiler: false },
    { id: "b2", order: 1, text: "第二句。", claimType: "transition" as const, plannedSeconds: 10, evidenceIds: [], visualIntent: "对比", spoiler: false }
  ]
};

describe("storyboard validation", () => {
  it("accepts shots covering every beat", () => {
    const storyboard = {
      version: 1 as const,
      shots: [
        { id: "s1", order: 0, beatId: "b1", plannedSeconds: 10, narration: "第一句。", visual: { type: "chapter_card" as const, title: "开场" } },
        { id: "s2", order: 1, beatId: "b2", plannedSeconds: 10, narration: "第二句。", visual: { type: "diagram" as const, diagramType: "timeline" as const, data: {}, evidenceIds: [] } }
      ]
    };
    expect(validateStoryboard(storyboard, script, { version: 1, items: [] }, DEFAULT_CONFIG)).toEqual([]);
  });

  it("rejects missing beats, narration drift, and adjacent original clips", () => {
    const storyboard = {
      version: 1 as const,
      shots: [
        {
          id: "s1", order: 0, beatId: "b1", plannedSeconds: 5, narration: "第一句。",
          visual: { type: "original_clip" as const, sourceId: "src_a", startSeconds: 0, endSeconds: 3, evidenceIds: [] }
        },
        {
          id: "s2", order: 1, beatId: "b1", plannedSeconds: 5, narration: "改写后的句子。",
          visual: { type: "original_clip" as const, sourceId: "src_a", startSeconds: 3, endSeconds: 6, evidenceIds: [] }
        }
      ]
    };
    const issues = validateStoryboard(storyboard, script, { version: 1, items: [] }, DEFAULT_CONFIG);
    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(["beat_missing", "narration_mismatch", "adjacent_original_clips"])
    );
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/storyboard.test.ts`

Expected: FAIL because `validateStoryboard` does not exist.

- [ ] **Step 3: Implement storyboard validation and skill**

Create `packages/core/src/storyboard.ts`:

```ts
import type {
  EffectiveConfig,
  EvidenceStore,
  QaIssue,
  Script,
  Storyboard
} from "./index";

function normalizeText(text: string): string {
  return text.replace(/\s+/g, "");
}

export function validateStoryboard(
  storyboard: Storyboard,
  script: Script,
  evidence: EvidenceStore,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  const beats = new Map(script.beats.map((beat) => [beat.id, beat]));
  const evidenceIds = new Set(evidence.items.map((item) => item.id));
  const shotIds = new Set<string>();
  const orderIds = new Set<number>();
  const narrationByBeat = new Map<string, string[]>();
  const shots = [...storyboard.shots].sort((left, right) => left.order - right.order);

  for (const shot of shots) {
    if (shotIds.has(shot.id)) {
      issues.push({ code: "duplicate_shot_id", severity: "error", message: `镜头编号重复: ${shot.id}`, stage: "storyboard" });
    }
    if (orderIds.has(shot.order)) {
      issues.push({ code: "duplicate_shot_order", severity: "error", message: `镜头顺序重复: ${shot.order}`, stage: "storyboard" });
    }
    shotIds.add(shot.id);
    orderIds.add(shot.order);

    const beat = beats.get(shot.beatId);
    if (!beat) {
      issues.push({ code: "unknown_beat", severity: "error", message: `镜头 ${shot.id} 引用了不存在的脚本段 ${shot.beatId}`, stage: "storyboard" });
    }
    narrationByBeat.set(shot.beatId, [...(narrationByBeat.get(shot.beatId) ?? []), shot.narration]);

    if (shot.plannedSeconds < config.timing.minShotSeconds) {
      issues.push({ code: "shot_too_short", severity: "error", message: `镜头 ${shot.id} 时长过短`, stage: "storyboard" });
    }

    const visual = shot.visual;
    if (visual.type === "original_clip") {
      const duration = visual.endSeconds - visual.startSeconds;
      if (duration < config.clips.minSeconds || duration > config.clips.maxSeconds) {
        issues.push({
          code: "clip_duration_out_of_range",
          severity: "error",
          message: `镜头 ${shot.id} 原片时长 ${duration} 秒不符合片段规则`,
          stage: "storyboard"
        });
      }
    }
    const evidenceRefs = "evidenceIds" in visual ? visual.evidenceIds : [];
    for (const evidenceId of evidenceRefs) {
      if (!evidenceIds.has(evidenceId)) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `镜头 ${shot.id} 引用了不存在的证据 ${evidenceId}`,
          stage: "storyboard"
        });
      }
    }
  }

  for (const beat of script.beats) {
    const parts = narrationByBeat.get(beat.id);
    if (!parts) {
      issues.push({ code: "beat_missing", severity: "error", message: `脚本段 ${beat.id} 没有对应镜头`, stage: "storyboard" });
      continue;
    }
    if (normalizeText(parts.join("")) !== normalizeText(beat.text)) {
      issues.push({ code: "narration_mismatch", severity: "error", message: `脚本段 ${beat.id} 的镜头旁白与脚本不一致`, stage: "storyboard" });
    }
  }

  if (!config.clips.allowAdjacentOriginalClips) {
    for (let index = 1; index < shots.length; index += 1) {
      if (
        shots[index - 1]!.visual.type === "original_clip" &&
        shots[index]!.visual.type === "original_clip"
      ) {
        issues.push({
          code: "adjacent_original_clips",
          severity: "error",
          message: `镜头 ${shots[index - 1]!.id} 与 ${shots[index]!.id} 连续使用原片`,
          stage: "storyboard"
        });
      }
    }
  }

  return issues;
}
```

Modify `packages/cli/src/stage-validators.ts` for `storyboard`:

```ts
if (stage === "storyboard") {
  const storyboard = StoryboardSchema.parse(artifact);
  const script = await readJsonFile(path.join(projectDir, "creative/script.json"), ScriptSchema);
  const evidence = await readJsonFile(path.join(projectDir, "analysis/evidence.json"), EvidenceStoreSchema);
  const config = await readJsonFile(path.join(projectDir, "config.effective.json"), EffectiveConfigSchema);
  return validateStoryboard(storyboard, script, evidence, config);
}
```

Create `skills/storyboard/SKILL.md`:

```markdown
---
name: storyboard
description: "把定稿脚本拆解为镜头，指定画面类型、素材来源、引用区间和时长。"
---

# 分镜设计

1. 读取已批准脚本、差异矩阵和素材索引。
2. 写入 `creative/storyboard.json`，每个镜头必须：
   - 绑定一个已有脚本段。
   - 旁白拼接后与该脚本段文本一致。
   - 选择 `original_clip`、`manga_panel`、`novel_quote`、`diagram`、`ai_visual` 或 `chapter_card`。
   - 原片区间符合 3–8 秒和禁止相邻规则。
   - 解释型画面绑定证据编号。
3. 运行 `npm run story-diff -- validate <projectDir> --stage storyboard`，修复后执行 `complete ... storyboard`。

规则：
- 一段旁白需要多个画面时可以拆镜头，但不得改写脚本内容。
- 不把 AI 画面设计成原作场景或角色重演。
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/storyboard.test.ts
npm run typecheck
```

Expected: tests pass and typecheck succeeds.

---

### Task 4: Clip Candidate Search, Cutting, and Policy

**Files:**
- Create: `packages/core/src/clip-policy.ts`
- Create: `packages/media/src/clips.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Create: `tests/clip-policy.test.ts`
- Create: `tests/clip-media.test.ts`

**Interfaces:**
- Consumes: `EffectiveConfig`、`TranscriptSegment`（含 `sourceId`）、FFmpeg/ffprobe。
- Produces: `findClipCandidates(segments, query, options)`、`detectSceneBoundaries(inputPath, threshold?)`、`createClipThumbnail(inputPath, atSeconds, outputPath)`、`buildClipCandidates(input)`、`cutClip(input)`、`evaluateClipPolicy(shots, totalDurationSeconds, config)`。

- [ ] **Step 1: Write failing clip tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { evaluateClipPolicy } from "../packages/core/src/clip-policy";
import { findClipCandidates } from "../packages/media/src/clips";

describe("clip policy", () => {
  it("finds the segment window matching the query", () => {
    const candidates = findClipCandidates([
      { sourceId: "src_anime", startSeconds: 0, endSeconds: 3, text: "主角戴上草帽" },
      { sourceId: "src_anime", startSeconds: 3, endSeconds: 6, text: "伙伴们讨论航向" },
      { sourceId: "src_anime", startSeconds: 6, endSeconds: 10, text: "敌人出现" }
    ], "主角 草帽", { minSeconds: 2, maxSeconds: 5, limit: 3 });
    expect(candidates[0]).toMatchObject({
      sourceId: "src_anime",
      startSeconds: 0,
      endSeconds: 3,
      explanationPoint: "主角 草帽",
      reason: "关键词匹配: 主角、草帽"
    });
  });

  it("reports duration, ratio, and adjacency violations", () => {
    const stats = evaluateClipPolicy([
      { id: "s1", order: 0, startSeconds: 0, endSeconds: 9, kind: "original_clip" },
      { id: "s2", order: 1, startSeconds: 9, endSeconds: 18, kind: "original_clip" }
    ], 20, DEFAULT_CONFIG);
    expect(stats.violations.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "clip_duration_out_of_range",
        "original_clip_ratio_exceeded",
        "adjacent_original_clips"
      ])
    );
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/clip-policy.test.ts tests/clip-media.test.ts`

Expected: FAIL because clip modules do not exist.

- [ ] **Step 3: Implement clip search, cutting, and policy**

Create `packages/core/src/clip-policy.ts`:

```ts
import type { EffectiveConfig, QaIssue } from "./index";

export type PolicyShot = {
  id: string;
  order: number;
  startSeconds: number;
  endSeconds: number;
  kind: "original_clip" | "other";
};

export function evaluateClipPolicy(
  shots: PolicyShot[],
  totalDurationSeconds: number,
  config: EffectiveConfig
): {
  originalClipSeconds: number;
  totalDurationSeconds: number;
  totalRatio: number;
  violations: QaIssue[];
} {
  const ordered = [...shots].sort((left, right) => left.order - right.order);
  const originalClipSeconds = ordered
    .filter((shot) => shot.kind === "original_clip")
    .reduce((sum, shot) => sum + (shot.endSeconds - shot.startSeconds), 0);
  const totalRatio = totalDurationSeconds > 0 ? originalClipSeconds / totalDurationSeconds : 0;
  const violations: QaIssue[] = [];

  for (const shot of ordered.filter((item) => item.kind === "original_clip")) {
    const duration = shot.endSeconds - shot.startSeconds;
    if (duration < config.clips.minSeconds || duration > config.clips.maxSeconds) {
      violations.push({
        code: "clip_duration_out_of_range",
        severity: "error",
        message: `镜头 ${shot.id} 原片时长 ${duration} 秒超出规则`,
        stage: "timeline"
      });
    }
  }
  if (totalRatio > config.clips.maxTotalRatio) {
    violations.push({
      code: "original_clip_ratio_exceeded",
      severity: "error",
      message: `原片占比 ${(totalRatio * 100).toFixed(1)}% 超过上限 ${(config.clips.maxTotalRatio * 100).toFixed(0)}%`,
      stage: "timeline"
    });
  }
  if (!config.clips.allowAdjacentOriginalClips) {
    for (let index = 1; index < ordered.length; index += 1) {
      if (
        ordered[index - 1]!.kind === "original_clip" &&
        ordered[index]!.kind === "original_clip"
      ) {
        violations.push({
          code: "adjacent_original_clips",
          severity: "error",
          message: `镜头 ${ordered[index - 1]!.id} 与 ${ordered[index]!.id} 连续使用原片`,
          stage: "timeline"
        });
      }
    }
  }
  return { originalClipSeconds, totalDurationSeconds, totalRatio, violations };
}
```

Create `packages/media/src/clips.ts`:

```ts
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";

export type ClipTranscriptSegment = {
  sourceId: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
};

export type ClipCandidateSeed = {
  sourceId: string;
  startSeconds: number;
  endSeconds: number;
  text: string;
  score: number;
  explanationPoint: string;
  reason: string;
};

export type ClipCandidate = ClipCandidateSeed & {
  sceneBoundaries: number[];
  thumbnailPath: string;
};

export type ClipSourceInput = {
  id: string;
  inputPath: string;
  durationSeconds: number;
};

function tokenize(text: string): string[] {
  const normalized = text.toLowerCase();
  const tokens = new Set<string>();
  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) tokens.add(word);
  for (const run of normalized.match(/[\p{Script=Han}]+/gu) ?? []) {
    if (run.length === 1) tokens.add(run);
    else for (let index = 0; index < run.length - 1; index += 1) tokens.add(run.slice(index, index + 2));
  }
  return [...tokens];
}

function validateCandidateOptions(options: {
  minSeconds: number;
  maxSeconds: number;
  limit: number;
}): void {
  if (!Number.isFinite(options.minSeconds) || options.minSeconds <= 0) {
    throw new Error("Clip minSeconds must be a finite positive number");
  }
  if (!Number.isFinite(options.maxSeconds) || options.maxSeconds <= 0) {
    throw new Error("Clip maxSeconds must be a finite positive number");
  }
  if (options.maxSeconds < options.minSeconds) {
    throw new Error("Clip maxSeconds must be at least minSeconds");
  }
  if (!Number.isInteger(options.limit) || options.limit <= 0) {
    throw new Error("Clip limit must be a positive integer");
  }
}

function collectClipCandidateSeeds(
  segments: ClipTranscriptSegment[],
  query: string,
  options: { minSeconds: number; maxSeconds: number }
): ClipCandidateSeed[] {
  const queryTokens = new Set(tokenize(query));
  const bySource = new Map<string, ClipTranscriptSegment[]>();
  for (const segment of segments) {
    bySource.set(segment.sourceId, [...(bySource.get(segment.sourceId) ?? []), segment]);
  }
  const candidates: ClipCandidateSeed[] = [];
  for (const [sourceId, rawSegments] of bySource) {
    const sourceSegments = [...rawSegments].sort(
      (left, right) => left.startSeconds - right.startSeconds
    );
    for (let startIndex = 0; startIndex < sourceSegments.length; startIndex += 1) {
      const start = sourceSegments[startIndex]!;
      for (let endIndex = startIndex; endIndex < sourceSegments.length; endIndex += 1) {
        const end = sourceSegments[endIndex]!;
        const duration = end.endSeconds - start.startSeconds;
        if (duration > options.maxSeconds) break;
        if (duration < options.minSeconds) continue;
        const text = sourceSegments.slice(startIndex, endIndex + 1)
          .map((item) => item.text)
          .join(" ");
        const matchedTokens = [...new Set(
          tokenize(text).filter((token) => queryTokens.has(token))
        )];
        if (matchedTokens.length > 0) {
          candidates.push({
            sourceId,
            startSeconds: start.startSeconds,
            endSeconds: end.endSeconds,
            text,
            score: matchedTokens.length / Math.max(queryTokens.size, 1),
            explanationPoint: query,
            reason: `关键词匹配: ${matchedTokens.join("、")}`
          });
        }
      }
    }
  }
  return candidates.sort(
    (left, right) =>
      right.score - left.score ||
      left.startSeconds - right.startSeconds ||
      left.sourceId.localeCompare(right.sourceId) ||
      left.endSeconds - right.endSeconds
  );
}

export function findClipCandidates(
  segments: ClipTranscriptSegment[],
  query: string,
  options: { minSeconds: number; maxSeconds: number; limit: number }
): ClipCandidateSeed[] {
  validateCandidateOptions(options);
  return collectClipCandidateSeeds(segments, query, options).slice(0, options.limit);
}

export async function detectSceneBoundaries(
  inputPath: string,
  threshold = 0.3
): Promise<number[]> {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error("Scene threshold must be between 0 and 1");
  }
  const result = await execa("ffmpeg", [
    "-hide_banner", "-nostats", "-i", inputPath,
    "-vf", `select='gt(scene,${threshold})',showinfo`,
    "-an", "-f", "null", "-"
  ], { reject: false });
  if (result.exitCode !== 0) {
    throw new Error(`Scene detection failed: ${result.stderr || result.stdout}`);
  }
  const times = [...result.stderr.matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g)]
    .map((match) => Number(match[1]))
    .filter((time) => Number.isFinite(time) && time > 0);
  return [...new Set(times)].sort((left, right) => left - right);
}

export async function createClipThumbnail(
  inputPath: string,
  atSeconds: number,
  outputPath: string
): Promise<void> {
  if (!Number.isFinite(atSeconds) || atSeconds < 0) {
    throw new Error("Thumbnail time must be a finite non-negative number");
  }
  await mkdir(path.dirname(outputPath), { recursive: true });
  await execa("ffmpeg", [
    "-y", "-ss", String(atSeconds), "-i", inputPath,
    "-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "2", outputPath
  ]);
}

function overlapRatio(
  left: { startSeconds: number; endSeconds: number },
  right: { startSeconds: number; endSeconds: number }
): number {
  const overlap = Math.max(
    0,
    Math.min(left.endSeconds, right.endSeconds) - Math.max(left.startSeconds, right.startSeconds)
  );
  if (overlap <= 0) return 0;
  return overlap / Math.min(
    left.endSeconds - left.startSeconds,
    right.endSeconds - right.startSeconds
  );
}

function dedupeCandidates(seeds: ClipCandidateSeed[]): ClipCandidateSeed[] {
  const sorted = [...seeds].sort(
    (left, right) =>
      right.score - left.score ||
      left.startSeconds - right.startSeconds ||
      left.endSeconds - right.endSeconds
  );
  const kept: ClipCandidateSeed[] = [];
  for (const candidate of sorted) {
    if (!kept.some(
      (existing) =>
        existing.sourceId === candidate.sourceId &&
        overlapRatio(existing, candidate) > 0.5
    )) {
      kept.push(candidate);
    }
  }
  return kept;
}

function safePathSegment(value: string): string {
  const sanitized = value.replace(/[^\p{L}\p{N}._-]+/gu, "_");
  if (!sanitized || sanitized === "." || sanitized === "..") {
    throw new Error(`Invalid path segment: ${value}`);
  }
  return sanitized;
}

function formatTime(value: number): string {
  return String(Number(value.toFixed(3)));
}

export async function buildClipCandidates(input: {
  sources: ClipSourceInput[];
  segments: ClipTranscriptSegment[];
  query: string;
  minSeconds: number;
  maxSeconds: number;
  limit: number;
  projectDir: string;
  thumbnailDirectory?: string;
  sceneThreshold?: number;
}): Promise<ClipCandidate[]> {
  validateCandidateOptions(input);
  const projectDir = path.resolve(input.projectDir);
  const thumbnailRoot = path.resolve(
    projectDir,
    input.thumbnailDirectory ?? "analysis/clip-candidates"
  );
  const relativeThumbnailRoot = path.relative(projectDir, thumbnailRoot);
  if (
    !relativeThumbnailRoot ||
    relativeThumbnailRoot === ".." ||
    relativeThumbnailRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeThumbnailRoot)
  ) {
    throw new Error("Thumbnail directory must stay inside the project directory");
  }

  const sourceById = new Map(input.sources.map((source) => [source.id, source]));
  const knownSegments = input.segments.filter((segment) => sourceById.has(segment.sourceId));
  const seedsBySource = new Map<string, ClipCandidateSeed[]>();
  for (const seed of collectClipCandidateSeeds(knownSegments, input.query, input)) {
    seedsBySource.set(seed.sourceId, [...(seedsBySource.get(seed.sourceId) ?? []), seed]);
  }

  const scenesBySource = new Map<string, number[]>();
  for (const source of input.sources) {
    const scenes = (await detectSceneBoundaries(source.inputPath, input.sceneThreshold))
      .filter((time) => time > 0 && time < source.durationSeconds);
    scenesBySource.set(source.id, scenes);
    const boundaries = [0, ...scenes, source.durationSeconds];
    for (let index = 0; index < boundaries.length - 1; index += 1) {
      const startSeconds = boundaries[index]!;
      const endSeconds = boundaries[index + 1]!;
      const duration = endSeconds - startSeconds;
      if (duration < input.minSeconds || duration > input.maxSeconds) continue;
      const text = knownSegments
        .filter(
          (segment) =>
            segment.sourceId === source.id &&
            segment.endSeconds > startSeconds &&
            segment.startSeconds < endSeconds
        )
        .map((segment) => segment.text)
        .join(" ");
      seedsBySource.set(source.id, [
        ...(seedsBySource.get(source.id) ?? []),
        {
          sourceId: source.id,
          startSeconds,
          endSeconds,
          text,
          score: 0,
          explanationPoint: input.query,
          reason: "场景切换候选（无字幕关键词匹配）"
        }
      ]);
    }
  }

  const dedupedSeeds = input.sources
    .flatMap((source) => dedupeCandidates(seedsBySource.get(source.id) ?? []))
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.startSeconds - right.startSeconds ||
        left.sourceId.localeCompare(right.sourceId) ||
        left.endSeconds - right.endSeconds
    )
    .slice(0, input.limit);

  const candidates: ClipCandidate[] = [];
  for (const seed of dedupedSeeds) {
    const source = sourceById.get(seed.sourceId);
    if (!source) continue;
    const scenes = scenesBySource.get(seed.sourceId) ?? [];
    const folder = path.join(thumbnailRoot, safePathSegment(seed.sourceId));
    const outputPath = path.join(
      folder,
      `${formatTime(seed.startSeconds)}-${formatTime(seed.endSeconds)}.jpg`
    );
    const thumbnailTime = Math.min(
      Math.max(0, (seed.startSeconds + seed.endSeconds) / 2),
      Math.max(0, source.durationSeconds - 0.05)
    );
    await createClipThumbnail(source.inputPath, thumbnailTime, outputPath);
    candidates.push({
      ...seed,
      sceneBoundaries: scenes.filter(
        (time) => time >= seed.startSeconds && time <= seed.endSeconds
      ),
      thumbnailPath: path.relative(projectDir, outputPath).split(path.sep).join("/")
    });
  }
  return candidates;
}

export async function cutClip(input: {
  inputPath: string;
  startSeconds: number;
  endSeconds: number;
  outputPath: string;
}): Promise<void> {
  const duration = input.endSeconds - input.startSeconds;
  if (duration <= 0) throw new Error("Clip endSeconds must exceed startSeconds");
  await mkdir(path.dirname(input.outputPath), { recursive: true });
  await execa("ffmpeg", [
    "-y",
    "-ss", String(input.startSeconds),
    "-i", input.inputPath,
    "-t", String(duration),
    "-map", "0:v:0",
    "-map", "0:a?",
    "-c:v", "libx264",
    "-preset", "medium",
    "-crf", "18",
    "-c:a", "aac",
    "-b:a", "192k",
    "-movflags", "+faststart",
    input.outputPath
  ]);
}
```

Create `tests/clip-media.test.ts`:

```ts
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { probeMedia } from "../packages/media/src/ffprobe";
import { cutClip } from "../packages/media/src/clips";

describe("clip cutting", () => {
  it("cuts a two second clip with accurate duration", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-cut-"));
    const source = path.join(dir, "source.mp4");
    const output = path.join(dir, "clip.mp4");
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", source
    ]);
    await cutClip({ inputPath: source, startSeconds: 1, endSeconds: 3, outputPath: output });
    const metadata = await probeMedia(output);
    expect(metadata.durationSeconds).toBeGreaterThan(1.8);
    expect(metadata.durationSeconds).toBeLessThan(2.2);
  });
});
```

Add CLI helpers to `packages/cli/src/main.ts`:

补充 `parsePositiveInteger`、`parseNonNegativeSeconds`、`isMissingFileError`、`resolveInsideProject`、`resolveInsideAssets` 等输入与路径边界辅助函数后，注册以下命令：

```ts
import { readJsonFile, SourceManifestSchema, TranscriptIndexSchema } from "@story-diff/core";
import { buildClipCandidates, cutClip, probeMedia } from "@story-diff/media";

program.command("find-clips <projectDir>")
  .requiredOption("--query <text>", "search query")
  .option("--limit <number>", "max candidates", "5")
  .option("--source <sourceId>", "filter to a single anime source")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const manifest = await readJsonFile(
      path.join(root, "sources/source-manifest.json"),
      SourceManifestSchema
    );
    let segments: ClipTranscriptSegment[] = [];
    try {
      segments = (await readJsonFile(
        path.join(root, "analysis/source-index/transcript.json"),
        TranscriptIndexSchema
      )).segments;
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
    const animeSources = manifest.sources.filter(
      (source) =>
        source.kind === "anime_video" &&
        (options.source === undefined || source.id === options.source)
    );
    if (options.source !== undefined && animeSources.length === 0) {
      throw new Error(`Unknown anime source: ${options.source}`);
    }
    const sources = await Promise.all(animeSources.map(async (source) => {
      const inputPath = path.join(root, source.relativePath);
      const metadata = await probeMedia(inputPath);
      return { id: source.id, inputPath, durationSeconds: metadata.durationSeconds };
    }));
    const candidates = await buildClipCandidates({
      sources,
      segments,
      query: options.query,
      minSeconds: project.config.clips.minSeconds,
      maxSeconds: project.config.clips.maxSeconds,
      limit: parsePositiveInteger(options.limit, "--limit"),
      projectDir: root
    });
    console.log(JSON.stringify(candidates, null, 2));
  });

program.command("cut-clip <projectDir>")
  .requiredOption("--source <sourceId>", "source id")
  .requiredOption("--start <seconds>", "start time")
  .requiredOption("--end <seconds>", "end time")
  .requiredOption("--output <relativePath>", "output path inside project assets/")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    const outputPath = resolveInsideAssets(root, options.output);
    const startSeconds = parseNonNegativeSeconds(options.start, "--start");
    const endSeconds = parseNonNegativeSeconds(options.end, "--end");
    if (endSeconds <= startSeconds) throw new Error("--end must exceed --start");
    const project = await readProject(root);
    const manifest = await readJsonFile(
      path.join(root, "sources/source-manifest.json"),
      SourceManifestSchema
    );
    const source = manifest.sources.find((item) => item.id === options.source);
    if (!source) throw new Error(`Unknown source: ${options.source}`);
    if (source.kind !== "anime_video") {
      throw new Error(`Source ${options.source} is not an anime video`);
    }
    const duration = endSeconds - startSeconds;
    if (duration < project.config.clips.minSeconds || duration > project.config.clips.maxSeconds) {
      throw new Error("Clip duration violates project clip policy");
    }
    await cutClip({
      inputPath: path.join(root, source.relativePath),
      startSeconds,
      endSeconds,
      outputPath
    });
    console.log(`Wrote ${options.output}`);
  });
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/clip-policy.test.ts tests/clip-media.test.ts
npm run typecheck
```

Expected: clip tests pass and typecheck succeeds.

---

### Task 5: Asset Materialization

**Files:**
- Create: `packages/media/src/materialize-assets.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Modify: `packages/cli/src/main.ts`
- Create: `skills/asset-builder/SKILL.md`
- Create: `tests/asset-materialization.test.ts`

**Interfaces:**
- Consumes: `Storyboard`、`SourceManifest`、漫画/小说索引、`cutClip`、`sharp`、`sha256File`。
- Produces: `materializeAssets(projectDir): Promise<AssetManifest>`。

- [ ] **Step 1: Write a failing asset materialization test**

```ts
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  SourceManifestSchema,
  StoryboardSchema,
  writeJsonAtomic
} from "@story-diff/core";
import { materializeAssets } from "../packages/media/src/materialize-assets";

describe("asset materialization", () => {
  it("builds a clip, a manga crop, a verified quote, and a diagram", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-assets-"));
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await mkdir(path.join(projectDir, "analysis/source-index/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "analysis/source-index/novel"), { recursive: true });
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-t", "4", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffffff" } })
      .png().toBuffer();
    await writeFile(path.join(projectDir, "sources/manga/page.png"), image);
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "第一章 开始\n这是原文。", "utf8");

    await writeJsonAtomic(path.join(projectDir, "sources/source-manifest.json"), {
      version: 1,
      generatedAt: "2026-12-20T00:00:00.000Z",
      sources: [
        { id: "src_anime", kind: "anime_video", relativePath: "sources/anime/ep01.mp4", sizeBytes: 1, sha256: "a".repeat(64), metadata: { durationSeconds: 4 } },
        { id: "src_manga", kind: "manga", relativePath: "sources/manga/page.png", sizeBytes: 1, sha256: "b".repeat(64), metadata: { pageCount: 1 } },
        { id: "src_novel", kind: "novel", relativePath: "sources/novel/book.txt", sizeBytes: 1, sha256: "c".repeat(64), metadata: { chapterCount: 1 } }
      ],
      gaps: []
    }, SourceManifestSchema);
    await writeFile(path.join(projectDir, "analysis/source-index/manga/src_manga.json"), JSON.stringify({
      version: 1, sourceId: "src_manga", pageCount: 1,
      pages: [{ page: 1, imagePath: "sources/manga/page.png", thumbnailPath: "sources/manga/page.png", width: 100, height: 100 }]
    }));
    await writeFile(path.join(projectDir, "analysis/source-index/novel/src_novel.json"), JSON.stringify({
      version: 1, sourceId: "src_novel", encoding: "utf-8",
      chapters: [{ index: 1, title: "第一章 开始", text: "这是原文。", charStart: 0, charEnd: 5 }]
    }));
    await writeJsonAtomic(path.join(projectDir, "creative/storyboard.json"), {
      version: 1,
      shots: [
        { id: "s1", order: 0, beatId: "b1", plannedSeconds: 2, narration: "片段", visual: { type: "original_clip", sourceId: "src_anime", startSeconds: 0, endSeconds: 2, evidenceIds: ["e1"] } },
        { id: "s2", order: 1, beatId: "b1", plannedSeconds: 2, narration: "漫画", visual: { type: "manga_panel", sourceId: "src_manga", page: 1, crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, evidenceIds: ["e1"] } },
        { id: "s3", order: 2, beatId: "b1", plannedSeconds: 2, narration: "原文", visual: { type: "novel_quote", sourceId: "src_novel", chapter: "第一章 开始", quote: "这是原文。", evidenceIds: ["e1"] } },
        { id: "s4", order: 3, beatId: "b1", plannedSeconds: 2, narration: "图示", visual: { type: "diagram", diagramType: "timeline", data: { points: [1, 2] }, evidenceIds: ["e1"] } }
      ]
    }, StoryboardSchema);
    await writeFile(path.join(projectDir, "config.effective.json"), JSON.stringify({
      video: { width: 1920, height: 1080, fps: 30, targetMinSeconds: 5, targetMaxSeconds: 60 },
      clips: { minSeconds: 1, maxSeconds: 4, maxTotalRatio: 0.5, allowAdjacentOriginalClips: false },
      subtitles: { maxLines: 2, maxCharsPerLine: 18, formats: ["srt", "ass"] },
      timing: { minShotSeconds: 0.5, maxSilencePaddingSeconds: 0.75 },
      aiVisuals: { enabled: true, label: "AI 示意" },
      research: { allowNetwork: true, allowedAudioLicenses: ["CC0-1.0", "CC-BY-4.0"] },
      voice: { provider: "indextts", pythonPath: "python3", repoPath: null, modelVersion: "v2", modelDir: null, cfgPath: null, referenceAudio: null, device: "cpu", speed: 1 },
      render: { compositionId: "StoryDiffVideo", codec: "h264", crf: 18 }
    }));

    const manifest = await materializeAssets(projectDir);
    expect(manifest.missing).toEqual([]);
    expect(manifest.assets.map((asset) => asset.kind)).toEqual(
      expect.arrayContaining(["original_clip", "manga_panel", "novel_quote", "diagram"])
    );
    const cropped = await sharp(path.join(projectDir, manifest.assets.find((asset) => asset.kind === "manga_panel")!.path)).metadata();
    expect(cropped.width).toBe(50);
    expect(cropped.height).toBe(50);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/asset-materialization.test.ts`

Expected: FAIL because `materializeAssets` does not exist.

- [ ] **Step 3: Implement asset materialization**

Create `packages/media/src/materialize-assets.ts`:

```ts
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  SourceManifestSchema,
  StoryboardSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type AssetManifest
} from "@story-diff/core";
import { cutClip } from "./clips";
import { probeMedia } from "./ffprobe";

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, "");
}

export async function materializeAssets(projectDir: string): Promise<AssetManifest> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema);
  const sources = await readJsonFile(path.join(root, "sources/source-manifest.json"), SourceManifestSchema);
  const storyboard = await readJsonFile(path.join(root, "creative/storyboard.json"), StoryboardSchema);
  const existingPath = path.join(root, "assets/asset-manifest.json");
  const existing = await exists(existingPath)
    ? await readJsonFile(existingPath, AssetManifestSchema)
    : { version: 1 as const, assets: [], missing: [] };

  const assets = existing.assets.filter((asset) => asset.kind === "audio");
  const missing: AssetManifest["missing"] = existing.missing.filter(
    (item) => item.severity === "warning"
  );
  const sourceById = new Map(sources.sources.map((source) => [source.id, source]));

  for (const shot of [...storyboard.shots].sort((left, right) => left.order - right.order)) {
    const visual = shot.visual;
    if (visual.type === "chapter_card") continue;

    if (visual.type === "original_clip") {
      const source = sourceById.get(visual.sourceId);
      if (!source) {
        missing.push({ shotId: shot.id, reason: `不存在素材 ${visual.sourceId}` });
        continue;
      }
      const clipDuration = visual.endSeconds - visual.startSeconds;
      if (clipDuration < config.clips.minSeconds || clipDuration > config.clips.maxSeconds) {
        missing.push({
          shotId: shot.id,
          reason: `原片时长 ${clipDuration} 秒不符合 ${config.clips.minSeconds}–${config.clips.maxSeconds} 秒规则`
        });
        continue;
      }
      const outputRelative = `assets/clips/${shot.id}.mp4`;
      const outputPath = path.join(root, outputRelative);
      await cutClip({
        inputPath: path.join(root, source.relativePath),
        startSeconds: visual.startSeconds,
        endSeconds: visual.endSeconds,
        outputPath
      });
      const duration = (await probeMedia(outputPath)).durationSeconds;
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "original_clip",
        path: outputRelative,
        sha256: await sha256File(outputPath),
        durationSeconds: duration,
        provenance: {
          sourceId: source.id,
          locator: { sourceId: source.id, type: "time", startSeconds: visual.startSeconds, endSeconds: visual.endSeconds },
          aiGenerated: false
        }
      });
      continue;
    }

    if (visual.type === "manga_panel") {
      const source = sourceById.get(visual.sourceId);
      const indexFile = path.join(root, "analysis/source-index/manga", `${visual.sourceId}.json`);
      if (!source || !(await exists(indexFile))) {
        missing.push({ shotId: shot.id, reason: `漫画索引缺失: ${visual.sourceId}` });
        continue;
      }
      const index = JSON.parse(await readFile(indexFile, "utf8")) as {
        pages: Array<{ page: number; imagePath: string; width: number; height: number }>;
      };
      const page = index.pages.find((item) => item.page === visual.page);
      if (!page) {
        missing.push({ shotId: shot.id, reason: `漫画页不存在: ${visual.sourceId}#${visual.page}` });
        continue;
      }
      const outputRelative = `assets/images/${shot.id}.png`;
      const outputPath = path.join(root, outputRelative);
      await mkdir(path.dirname(outputPath), { recursive: true });
      let pipeline = sharp(path.join(root, page.imagePath));
      if (visual.crop) {
        pipeline = pipeline.extract({
          left: Math.round(visual.crop.x * page.width),
          top: Math.round(visual.crop.y * page.height),
          width: Math.max(1, Math.round(visual.crop.width * page.width)),
          height: Math.max(1, Math.round(visual.crop.height * page.height))
        });
      }
      await pipeline.png().toFile(outputPath);
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "manga_panel",
        path: outputRelative,
        sha256: await sha256File(outputPath),
        provenance: {
          sourceId: source.id,
          locator: { sourceId: source.id, type: "page", page: visual.page },
          aiGenerated: false
        }
      });
      continue;
    }

    if (visual.type === "novel_quote") {
      const indexFile = path.join(root, "analysis/source-index/novel", `${visual.sourceId}.json`);
      if (!(await exists(indexFile))) {
        missing.push({ shotId: shot.id, reason: `小说索引缺失: ${visual.sourceId}` });
        continue;
      }
      const index = JSON.parse(await readFile(indexFile, "utf8")) as {
        chapters: Array<{ title: string; text: string }>;
      };
      const chapter = index.chapters.find((item) => item.title === visual.chapter);
      if (!chapter || !normalizeText(chapter.text).includes(normalizeText(visual.quote))) {
        missing.push({ shotId: shot.id, reason: `无法在 ${visual.sourceId}/${visual.chapter} 中精确匹配原文` });
        continue;
      }
      const outputRelative = `assets/quotes/${shot.id}.json`;
      const outputPath = path.join(root, outputRelative);
      await mkdir(path.dirname(outputPath), { recursive: true });
      await writeFile(outputPath, `${JSON.stringify({
        sourceId: visual.sourceId,
        chapter: visual.chapter,
        quote: visual.quote
      }, null, 2)}\n`, "utf8");
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "novel_quote",
        path: outputRelative,
        sha256: await sha256File(outputPath),
        provenance: {
          sourceId: visual.sourceId,
          locator: { sourceId: visual.sourceId, type: "chapter", chapter: visual.chapter, quote: visual.quote },
          aiGenerated: false
        }
      });
      continue;
    }

    if (visual.type === "diagram") {
      const outputRelative = `assets/diagrams/${shot.id}.json`;
      const outputPath = path.join(root, outputRelative);
      await mkdir(path.dirname(outputPath), { recursive: true });
      await writeFile(outputPath, `${JSON.stringify(visual, null, 2)}\n`, "utf8");
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "diagram",
        path: outputRelative,
        sha256: await sha256File(outputPath),
        provenance: { aiGenerated: false }
      });
      continue;
    }

    if (visual.type === "ai_visual") {
      const candidates = ["png", "jpg", "webp"].map((ext) => `assets/ai/${shot.id}.${ext}`);
      const existingAi = (await Promise.all(candidates.map(async (candidate) => ({
        relative: candidate,
        exists: await exists(path.join(root, candidate))
      })))).find((item) => item.exists);
      if (!existingAi) {
        missing.push({ shotId: shot.id, reason: `AI 示意画面未生成: ${candidates[0]}` });
        continue;
      }
      const outputPath = path.join(root, existingAi.relative);
      assets.push({
        id: `asset_${shot.id}`,
        shotId: shot.id,
        kind: "ai_visual",
        path: existingAi.relative,
        sha256: await sha256File(outputPath),
        provenance: { aiGenerated: true, attribution: visual.label }
      });
    }
  }

  const manifest = AssetManifestSchema.parse({ version: 1, assets, missing });
  await writeJsonAtomic(existingPath, manifest, AssetManifestSchema);
  return manifest;
}
```

Add CLI command `build-assets`:

```ts
import { materializeAssets } from "@story-diff/media";

program.command("build-assets <projectDir>")
  .action(async (projectDir) => {
    const manifest = await materializeAssets(projectDir);
    console.log(`Built ${manifest.assets.length} assets; missing ${manifest.missing.length}`);
    for (const missing of manifest.missing) {
      const level = missing.severity === "warning" ? "warning" : "error";
      console.error(`[${level}] ${missing.shotId}: ${missing.reason}`);
    }
    if (manifest.missing.some((item) => item.severity !== "warning")) process.exitCode = 1;
  });
```

Create `skills/asset-builder/SKILL.md`:

```markdown
---
name: asset-builder
description: "按分镜构建动画片段、漫画裁剪、原文卡、解释图和授权音频素材。"
---

# 素材构建

1. 读取分镜和素材索引。
2. 对需要动画片段的镜头：
   - 用 `find-clips` 查找候选区间；结果包含 `sourceId`、讲解点、选择理由、场景边界和缩略图。
   - 检查缩略图和场景边界，确认区间符合片段规则后，用候选的 `sourceId` 运行 `cut-clip`。
3. 对解释型画面、原文引用和漫画裁剪，运行 `npm run story-diff -- build-assets <projectDir>`。
4. 对免费 BGM/音效，先用 `add-audio` 下载并登记许可证和署名；不允许来源或许可证不清的素材。下载失败会记录为非阻塞的 warning 缺口，应在报告中说明。
5. AI 画面只允许用作背景、装饰或转场；把生成结果放在 `assets/ai/<shotId>.png` 后再运行 `build-assets`。
6. 运行 `npm run story-diff -- complete <projectDir> assets`。

规则：
- 原文匹配失败时禁止用近义句替代。
- 缺少画面时报告并返回分镜，不伪造素材。
- 外部音频必须通过许可证校验后才能完成素材阶段。
```

- [ ] **Step 4: Run asset tests and typecheck**

Run:

```bash
npm test -- tests/asset-materialization.test.ts
npm run typecheck
```

Expected: the asset materialization test passes and typecheck succeeds.

---

### Task 6: External Audio Licensing and Creative Integration

**Files:**
- Create: `packages/core/src/licensing.ts`
- Create: `packages/media/src/audio-assets.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `tests/audio-license.test.ts`
- Create: `tests/creative-integration.test.ts`

**Interfaces:**
- Consumes: `AssetManifest`、`EffectiveConfig`、`download` 注入的 `fetch`。
- Produces: `validateAudioLicenses(manifest, config)`、`downloadAudio(input)`、`addAudioAsset(projectDir, input)`。

- [ ] **Step 1: Write failing license and download tests**

```ts
import { readFile } from "node:fs/promises";
import path from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { validateAudioLicenses } from "../packages/core/src/licensing";
import { downloadAudio } from "../packages/media/src/audio-assets";

const baseAsset = {
  id: "asset_a1",
  shotId: "s1",
  kind: "audio" as const,
  path: "assets/audio/a1.mp3",
  sha256: "a".repeat(64),
  provenance: {
    aiGenerated: false,
    license: {
      licenseId: "CC-BY-4.0",
      title: "Theme",
      author: "Author",
      sourceUrl: "https://example.com/theme",
      attributionText: "Theme by Author, CC BY 4.0",
      obtainedAt: "2026-12-20T00:00:00.000Z"
    }
  }
};

describe("audio licensing", () => {
  it("accepts attributed CC-BY and rejects missing attribution", () => {
    expect(validateAudioLicenses({ version: 1, assets: [baseAsset], missing: [] }, DEFAULT_CONFIG)).toEqual([]);
    const issues = validateAudioLicenses({
      version: 1,
      assets: [{
        ...baseAsset,
        provenance: { ...baseAsset.provenance, license: { ...baseAsset.provenance.license, attributionText: "" } }
      }],
      missing: []
    } as never, DEFAULT_CONFIG);
    expect(issues.some((issue) => issue.code === "missing_attribution")).toBe(true);
  });

  it("downloads bytes through an injected fetch", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-audio-"));
    const output = path.join(dir, "theme.mp3");
    const fetchImpl = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    await downloadAudio({ url: "https://example.com/theme.mp3", outputPath: output, fetchImpl });
    expect(await readFile(output)).toEqual(Buffer.from([1, 2, 3]));
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/audio-license.test.ts tests/creative-integration.test.ts`

Expected: FAIL because licensing and audio asset modules do not exist.

- [ ] **Step 3: Implement license validation and audio registration**

Create `packages/core/src/licensing.ts`:

```ts
import type { AssetManifest, EffectiveConfig, QaIssue } from "./index";

export function validateAudioLicenses(
  manifest: AssetManifest,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  for (const asset of manifest.assets.filter((item) => item.kind === "audio")) {
    const license = asset.provenance.license;
    if (!license) {
      issues.push({
        code: "missing_license",
        severity: "error",
        message: `音频素材 ${asset.id} 缺少许可证信息`,
        stage: "assets"
      });
      continue;
    }
    if (!config.research.allowedAudioLicenses.includes(license.licenseId)) {
      issues.push({
        code: "license_not_allowed",
        severity: "error",
        message: `音频素材 ${asset.id} 的许可证 ${license.licenseId} 不在允许列表`,
        stage: "assets"
      });
    }
    if (license.licenseId.startsWith("CC-BY") && license.attributionText.trim().length === 0) {
      issues.push({
        code: "missing_attribution",
        severity: "error",
        message: `CC-BY 音频素材 ${asset.id} 缺少署名`,
        stage: "assets"
      });
    }
  }
  return issues;
}
```

Create `packages/media/src/audio-assets.ts`:

```ts
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type AssetManifest
} from "@story-diff/core";
import { validateAudioLicenses } from "@story-diff/core";

export async function downloadAudio(input: {
  url: string;
  outputPath: string;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
}): Promise<{ bytes: number }> {
  const response = await (input.fetchImpl ?? fetch)(input.url);
  if (!response.ok) throw new Error(`Audio download failed: ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const maxBytes = input.maxBytes ?? 20 * 1024 * 1024;
  if (buffer.length > maxBytes) throw new Error("Audio file exceeds size limit");
  await mkdir(path.dirname(input.outputPath), { recursive: true });
  await writeFile(input.outputPath, buffer);
  return { bytes: buffer.length };
}

export async function addAudioAsset(projectDir: string, input: {
  shotId: string;
  url: string;
  title: string;
  author: string;
  licenseId: string;
  attributionText: string;
  extension: string;
  fetchImpl?: typeof fetch;
}): Promise<AssetManifest> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema);
  const manifestPath = path.join(root, "assets/asset-manifest.json");
  let manifest: AssetManifest = { version: 1, assets: [], missing: [] };
  try {
    manifest = await readJsonFile(manifestPath, AssetManifestSchema);
  } catch {
    manifest = { version: 1, assets: [], missing: [] };
  }

  const relativePath = `assets/audio/${input.shotId}.${input.extension}`;
  const outputPath = path.join(root, relativePath);
  await downloadAudio({ url: input.url, outputPath, fetchImpl: input.fetchImpl });
  const asset = {
    id: `asset_audio_${input.shotId}`,
    shotId: input.shotId,
    kind: "audio" as const,
    path: relativePath,
    sha256: await sha256File(outputPath),
    provenance: {
      license: {
        licenseId: input.licenseId,
        title: input.title,
        author: input.author,
        sourceUrl: input.url,
        attributionText: input.attributionText,
        obtainedAt: new Date().toISOString()
      },
      aiGenerated: false
    }
  };

  const next = AssetManifestSchema.parse({
    ...manifest,
    assets: [...manifest.assets.filter((item) => item.id !== asset.id), asset]
  });
  const issues = validateAudioLicenses(next, config).filter((issue) => issue.severity === "error");
  if (issues.length > 0) throw new Error(issues.map((issue) => issue.message).join("\n"));
  await writeJsonAtomic(manifestPath, next, AssetManifestSchema);
  return next;
}
```

Add CLI command `add-audio`:

```ts
import { addAudioAsset } from "@story-diff/media";

program.command("add-audio <projectDir>")
  .requiredOption("--shot <shotId>", "shot id")
  .requiredOption("--url <url>", "source URL")
  .requiredOption("--title <title>", "audio title")
  .requiredOption("--author <author>", "audio author")
  .requiredOption("--license <licenseId>", "license id")
  .requiredOption("--attribution <text>", "attribution text")
  .option("--ext <extension>", "file extension", "mp3")
  .action(async (projectDir, options) => {
    const manifest = await addAudioAsset(projectDir, {
      shotId: options.shot,
      url: options.url,
      title: options.title,
      author: options.author,
      licenseId: options.license,
      attributionText: options.attribution,
      extension: options.ext
    });
    console.log(`Registered audio asset; total assets: ${manifest.assets.length}`);
  });
```

Modify `packages/cli/src/stage-validators.ts` for `assets`:

```ts
if (stage === "assets") {
  const manifest = AssetManifestSchema.parse(artifact);
  const config = await readJsonFile(path.join(projectDir, "config.effective.json"), EffectiveConfigSchema);
  const issues = validateAudioLicenses(manifest, config);
  for (const missing of manifest.missing) {
    issues.push({
      code: "missing_asset",
      severity: "error",
      message: `镜头 ${missing.shotId} 缺少素材: ${missing.reason}`,
      stage: "assets"
    });
  }
  return issues;
}
```

Create `tests/creative-integration.test.ts` with an end-to-end creative fixture:

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { auditScript } from "../packages/core/src/fact-audit";
import { validateEpisodePlan } from "../packages/core/src/creative";
import { validateStoryboard } from "../packages/core/src/storyboard";

describe("creative pipeline integration", () => {
  it("connects evidence, plan, script, and storyboard through shared ids", () => {
    const evidence = {
      version: 1 as const,
      items: [{
        id: "e1",
        claim: "动画在第三集新增了对峙",
        medium: "anime" as const,
        status: "verified" as const,
        locators: [{ sourceId: "src_anime", type: "time" as const, startSeconds: 1, endSeconds: 4 }]
      }]
    };
    const config = {
      ...DEFAULT_CONFIG,
      video: { ...DEFAULT_CONFIG.video, targetMinSeconds: 5, targetMaxSeconds: 60 },
      clips: { ...DEFAULT_CONFIG.clips, minSeconds: 1, maxSeconds: 4 }
    };
    const plan = {
      version: 1 as const,
      selectedOptionId: "o1",
      options: [
        { id: "o1", title: "A", thesis: "A", angle: "A", outline: ["一", "二"], estimatedSeconds: 20, evidenceIds: ["e1"], risks: [] },
        { id: "o2", title: "B", thesis: "B", angle: "B", outline: ["一", "二"], estimatedSeconds: 20, evidenceIds: ["e1"], risks: [] },
        { id: "o3", title: "C", thesis: "C", angle: "C", outline: ["一", "二"], estimatedSeconds: 20, evidenceIds: ["e1"], risks: [] }
      ]
    };
    const script = {
      version: 1 as const,
      title: "A",
      thesis: "A",
      beats: [{
        id: "b1", order: 0, text: "动画新增了对峙。", claimType: "factual" as const,
        plannedSeconds: 20, evidenceIds: ["e1"], visualIntent: "对比", spoiler: false
      }]
    };
    const storyboard = {
      version: 1 as const,
      shots: [{
        id: "s1", order: 0, beatId: "b1", plannedSeconds: 20, narration: "动画新增了对峙。",
        visual: { type: "original_clip" as const, sourceId: "src_anime", startSeconds: 1, endSeconds: 4, evidenceIds: ["e1"] }
      }]
    };

    expect(validateEpisodePlan(plan, evidence, config)).toEqual([]);
    expect(auditScript(script, evidence, config)).toEqual({ passed: true, issues: [] });
    expect(validateStoryboard(storyboard, script, evidence, config)).toEqual([]);
  });
});
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test
npm run typecheck
```

Expected: all tests pass, including license, asset, and creative integration tests, and typecheck succeeds.

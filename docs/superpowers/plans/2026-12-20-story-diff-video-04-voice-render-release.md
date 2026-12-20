# Story Diff Video Voice, Render, and Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 基于本机 IndexTTS 生成旁白和字幕，把分镜与素材组装为 Remotion 时间轴，渲染 16:9 成片并生成质检报告和发布包。

**Architecture:** `@story-diff/core` 负责时间轴计算和渲染前规则；`@story-diff/media` 负责 IndexTTS 调用、字幕渲染、Remotion 命令和成片检测；`templates/remotion` 只消费时间轴数据。发布阶段把成片、字幕、封面、元数据、来源和许可证报告汇总到 `release/`。

**Tech Stack:** Node.js 22、TypeScript、Python 3.11、IndexTTS、FFmpeg/ffprobe、Remotion、React、fflate。

**Spec:** `docs/superpowers/specs/2026-12-20-story-diff-video-repo-design.md`

## Global Constraints

- 默认成片为 1920×1080、30fps、5–15 分钟、H.264/AAC MP4。
- 时间轴必须使用 IndexTTS 实际音频时长，不通过加速语音或截断音频硬凑时长。
- 动画原片单段 3–8 秒、总占比不超过 20%、禁止连续原片镜头；项目配置可覆盖。
- 字幕默认最多 2 行、每行最多 18 个字符，同时输出烧录字幕和 SRT/ASS。
- AI 画面必须在画面和素材清单中标注。
- BGM/音效必须在渲染前通过许可证和署名检查。
- 自动测试不依赖 GPU、IndexTTS 模型或 Remotion 浏览器；真实渲染使用本机集成测试。
- 未经用户明确要求，不创建 Git 提交。

---

### Task 1: Local IndexTTS Adapter

**Files:**
- Create: `adapters/indextts/runner.py`
- Create: `tests/helpers/fake-indextts/indextts/__init__.py`
- Create: `tests/helpers/fake-indextts/indextts/infer_v2.py`
- Create: `packages/media/src/indextts.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `skills/voiceover-indextts/SKILL.md`
- Create: `tests/indextts-adapter.test.ts`

**Interfaces:**
- Consumes: `Script`、`EffectiveConfig`、FFprobe。
- Produces: `synthesizeVoiceover({ projectDir, script, config, runnerPath? }): Promise<VoiceTiming>` 和 `voice-timing.json`。

- [ ] **Step 1: Write a failing adapter test using a fake IndexTTS module**

```ts
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { synthesizeVoiceover } from "../packages/media/src/indextts";

describe("IndexTTS adapter", () => {
  it("synthesizes every segment and computes contiguous timing", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-tts-"));
    await mkdir(path.join(projectDir, "assets"), { recursive: true });
    const fakeRepo = path.resolve("tests/helpers/fake-indextts");
    const config = {
      ...DEFAULT_CONFIG,
      voice: {
        ...DEFAULT_CONFIG.voice,
        pythonPath: "python3",
        repoPath: fakeRepo,
        modelVersion: "v2" as const,
        modelDir: "unused",
        cfgPath: "unused.yaml",
        referenceAudio: "reference.wav",
        device: "cpu"
      }
    };
    const script = {
      version: 1 as const,
      title: "测试",
      thesis: "测试",
      beats: [
        { id: "b1", order: 0, text: "第一句。", claimType: "transition" as const, plannedSeconds: 5, evidenceIds: [], visualIntent: "开场", spoiler: false },
        { id: "b2", order: 1, text: "第二句。", claimType: "transition" as const, plannedSeconds: 5, evidenceIds: [], visualIntent: "对比", spoiler: false }
      ]
    };

    const timing = await synthesizeVoiceover({ projectDir, script, config });
    expect(timing.segments).toHaveLength(2);
    expect(timing.segments.every((segment) => segment.status === "ok")).toBe(true);
    expect(timing.segments[0]).toMatchObject({ startSeconds: 0, durationSeconds: 2 });
    expect(timing.segments[1]).toMatchObject({ startSeconds: 2, durationSeconds: 2 });
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/indextts-adapter.test.ts`

Expected: FAIL because the adapter and fake module do not exist.

- [ ] **Step 3: Implement the Python runner and TypeScript adapter**

Create `tests/helpers/fake-indextts/indextts/__init__.py` as an empty file.

Create `tests/helpers/fake-indextts/indextts/infer_v2.py`:

```python
import math
import struct
import wave


class IndexTTS2:
    def __init__(self, cfg_path=None, model_dir=None):
        self.cfg_path = cfg_path
        self.model_dir = model_dir

    def infer(self, spk_audio_prompt, text, output_path, verbose=False):
        sample_rate = 16000
        duration_seconds = 2
        with wave.open(output_path, "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(sample_rate)
            frames = b"".join(
                struct.pack("<h", int(3000 * math.sin(2 * math.pi * 440 * index / sample_rate)))
                for index in range(sample_rate * duration_seconds)
            )
            handle.writeframes(frames)


IndexTTS = IndexTTS2
```

Create `adapters/indextts/runner.py`:

```python
import argparse
import inspect
import json
import os
import sys
from pathlib import Path


def supported_kwargs(callable_obj, desired):
    signature = inspect.signature(callable_obj)
    if any(param.kind == inspect.Parameter.VAR_KEYWORD for param in signature.parameters.values()):
        return desired
    return {key: value for key, value in desired.items() if key in signature.parameters}


def load_model(request):
    repo_path = request.get("repoPath")
    if repo_path:
        sys.path.insert(0, str(repo_path))
    if request.get("modelVersion") == "v1":
        from indextts.infer import IndexTTS
        cls = IndexTTS
    else:
        from indextts.infer_v2 import IndexTTS2
        cls = IndexTTS2
    desired = {
        "model_dir": request.get("modelDir"),
        "cfg_path": request.get("cfgPath"),
        "device": request.get("device")
    }
    kwargs = supported_kwargs(cls.__init__, desired)
    return cls(**kwargs)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--response", required=True)
    args = parser.parse_args()
    request = json.loads(Path(args.request).read_text(encoding="utf-8"))
    response = {"version": 1, "segments": []}

    if str(request.get("device", "")).startswith("cpu"):
        os.environ["CUDA_VISIBLE_DEVICES"] = ""

    try:
        model = load_model(request)
        reference = request.get("referenceAudio")
        if not reference:
            raise RuntimeError("referenceAudio is required for IndexTTS")
        output_dir = Path(request["outputDir"])
        output_dir.mkdir(parents=True, exist_ok=True)

        for segment in request["segments"]:
            output_path = output_dir / f"{segment['id']}.wav"
            try:
                infer_kwargs = supported_kwargs(model.infer, {
                    "spk_audio_prompt": reference,
                    "text": segment["text"],
                    "output_path": str(output_path),
                    "verbose": False
                })
                model.infer(**infer_kwargs)
                response["segments"].append({
                    "id": segment["id"],
                    "path": str(output_path),
                    "status": "ok",
                    "error": None
                })
            except Exception as error:
                response["segments"].append({
                    "id": segment["id"],
                    "path": str(output_path),
                    "status": "failed",
                    "error": str(error)
                })
    except Exception as error:
        for segment in request["segments"]:
            response["segments"].append({
                "id": segment["id"],
                "path": "",
                "status": "failed",
                "error": str(error)
            })

    Path(args.response).write_text(
        json.dumps(response, ensure_ascii=False, indent=2),
        encoding="utf-8"
    )


if __name__ == "__main__":
    main()
```

Create `packages/media/src/indextts.ts`:

```ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import {
  VoiceTimingSchema,
  writeJsonAtomic,
  type EffectiveConfig,
  type Script,
  type VoiceTiming
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function resolveFromProject(projectDir: string, value: string | null): string | null {
  return value === null ? null : path.resolve(projectDir, value);
}

export async function synthesizeVoiceover(input: {
  projectDir: string;
  script: Script;
  config: EffectiveConfig;
  runnerPath?: string;
}): Promise<VoiceTiming> {
  const root = path.resolve(input.projectDir);
  const outputDir = path.join(root, "assets/voice");
  await mkdir(outputDir, { recursive: true });
  const beats = [...input.script.beats].sort((left, right) => left.order - right.order);
  const requestPath = path.join(outputDir, "request.json");
  const responsePath = path.join(outputDir, "response.json");
  const request = {
    version: 1,
    repoPath: resolveFromProject(root, input.config.voice.repoPath),
    modelVersion: input.config.voice.modelVersion,
    modelDir: resolveFromProject(root, input.config.voice.modelDir),
    cfgPath: resolveFromProject(root, input.config.voice.cfgPath),
    referenceAudio: resolveFromProject(root, input.config.voice.referenceAudio),
    device: input.config.voice.device,
    speed: input.config.voice.speed,
    outputDir,
    segments: beats.map((beat) => ({ id: beat.id, text: beat.text }))
  };
  await writeFile(requestPath, `${JSON.stringify(request, null, 2)}\n`, "utf8");

  const runnerPath = input.runnerPath ?? path.join(REPO_ROOT, "adapters/indextts/runner.py");
  await execa(input.config.voice.pythonPath, [
    runnerPath, "--request", requestPath, "--response", responsePath
  ]);
  const response = JSON.parse(await readFile(responsePath, "utf8")) as {
    segments: Array<{ id: string; path: string; status: "ok" | "failed"; error: string | null }>;
  };
  const responseById = new Map(response.segments.map((segment) => [segment.id, segment]));
  const segments = [];
  let cursor = 0;

  for (const beat of beats) {
    const result = responseById.get(beat.id);
    if (!result || result.status !== "ok") {
      const failedPath = result?.path
        ? path.relative(root, result.path).split(path.sep).join("/")
        : `assets/voice/missing-${beat.id}.wav`;
      segments.push({
        id: `voice_${beat.id}`,
        beatId: beat.id,
        text: beat.text,
        path: failedPath,
        startSeconds: cursor,
        endSeconds: cursor + 0.001,
        durationSeconds: 0.001,
        status: "failed" as const,
        error: result?.error ?? "IndexTTS did not return a result"
      });
      continue;
    }
    const duration = (await probeMedia(result.path)).durationSeconds;
    segments.push({
      id: `voice_${beat.id}`,
      beatId: beat.id,
      text: beat.text,
      path: path.relative(root, result.path).split(path.sep).join("/"),
      startSeconds: cursor,
      endSeconds: cursor + duration,
      durationSeconds: duration,
      status: "ok" as const
    });
    cursor += duration;
  }

  const timing = VoiceTimingSchema.parse({
    version: 1,
    provider: "indextts",
    segments,
    totalDurationSeconds: cursor
  });
  await writeJsonAtomic(
    path.join(root, "assets/voice-timing.json"),
    timing,
    VoiceTimingSchema
  );
  return timing;
}
```

Add CLI `voiceover`:

```ts
import { synthesizeVoiceover } from "@story-diff/media";
import { ScriptSchema } from "@story-diff/core";

program.command("voiceover <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const script = await readJsonFile(path.join(root, "creative/script.json"), ScriptSchema);
    const timing = await synthesizeVoiceover({ projectDir: root, script, config: project.config });
    const failures = timing.segments.filter((segment) => segment.status === "failed");
    if (failures.length > 0) {
      for (const failure of failures) console.error(`${failure.beatId}: ${failure.error}`);
      process.exitCode = 1;
    } else {
      console.log(`Generated ${timing.segments.length} voice segments`);
    }
  });
```

Modify `packages/cli/src/stage-validators.ts` for `voiceover`:

```ts
if (stage === "voiceover") {
  const timing = VoiceTimingSchema.parse(artifact);
  const script = await readJsonFile(path.join(projectDir, "creative/script.json"), ScriptSchema);
  const issues = [];
  const beatIds = new Set(script.beats.map((beat) => beat.id));
  for (const segment of timing.segments) {
    if (segment.status !== "ok") {
      issues.push({ code: "voice_failed", severity: "error", message: `配音失败: ${segment.beatId}`, stage: "voiceover" });
    }
    beatIds.delete(segment.beatId);
  }
  for (const beatId of beatIds) {
    issues.push({ code: "missing_voice_segment", severity: "error", message: `缺少脚本段配音: ${beatId}`, stage: "voiceover" });
  }
  return issues;
}
```

Create `skills/voiceover-indextts/SKILL.md`:

```markdown
---
name: voiceover-indextts
description: "调用本机 IndexTTS 为脚本语义段生成旁白，并记录真实音频时长。"
---

# IndexTTS 配音

1. 读取 `config.effective.json` 的 `voice` 配置，确认 Python 路径、IndexTTS 仓库、模型目录、配置文件和音色参考音频正确。
2. 运行 `npm run story-diff -- voiceover <projectDir>`。
3. 如果有失败分段，定位模型路径、显存、依赖或文本问题；修复后重跑。
4. 检查 `assets/voice-timing.json` 中所有分段为 `ok`，且覆盖全部脚本段。
5. 运行 `npm run story-diff -- complete <projectDir> voiceover`，把 CLI 修改写入 `state.json`。

规则：
- 禁止用静音文件、空文件或未生成的占位音频冒充成功。
- 失败时保留 `response.json` 和日志，不把阶段标记为完成。
- 实际时长不符合目标范围时返回脚本阶段，不改播放速率。
```

- [ ] **Step 4: Run the tests and typecheck**

Run:

```bash
npm test -- tests/indextts-adapter.test.ts
npm run typecheck
```

Expected: the adapter test passes and typecheck succeeds.

---

### Task 2: Subtitle Timing and SRT/ASS Output

**Files:**
- Create: `packages/media/src/subtitle-timing.ts`
- Create: `packages/core/src/subtitles.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `skills/subtitle-timing/SKILL.md`
- Create: `tests/subtitle-timing.test.ts`

**Interfaces:**
- Consumes: `VoiceTiming`、`EffectiveConfig`、`SubtitleFile`。
- Produces: `splitCaptionChunks(text, maxCharsPerLine, maxLines)`、`buildSubtitleCues(timing, config)`、`renderSrt(cues)`、`renderAss(cues)`、`writeSubtitleFiles(projectDir)`。

- [ ] **Step 1: Write failing subtitle tests**

```ts
import { describe, expect, it } from "vitest";
import { buildSubtitleCues, renderAss, renderSrt } from "../packages/media/src/subtitle-timing";
import { DEFAULT_CONFIG } from "../packages/core/src/config";

describe("subtitle timing", () => {
  it("splits long Chinese text and allocates segment time by length", () => {
    const config = {
      ...DEFAULT_CONFIG,
      subtitles: { ...DEFAULT_CONFIG.subtitles, maxCharsPerLine: 4, maxLines: 1 }
    };
    const cues = buildSubtitleCues({
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 4,
      segments: [{
        id: "voice_b1", beatId: "b1", text: "第一句，第二句。",
        path: "assets/voice/b1.wav", startSeconds: 0, endSeconds: 4,
        durationSeconds: 4, status: "ok"
      }]
    }, config);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ startSeconds: 0, endSeconds: 2 });
    expect(cues[1]).toMatchObject({ startSeconds: 2, endSeconds: 4 });
    const srt = renderSrt(cues);
    expect(srt).toContain("00:00:00,000 --> 00:00:02,000");
    const ass = renderAss(cues);
    expect(ass).toContain("Dialogue: 0,0:00:00.00,0:00:02.00");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/subtitle-timing.test.ts`

Expected: FAIL because subtitle timing does not exist.

- [ ] **Step 3: Implement subtitle generation and validation**

Create `packages/media/src/subtitle-timing.ts`:

```ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  SubtitleFileSchema,
  VoiceTimingSchema,
  EffectiveConfigSchema,
  readJsonFile,
  writeJsonAtomic,
  type EffectiveConfig,
  type SubtitleFile,
  type VoiceTiming
} from "@story-diff/core";

function wrapChunk(chunk: string, maxCharsPerLine: number): string {
  const lines = [];
  for (let index = 0; index < chunk.length; index += maxCharsPerLine) {
    lines.push(chunk.slice(index, index + maxCharsPerLine));
  }
  return lines.join("\n");
}

export function splitCaptionChunks(
  text: string,
  maxCharsPerLine: number,
  maxLines: number
): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  const maxChars = maxCharsPerLine * maxLines;
  const chunks: string[] = [];
  let rest = normalized;
  while (rest.length > maxChars) {
    let cut = maxChars;
    for (let index = maxChars - 1; index >= Math.floor(maxChars / 2); index -= 1) {
      if (/[。！？；，、,.!?; ]/.test(rest[index] ?? "")) {
        cut = index + 1;
        break;
      }
    }
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest.length > 0) chunks.push(rest);
  return chunks.map((chunk) => wrapChunk(chunk, maxCharsPerLine));
}

export function buildSubtitleCues(timing: VoiceTiming, config: EffectiveConfig): SubtitleFile["cues"] {
  const cues = [];
  for (const segment of timing.segments.filter((item) => item.status === "ok")) {
    const chunks = splitCaptionChunks(segment.text, config.subtitles.maxCharsPerLine, config.subtitles.maxLines);
    const weights = chunks.map((chunk) => Math.max(1, chunk.replace(/\s/g, "").length));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let cursor = segment.startSeconds;
    chunks.forEach((chunk, index) => {
      const isLast = index === chunks.length - 1;
      const duration = isLast
        ? segment.endSeconds - cursor
        : (segment.durationSeconds * weights[index]!) / totalWeight;
      const end = isLast ? segment.endSeconds : cursor + duration;
      cues.push({
        id: `cue_${segment.id}_${String(index + 1).padStart(2, "0")}`,
        startSeconds: Number(cursor.toFixed(3)),
        endSeconds: Number(end.toFixed(3)),
        text: chunk
      });
      cursor = end;
    });
  }
  return cues;
}

function timestampSrt(seconds: number): string {
  const millis = Math.round(seconds * 1000);
  const hours = Math.floor(millis / 3_600_000);
  const minutes = Math.floor((millis % 3_600_000) / 60_000);
  const secs = Math.floor((millis % 60_000) / 1000);
  const ms = millis % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

function timestampAss(seconds: number): string {
  const centis = Math.round(seconds * 100);
  const hours = Math.floor(centis / 360_000);
  const minutes = Math.floor((centis % 360_000) / 6000);
  const secs = Math.floor((centis % 6000) / 100);
  const cs = centis % 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

export function renderSrt(cues: SubtitleFile["cues"]): string {
  return cues.map((cue, index) => [
    index + 1,
    `${timestampSrt(cue.startSeconds)} --> ${timestampSrt(cue.endSeconds)}`,
    cue.text,
    ""
  ].join("\n")).join("\n");
}

export function renderAss(cues: SubtitleFile["cues"]): string {
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1920",
    "PlayResY: 1080",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Default,Noto Sans CJK SC,58,&H00FFFFFF,&H000000FF,&H00101010,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,80,80,70,1",
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text"
  ];
  const events = cues.map((cue) =>
    `Dialogue: 0,${timestampAss(cue.startSeconds)},${timestampAss(cue.endSeconds)},Default,,0,0,0,,${cue.text.replace(/\n/g, "\\N")}`
  );
  return [...header, ...events, ""].join("\n");
}

export async function writeSubtitleFiles(projectDir: string): Promise<SubtitleFile> {
  const root = path.resolve(projectDir);
  const config = await readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema);
  const timing = await readJsonFile(path.join(root, "assets/voice-timing.json"), VoiceTimingSchema);
  const cues = buildSubtitleCues(timing, config);
  const file = SubtitleFileSchema.parse({ version: 1, cues });
  const releaseDir = path.join(root, "release/subtitles");
  await mkdir(releaseDir, { recursive: true });
  await writeJsonAtomic(path.join(root, "assets/subtitles.json"), file, SubtitleFileSchema);
  if (config.subtitles.formats.includes("srt")) {
    await writeFile(path.join(releaseDir, "final.srt"), renderSrt(cues), "utf8");
  }
  if (config.subtitles.formats.includes("ass")) {
    await writeFile(path.join(releaseDir, "final.ass"), renderAss(cues), "utf8");
  }
  return file;
}
```

Create `packages/core/src/subtitles.ts`:

```ts
import type { EffectiveConfig, QaIssue, SubtitleFile, VoiceTiming } from "./index";

export function validateSubtitles(
  subtitles: SubtitleFile,
  timing: VoiceTiming,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  let previousEnd = 0;
  for (const cue of subtitles.cues) {
    const lines = cue.text.split("\n");
    if (lines.length > config.subtitles.maxLines) {
      issues.push({ code: "subtitle_too_many_lines", severity: "error", message: `字幕 ${cue.id} 超过 ${config.subtitles.maxLines} 行`, stage: "subtitles" });
    }
    if (lines.some((line) => Array.from(line).length > config.subtitles.maxCharsPerLine)) {
      issues.push({ code: "subtitle_line_too_long", severity: "error", message: `字幕 ${cue.id} 单行过长`, stage: "subtitles" });
    }
    if (cue.startSeconds < previousEnd - 0.001) {
      issues.push({ code: "subtitle_overlap", severity: "error", message: `字幕 ${cue.id} 与前一条重叠`, stage: "subtitles" });
    }
    previousEnd = cue.endSeconds;
  }
  for (const segment of timing.segments.filter((item) => item.status === "ok")) {
    const covered = subtitles.cues.some(
      (cue) => cue.startSeconds >= segment.startSeconds - 0.001 &&
        cue.endSeconds <= segment.endSeconds + 0.001
    );
    if (!covered) {
      issues.push({ code: "subtitle_coverage", severity: "error", message: `配音段 ${segment.id} 没有字幕`, stage: "subtitles" });
    }
  }
  return issues;
}
```

Add CLI `subtitles` and stage validator for `subtitles`.

Create `skills/subtitle-timing/SKILL.md`:

```markdown
---
name: subtitle-timing
description: "根据 IndexTTS 实际分段时长生成中文断句、SRT 和 ASS 字幕。"
---

# 字幕与时间轴

1. 读取 `assets/voice-timing.json` 与 `config.effective.json`。
2. 运行 `npm run story-diff -- subtitles <projectDir>`，生成：
   - `assets/subtitles.json`
   - `release/subtitles/final.srt`
   - `release/subtitles/final.ass`
3. 运行 `npm run story-diff -- validate <projectDir> --stage subtitles`。
4. 无错误后运行 `npm run story-diff -- complete <projectDir> subtitles`。

规则：
- 字幕时间必须落在对应配音分段内，且不重叠。
- 不手工伪造时间码；修改文本后重新生成字幕。
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/subtitle-timing.test.ts
npm run typecheck
```

Expected: the subtitle test passes and typecheck succeeds.

---

### Task 3: Timeline Assembly and Pre-render QA

**Files:**
- Modify: `packages/core/src/schemas/assets.ts`
- Modify: `packages/core/src/index.ts`
- Create: `packages/core/src/timeline.ts`
- Create: `packages/cli/src/timeline-service.ts`
- Modify: `packages/cli/src/main.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Modify: `tests/creative-assets-schemas.test.ts`
- Create: `tests/timeline.test.ts`
- Create: `tests/timeline-integration.test.ts`

**Interfaces:**
- Consumes: `Storyboard`、`Script`、`VoiceTiming`、`SubtitleFile`、`AssetManifest`、`EvidenceStore`、`EffectiveConfig`。
- Produces: `buildTimeline(input): { timeline: Timeline; issues: QaIssue[] }`、`validatePreRender(input): QaReport`、`buildProjectTimeline(projectDir): Promise<{ timeline: Timeline; report: QaReport }>`。

**原片占比的唯一生产校验点：** Plan 3 的 `evaluateClipPolicy` 只有在成片时间轴确定后才有完整总时长，因此生产环境由 `buildTimeline` 与 `validatePreRender` 调用它；结果保存在 `TimelineSchema.clipStats` 中，其违规项并入渲染前 QA issues。Plan 3 的素材阶段只校验素材文件、哈希和镜头覆盖，不增加按计划秒数估算的占比检查。本任务必须添加跨阶段集成测试 `tests/timeline-integration.test.ts`，串联 Plan 3 的 `storyboard` / `asset-manifest` 与本任务的 `buildTimeline` / `validatePreRender`，断言 `clipStats` 的原片秒数、总占比以及超限违规。

- [ ] **Step 1: Write failing timeline tests**

```ts
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { buildTimeline, validatePreRender } from "../packages/core/src/timeline";

describe("timeline assembly", () => {
  it("allocates flexible shots around fixed original clips and checks the target duration", () => {
    const config = {
      ...DEFAULT_CONFIG,
      video: { ...DEFAULT_CONFIG.video, targetMinSeconds: 5, targetMaxSeconds: 30 },
      clips: { ...DEFAULT_CONFIG.clips, minSeconds: 1, maxSeconds: 4 }
    };
    const script = {
      version: 1 as const, title: "测试", thesis: "测试",
      beats: [{ id: "b1", order: 0, text: "一段解说。", claimType: "transition" as const, plannedSeconds: 4, evidenceIds: [], visualIntent: "片段", spoiler: false }]
    };
    const storyboard = {
      version: 1 as const,
      shots: [
        { id: "s1", order: 0, beatId: "b1", plannedSeconds: 3, narration: "一段", visual: { type: "original_clip" as const, sourceId: "src", startSeconds: 0, endSeconds: 3, evidenceIds: [] } },
        { id: "s2", order: 1, beatId: "b1", plannedSeconds: 1, narration: "解说。", visual: { type: "diagram" as const, diagramType: "timeline" as const, data: {}, evidenceIds: [] } }
      ]
    };
    const voiceTiming = {
      version: 1 as const, provider: "indextts" as const, totalDurationSeconds: 4,
      segments: [{ id: "voice_b1", beatId: "b1", text: "一段解说。", path: "assets/voice/b1.wav", startSeconds: 0, endSeconds: 4, durationSeconds: 4, status: "ok" as const }]
    };
    const subtitles = { version: 1 as const, cues: [{ id: "cue1", startSeconds: 0, endSeconds: 4, text: "一段解说。" }] };
    const assets = {
      version: 1 as const,
      missing: [],
      assets: [
        { id: "asset_s1", shotId: "s1", kind: "original_clip" as const, path: "assets/clips/s1.mp4", sha256: "a".repeat(64), durationSeconds: 3, provenance: { sourceId: "src", aiGenerated: false } },
        { id: "asset_s2", shotId: "s2", kind: "diagram" as const, path: "assets/diagrams/s2.json", sha256: "b".repeat(64), provenance: { aiGenerated: false } }
      ]
    };
    const result = buildTimeline({ config, script, storyboard, voiceTiming, subtitles, assets, evidence: { version: 1, items: [] } });
    expect(result.timeline.shots.map((shot) => [shot.startSeconds, shot.endSeconds])).toEqual([[0, 3], [3, 4]]);
    expect(result.timeline.clipStats.totalRatio).toBeCloseTo(0.75);
    expect(result.issues.some((issue) => issue.code === "duration_out_of_range")).toBe(true);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/timeline.test.ts`

Expected: FAIL because timeline modules do not exist.

- [ ] **Step 3: Implement timeline calculation, pre-render QA, and CLI service**

Modify `packages/core/src/schemas/assets.ts` to add an audio track:

```ts
export const TimelineAudioSchema = z.object({
  id: z.string().min(1),
  beatId: z.string().min(1),
  assetId: z.string().min(1).nullable(),
  path: z.string().min(1),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  volume: z.number().min(0).max(1)
}).strict().refine((value) => value.endSeconds > value.startSeconds, {
  message: "endSeconds must exceed startSeconds",
  path: ["endSeconds"]
});

export const TimelineSchema = z.object({
  version: z.literal(1),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().int().positive(),
  durationSeconds: z.number().positive(),
  shots: z.array(TimelineShotSchema),
  audio: z.array(TimelineAudioSchema),
  subtitles: z.array(SubtitleCueSchema),
  clipStats: ClipStatsSchema
}).strict();
```

Update the existing timeline fixture in `tests/creative-assets-schemas.test.ts` by adding `audio: []`.

Create `packages/core/src/timeline.ts`:

```ts
import {
  TimelineSchema,
  QaReportSchema,
  type AssetManifest,
  type EffectiveConfig,
  type EvidenceStore,
  type QaIssue,
  type QaReport,
  type Script,
  type Storyboard,
  type SubtitleFile,
  type Timeline,
  type VoiceTiming
} from "./index";
import { evaluateClipPolicy } from "./clip-policy";
import { auditScript } from "./fact-audit";
import { validateAudioLicenses } from "./licensing";
import { validateSubtitles } from "./subtitles";

export function buildTimeline(input: {
  config: EffectiveConfig;
  script: Script;
  storyboard: Storyboard;
  voiceTiming: VoiceTiming;
  subtitles: SubtitleFile;
  assets: AssetManifest;
  evidence: EvidenceStore;
}): { timeline: Timeline; issues: QaIssue[] } {
  const issues: QaIssue[] = [];
  const shotsByBeat = new Map<string, typeof input.storyboard.shots>();
  for (const shot of input.storyboard.shots) {
    shotsByBeat.set(shot.beatId, [...(shotsByBeat.get(shot.beatId) ?? []), shot]);
  }
  const beats = [...input.script.beats].sort((left, right) => left.order - right.order);
  const timelineShots = [];
  const audio = [];
  const beatStarts = new Map<string, number>();
  let cursor = 0;

  for (const beat of beats) {
    const voice = input.voiceTiming.segments.find((segment) => segment.beatId === beat.id && segment.status === "ok");
    const beatShots = [...(shotsByBeat.get(beat.id) ?? [])].sort((left, right) => left.order - right.order);
    if (!voice) {
      issues.push({ code: "missing_voice_segment", severity: "error", message: `缺少配音段 ${beat.id}`, stage: "timeline" });
      continue;
    }
    if (beatShots.length === 0) {
      issues.push({ code: "missing_shot", severity: "error", message: `脚本段 ${beat.id} 没有镜头`, stage: "timeline" });
      continue;
    }

    const fixedDurations = beatShots.map((shot) =>
      shot.visual.type === "original_clip" ? shot.visual.endSeconds - shot.visual.startSeconds : null
    );
    const fixedTotal = fixedDurations.reduce((sum, value) => sum + (value ?? 0), 0);
    const difference = Math.abs(voice.durationSeconds - fixedTotal);
    const flexibleShots = beatShots.filter((_, index) => fixedDurations[index] === null);
    if (difference > config.timing.maxSilencePaddingSeconds && flexibleShots.length === 0) {
      issues.push({
        code: "beat_audio_visual_mismatch",
        severity: "error",
        message: `脚本段 ${beat.id} 配音 ${voice.durationSeconds.toFixed(2)} 秒与原片 ${fixedTotal.toFixed(2)} 秒无法对齐`,
        stage: "timeline"
      });
    }

    const beatDuration = Math.max(voice.durationSeconds, fixedTotal);
    const flexibleBudget = Math.max(0, beatDuration - fixedTotal);
    const plannedSum = flexibleShots.reduce((sum, shot) => sum + shot.plannedSeconds, 0);
    const displayDurations = beatShots.map((shot, index) => {
      const fixed = fixedDurations[index];
      if (fixed !== null) return fixed;
      const planned = shot.plannedSeconds;
      return plannedSum > 0 ? (flexibleBudget * planned) / plannedSum : 0;
    });
    if (flexibleShots.length === 0 && fixedTotal < voice.durationSeconds && displayDurations.length > 0) {
      const lastIndex = displayDurations.length - 1;
      displayDurations[lastIndex] = (displayDurations[lastIndex] ?? 0) +
        (voice.durationSeconds - fixedTotal);
    }
    const beatStart = cursor;
    beatStarts.set(beat.id, beatStart);
    let shotCursor = beatStart;

    for (const [index, shot] of beatShots.entries()) {
      let duration = displayDurations[index] ?? 0;
      if (duration < config.timing.minShotSeconds) {
        issues.push({
          code: "shot_too_short",
          severity: "error",
          message: `镜头 ${shot.id} 分配时长不足 ${config.timing.minShotSeconds} 秒`,
          stage: "timeline"
        });
        duration = config.timing.minShotSeconds;
      }
      const asset = input.assets.assets.find((item) => item.shotId === shot.id);
      if (shot.visual.type !== "chapter_card" && !asset) {
        issues.push({
          code: "missing_asset",
          severity: "error",
          message: `镜头 ${shot.id} 缺少素材`,
          stage: "timeline"
        });
      }
      timelineShots.push({
        id: shot.id,
        beatId: shot.beatId,
        order: shot.order,
        startSeconds: Number(shotCursor.toFixed(3)),
        endSeconds: Number((shotCursor + duration).toFixed(3)),
        visual: shot.visual,
        assetIds: asset ? [asset.id] : [],
        subtitleCueIds: [],
        aiLabel: shot.visual.type === "ai_visual" ? shot.visual.label : null
      });
      shotCursor += duration;
    }

    audio.push({
      id: `audio_voice_${beat.id}`,
      beatId: beat.id,
      assetId: null,
      path: voice.path,
      startSeconds: Number(beatStart.toFixed(3)),
      endSeconds: Number((beatStart + voice.durationSeconds).toFixed(3)),
      volume: 1
    });
    cursor += beatDuration;
  }

  for (const external of input.assets.assets.filter((asset) => asset.kind === "audio")) {
    const matchingShot = timelineShots.find((shot) => shot.id === external.shotId);
    if (!matchingShot) {
      issues.push({
        code: "orphan_audio_asset",
        severity: "error",
        message: `音频素材 ${external.id} 没有对应镜头 ${external.shotId}`,
        stage: "timeline"
      });
      continue;
    }
    audio.push({
      id: `audio_${external.id}`,
      beatId: matchingShot.beatId,
      assetId: external.id,
      path: external.path,
      startSeconds: matchingShot.startSeconds,
      endSeconds: matchingShot.endSeconds,
      volume: 0.2
    });
  }

  const shiftedSubtitles = input.subtitles.cues.map((cue) => {
    const voice = input.voiceTiming.segments.find(
      (segment) => cue.startSeconds >= segment.startSeconds - 0.001 && cue.startSeconds < segment.endSeconds
    );
    const mappedStart = voice ? beatStarts.get(voice.beatId) : undefined;
    if (!voice || mappedStart === undefined) return cue;
    const shift = mappedStart - voice.startSeconds;
    return {
      ...cue,
      startSeconds: Number((cue.startSeconds + shift).toFixed(3)),
      endSeconds: Number((cue.endSeconds + shift).toFixed(3))
    };
  });

  for (const shot of timelineShots) {
    shot.subtitleCueIds = shiftedSubtitles
      .filter((cue) => cue.startSeconds >= shot.startSeconds - 0.001 && cue.startSeconds < shot.endSeconds)
      .map((cue) => cue.id);
  }

  const clipStats = evaluateClipPolicy(
    timelineShots.map((shot) => ({
      id: shot.id,
      order: shot.order,
      startSeconds: shot.visual.type === "original_clip" ? shot.visual.startSeconds : shot.startSeconds,
      endSeconds: shot.visual.type === "original_clip" ? shot.visual.endSeconds : shot.endSeconds,
      kind: shot.visual.type === "original_clip" ? "original_clip" : "other"
    })),
    cursor,
    input.config
  );
  const timeline = TimelineSchema.parse({
    version: 1,
    width: input.config.video.width,
    height: input.config.video.height,
    fps: input.config.video.fps,
    durationSeconds: Math.max(cursor, 0.001),
    shots: timelineShots,
    audio,
    subtitles: shiftedSubtitles,
    clipStats
  });
  issues.push(...clipStats.violations);
  if (
    cursor < input.config.video.targetMinSeconds ||
    cursor > input.config.video.targetMaxSeconds
  ) {
    issues.push({
      code: "duration_out_of_range",
      severity: "error",
      message: `成片总时长 ${cursor.toFixed(2)} 秒不在目标范围`,
      stage: "timeline"
    });
  }
  return { timeline, issues };
}

export function validatePreRender(input: {
  timeline: Timeline;
  script: Script;
  evidence: EvidenceStore;
  assets: AssetManifest;
  voiceTiming: VoiceTiming;
  subtitles: SubtitleFile;
  config: EffectiveConfig;
}): QaReport {
  const issues: QaIssue[] = [];
  if (
    input.timeline.durationSeconds < input.config.video.targetMinSeconds ||
    input.timeline.durationSeconds > input.config.video.targetMaxSeconds
  ) {
    issues.push({
      code: "duration_out_of_range",
      severity: "error",
      message: `成片总时长 ${input.timeline.durationSeconds.toFixed(2)} 秒不在目标范围`,
      stage: "timeline"
    });
  }
  issues.push(...input.timeline.clipStats.violations);
  issues.push(...validateAudioLicenses(input.assets, input.config));
  issues.push(...auditScript(input.script, input.evidence, input.config).issues);
  issues.push(...validateSubtitles(input.subtitles, input.voiceTiming, input.config));
  const orderedTimelineSubtitles = [...input.timeline.subtitles].sort(
    (left, right) => left.startSeconds - right.startSeconds
  );
  let previousSubtitleEnd = -1;
  for (const cue of orderedTimelineSubtitles) {
    if (cue.endSeconds > input.timeline.durationSeconds + 0.01) {
      issues.push({
        code: "timeline_subtitle_out_of_bounds",
        severity: "error",
        message: `时间轴字幕 ${cue.id} 超出成片时长`,
        stage: "timeline"
      });
    }
    if (cue.startSeconds < previousSubtitleEnd - 0.001) {
      issues.push({
        code: "timeline_subtitle_overlap",
        severity: "error",
        message: `时间轴字幕 ${cue.id} 与前一条重叠`,
        stage: "timeline"
      });
    }
    previousSubtitleEnd = Math.max(previousSubtitleEnd, cue.endSeconds);
  }
  for (const shot of input.timeline.shots) {
    if (shot.visual.type !== "chapter_card" && shot.assetIds.length === 0) {
      issues.push({ code: "missing_asset", severity: "error", message: `时间轴镜头 ${shot.id} 没有素材`, stage: "timeline" });
    }
    if (shot.visual.type === "ai_visual") {
      const linkedAssets = input.assets.assets.filter((asset) => shot.assetIds.includes(asset.id));
      const hasLabeledAiAsset = linkedAssets.some(
        (asset) => asset.kind === "ai_visual" && asset.provenance.aiGenerated
      );
      if (!shot.aiLabel || !hasLabeledAiAsset) {
        issues.push({
          code: "ai_visual_unlabeled",
          severity: "error",
          message: `AI 示意镜头 ${shot.id} 缺少可见标签或 aiGenerated 来源记录`,
          stage: "timeline"
        });
      }
    }
  }
  if (input.assets.missing.length > 0) {
    issues.push({ code: "missing_asset", severity: "error", message: "素材清单仍有缺失项", stage: "timeline" });
  }
  return QaReportSchema.parse({
    version: 1,
    phase: "prerender",
    passed: issues.every((issue) => issue.severity !== "error"),
    issues,
    metrics: {
      durationSeconds: input.timeline.durationSeconds,
      originalClipRatio: input.timeline.clipStats.totalRatio,
      shotCount: input.timeline.shots.length
    }
  });
}
```

Append `export * from "./timeline";` to `packages/core/src/index.ts`.

Create `packages/cli/src/timeline-service.ts`:

```ts
import path from "node:path";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  EvidenceStoreSchema,
  QaReportSchema,
  ScriptSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceTimingSchema,
  buildTimeline,
  readJsonFile,
  validatePreRender,
  writeJsonAtomic,
  type QaIssue,
  type QaReport,
  type Timeline
} from "@story-diff/core";

export async function buildProjectTimeline(
  projectDir: string
): Promise<{ timeline: Timeline; report: QaReport }> {
  const root = path.resolve(projectDir);
  const [config, script, storyboard, voiceTiming, subtitles, assets, evidence] = await Promise.all([
    readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema),
    readJsonFile(path.join(root, "creative/script.json"), ScriptSchema),
    readJsonFile(path.join(root, "creative/storyboard.json"), StoryboardSchema),
    readJsonFile(path.join(root, "assets/voice-timing.json"), VoiceTimingSchema),
    readJsonFile(path.join(root, "assets/subtitles.json"), SubtitleFileSchema),
    readJsonFile(path.join(root, "assets/asset-manifest.json"), AssetManifestSchema),
    readJsonFile(path.join(root, "analysis/evidence.json"), EvidenceStoreSchema)
  ]);
  const built = buildTimeline({
    config,
    script,
    storyboard,
    voiceTiming,
    subtitles,
    assets,
    evidence
  });
  await writeJsonAtomic(path.join(root, "render/timeline.json"), built.timeline, TimelineSchema);

  const preRender = validatePreRender({
    timeline: built.timeline,
    script,
    evidence,
    assets,
    voiceTiming,
    subtitles,
    config
  });
  const issueMap = new Map<string, QaIssue>();
  for (const issue of [...built.issues, ...preRender.issues]) {
    issueMap.set(`${issue.code}|${issue.stage ?? ""}|${issue.message}`, issue);
  }
  const issues = [...issueMap.values()];
  const report = QaReportSchema.parse({
    ...preRender,
    passed: issues.every((issue) => issue.severity !== "error"),
    issues
  });
  await writeJsonAtomic(path.join(root, "reports/prerender-qa.json"), report, QaReportSchema);
  return { timeline: built.timeline, report };
}
```

Add CLI command `timeline <projectDir>` that calls `buildProjectTimeline` and exits nonzero when `passed` is false.

Modify `packages/cli/src/stage-validators.ts` for `timeline` by loading the same artifacts, running `buildTimeline` and `validatePreRender` in memory, and returning their merged issues without writing files.

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/timeline.test.ts tests/timeline-integration.test.ts tests/creative-assets-schemas.test.ts
npm run typecheck
```

Expected: timeline tests pass and typecheck succeeds.

---

### Task 4: Remotion Template and Render Wrapper

**Files:**
- Modify: `package.json`
- Create: `templates/remotion/package.json`
- Create: `templates/remotion/src/index.ts`
- Create: `templates/remotion/src/Root.tsx`
- Create: `templates/remotion/src/StoryDiffVideo.tsx`
- Create: `templates/remotion/src/Cover.tsx`
- Create: `templates/remotion/src/components/ShotRenderer.tsx`
- Create: `templates/remotion/src/components/SubtitleLayer.tsx`
- Create: `packages/media/src/remotion.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Create: `skills/remotion-compose/SKILL.md`
- Create: `tests/remotion-wrapper.test.ts`

**Interfaces:**
- Consumes: `Timeline`、`AssetManifest`、`EffectiveConfig`。
- Produces: `prepareRenderProps(projectDir)`、`renderVideo({ projectDir, runner? })`、`renderCover({ projectDir, runner? })`，以及 `StoryDiffVideo` / `StoryDiffCover` 两个 Remotion composition。

- [ ] **Step 1: Write failing render wrapper tests**

```ts
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { renderVideo, prepareRenderProps } from "../packages/media/src/remotion";

describe("Remotion wrapper", () => {
  it("copies visual assets into public and writes props", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "assets/clips"), { recursive: true });
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    await writeFile(path.join(projectDir, "assets/clips/s1.mp4"), "fake");
    await writeFile(path.join(projectDir, "assets/asset-manifest.json"), JSON.stringify({
      version: 1, missing: [],
      assets: [{
        id: "asset_s1", shotId: "s1", kind: "original_clip",
        path: "assets/clips/s1.mp4", sha256: "a".repeat(64),
        provenance: { sourceId: "src", aiGenerated: false }
      }]
    }));
    await writeFile(path.join(projectDir, "render/timeline.json"), JSON.stringify({
      version: 1, width: 1920, height: 1080, fps: 30, durationSeconds: 2,
      shots: [], audio: [], subtitles: [],
      clipStats: { originalClipSeconds: 0, totalDurationSeconds: 2, totalRatio: 0, violations: [] }
    }));
    const props = await prepareRenderProps(projectDir);
    expect(props.assetPublicPaths.asset_s1).toBe("asset_s1.mp4");
    expect(props.assetSourceLabels.asset_s1).toBe("src");
    expect(await readFile(path.join(projectDir, "render/public/asset_s1.mp4"), "utf8")).toBe("fake");
  });

  it("builds the Remotion command without launching a browser when a runner is injected", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-remotion-"));
    await mkdir(path.join(projectDir, "render"), { recursive: true });
    await writeFile(path.join(projectDir, "config.effective.json"), JSON.stringify(DEFAULT_CONFIG));
    await writeFile(path.join(projectDir, "render/props.json"), "{}");
    const calls = [];
    await renderVideo({
      projectDir,
      runner: async (command, args) => {
        calls.push([command, args]);
        await writeFile(path.join(projectDir, "render/final.mp4"), "fake-video");
        return { stdout: "", stderr: "" };
      }
    });
    expect(calls[0]?.[1]).toEqual(expect.arrayContaining([
      "render", "StoryDiffVideo", path.join(projectDir, "render/final.mp4"),
      "--codec=h264", "--audio-codec=aac"
    ]));
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/remotion-wrapper.test.ts`

Expected: FAIL because the Remotion wrapper and template do not exist.

- [ ] **Step 3: Implement the Remotion template and wrapper**

Add `"templates/remotion"` to the root `package.json` workspaces.

Create `templates/remotion/package.json`:

```json
{
  "name": "@story-diff/remotion-template",
  "private": true,
  "type": "module",
  "dependencies": {
    "@story-diff/core": "*",
    "@remotion/cli": "^4.0.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "remotion": "^4.0.0"
  },
  "devDependencies": {
    "@types/react": "^18.3.18",
    "@types/react-dom": "^18.3.5"
  }
}
```

Create `templates/remotion/src/index.ts` using `registerRoot` from `remotion` and importing `Root`.

Create `templates/remotion/src/Root.tsx` with two compositions:

- `StoryDiffVideo`: uses default props from `render/props.json`.
- `StoryDiffCover`: receives `{ title, subtitle, background }`.

Use `calculateMetadata` on `StoryDiffVideo` to read `timeline.width`, `timeline.height`, `timeline.fps`, and `Math.ceil(timeline.durationSeconds * timeline.fps)` so the rendered composition always matches the configured video specification.

Create `templates/remotion/src/StoryDiffVideo.tsx` with this core structure:

```tsx
import type { Timeline } from "@story-diff/core";
import { AbsoluteFill, Sequence, useVideoConfig } from "remotion";
import { ShotRenderer } from "./components/ShotRenderer";
import { SubtitleLayer } from "./components/SubtitleLayer";

export type VideoProps = {
  timeline: Timeline;
  assetPublicPaths: Record<string, string>;
  assetSourceLabels: Record<string, string>;
  coverTitle: string;
};

export const StoryDiffVideo = ({ timeline, assetPublicPaths }: VideoProps) => {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ backgroundColor: "#0b1020", color: "white" }}>
      {timeline.shots.map((shot) => {
        const from = Math.round(shot.startSeconds * fps);
        const durationInFrames = Math.max(1, Math.round((shot.endSeconds - shot.startSeconds) * fps));
        return (
          <Sequence key={shot.id} from={from} durationInFrames={durationInFrames}>
            <ShotRenderer
              shot={shot}
              assetPublicPaths={assetPublicPaths}
              sourceLabel={shot.assetIds[0] ? assetSourceLabels[shot.assetIds[0]] : undefined}
            />
          </Sequence>
        );
      })}
      <SubtitleLayer cues={timeline.subtitles} fps={fps} />
    </AbsoluteFill>
  );
};
```

Implement `ShotRenderer` with these exact branches:

- `original_clip`: `<OffthreadVideo src={staticFile(assetPublicPaths[shot.assetIds[0]])} />`; if the displayed shot is longer than the source clip, hold the last frame after the clip ends.
- `manga_panel` and `ai_visual`: `<Img src={staticFile(assetPublicPaths[shot.assetIds[0]])} />`.
- `novel_quote`: render quote text and chapter caption.
- `diagram`: render a compact relationship/timeline/setting/comparison card from `visual.data`.
- `chapter_card`: render the title centered.
- For `original_clip`, `manga_panel`, and `ai_visual`, render `sourceLabel` as a small top-left provenance badge.
- When `shot.aiLabel` is set, render a visible badge at the top-right.

Implement `SubtitleLayer` by finding the current cue at `useCurrentFrame() / fps` and rendering it in a bottom-safe-area box with `whiteSpace: "pre-line"`.

Create `packages/media/src/remotion.ts`:

```ts
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  TimelineSchema,
  readJsonFile
} from "@story-diff/core";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const ENTRY_POINT = path.join(REPO_ROOT, "templates/remotion/src/index.ts");

export type RenderRunner = (
  command: string,
  args: string[]
) => Promise<{ stdout: string; stderr: string }>;

export async function prepareRenderProps(projectDir: string): Promise<{
  timeline: unknown;
  assetPublicPaths: Record<string, string>;
  assetSourceLabels: Record<string, string>;
  coverTitle: string;
}> {
  const root = path.resolve(projectDir);
  const timeline = await readJsonFile(path.join(root, "render/timeline.json"), TimelineSchema);
  const assets = await readJsonFile(path.join(root, "assets/asset-manifest.json"), AssetManifestSchema);
  const publicDir = path.join(root, "render/public");
  await mkdir(publicDir, { recursive: true });
  const assetPublicPaths: Record<string, string> = {};
  const assetSourceLabels: Record<string, string> = {};

  for (const asset of assets.assets.filter((item) =>
    ["original_clip", "manga_panel", "ai_visual"].includes(item.kind)
  )) {
    const sourcePath = path.join(root, asset.path);
    const publicName = `${asset.id}${path.extname(asset.path)}`;
    await copyFile(sourcePath, path.join(publicDir, publicName));
    assetPublicPaths[asset.id] = publicName;
  }
  for (const asset of assets.assets) {
    const locator = asset.provenance.locator;
    let label = "";
    if (asset.provenance.aiGenerated) {
      label = asset.provenance.attribution ?? "AI 示意";
    } else if (locator?.type === "time") {
      label = `${locator.sourceId} ${locator.startSeconds ?? 0}–${locator.endSeconds ?? 0}s`;
    } else if (locator?.type === "page") {
      label = `${locator.sourceId} p.${locator.page ?? "?"}`;
    } else if (asset.provenance.sourceId) {
      label = asset.provenance.sourceId;
    }
    if (label) assetSourceLabels[asset.id] = label;
  }

  let coverTitle = "动画差异解说";
  try {
    const release = JSON.parse(await readFile(path.join(root, "creative/release.json"), "utf8")) as { titles?: string[] };
    coverTitle = release.titles?.[0] ?? coverTitle;
  } catch {
    // The cover title is optional before release metadata is drafted.
  }
  const props = { timeline, assetPublicPaths, assetSourceLabels, coverTitle };
  await writeFile(path.join(root, "render/props.json"), `${JSON.stringify(props, null, 2)}\n`, "utf8");
  return props;
}

export async function renderVideo(input: {
  projectDir: string;
  runner?: RenderRunner;
}): Promise<void> {
  const root = path.resolve(input.projectDir);
  const config = await readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema);
  const runner: RenderRunner = input.runner ?? ((command, args) => execa(command, args, { cwd: REPO_ROOT }));
  const output = path.join(root, "render/final.mp4");
  await runner("npx", [
    "remotion", "render", ENTRY_POINT, config.render.compositionId, output,
    `--props=${path.join(root, "render/props.json")}`,
    `--public-dir=${path.join(root, "render/public")}`,
    "--codec=h264",
    "--audio-codec=aac",
    `--crf=${config.render.crf}`
  ]);
}

export async function renderCover(input: {
  projectDir: string;
  runner?: RenderRunner;
}): Promise<void> {
  const root = path.resolve(input.projectDir);
  const runner: RenderRunner = input.runner ?? ((command, args) => execa(command, args, { cwd: REPO_ROOT }));
  await runner("npx", [
    "remotion", "still", ENTRY_POINT, "StoryDiffCover",
    path.join(root, "render/cover.png"),
    `--props=${path.join(root, "render/props.json")}`,
    `--public-dir=${path.join(root, "render/public")}`
  ]);
}
```

Add `render <projectDir>` to the CLI: check `canStartStage(state, "render")`, call `prepareRenderProps`, `renderVideo`, `renderCover`.

Create `skills/remotion-compose/SKILL.md`:

```markdown
---
name: remotion-compose
description: "用数据驱动 Remotion 模板合成 16:9 成片和封面。"
---

# Remotion 合成与渲染

1. 确认时间轴阶段已完成且 `render` 检查点已批准。
2. 运行 `npm run story-diff -- render <projectDir>`。
3. 如果渲染失败，阅读日志，修复缺失素材、字体、浏览器或组件错误后重试，最多自动 2 次。
4. 运行 `npm run story-diff -- complete <projectDir> render`。

规则：
- 不在模板组件里硬编码某部作品的剧情。
- 不跳过时间轴检查直接渲染。
- 渲染失败时保留 `render/` 目录和日志。
```

Create `tests/remotion-local.test.ts` that skips unless `process.env.RUN_REMOTION_INTEGRATION === "1"` and renders a one-shot sample.

- [ ] **Step 4: Run wrapper test and typecheck**

Run:

```bash
npm install
npm test -- tests/remotion-wrapper.test.ts
npm run typecheck
```

Expected: wrapper tests pass; the real Remotion test is skipped unless explicitly enabled.

---

### Task 5: Post-render QA, Release Package, and End-to-End Test

**Files:**
- Create: `packages/core/src/schemas/release.ts`
- Modify: `packages/core/src/schemas/index.ts`
- Modify: `packages/core/src/index.ts`
- Create: `packages/media/src/postrender-qa.ts`
- Create: `packages/media/src/release-package.ts`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Modify: `packages/cli/src/stage-validators.ts`
- Create: `skills/release-qa/SKILL.md`
- Modify: `README.md`
- Create: `tests/postrender-release.test.ts`
- Create: `tests/e2e-synthetic.test.ts`

**Interfaces:**
- Consumes: `render/final.mp4`、`render/timeline.json`、`analysis/evidence.json`、`assets/asset-manifest.json`、`release` metadata。
- Produces: `runPostRenderQa({ videoPath, config, timeline, contactSheetPath? })`、`buildReleasePackage(projectDir)`、`ReleaseMetadataSchema`。

- [ ] **Step 1: Write failing post-render and release tests**

```ts
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { runPostRenderQa } from "../packages/media/src/postrender-qa";

describe("post-render QA", () => {
  it("accepts a matching 1080p video with audio", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-qa-"));
    const videoPath = path.join(dir, "final.mp4");
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=blue:s=1920x1080:r=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", videoPath
    ]);
    const config = {
      ...DEFAULT_CONFIG,
      video: { ...DEFAULT_CONFIG.video, targetMinSeconds: 5, targetMaxSeconds: 30 }
    };
    const report = await runPostRenderQa({
      videoPath,
      config,
      timeline: {
        version: 1, width: 1920, height: 1080, fps: 30, durationSeconds: 6,
        shots: [], audio: [], subtitles: [],
        clipStats: { originalClipSeconds: 0, totalDurationSeconds: 6, totalRatio: 0, violations: [] }
      }
    });
    expect(typeof report.metrics.integratedLoudnessLufs).toBe("number");
    expect(report.passed).toBe(true);
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/postrender-release.test.ts tests/e2e-synthetic.test.ts`

Expected: FAIL because post-render QA and release modules do not exist.

- [ ] **Step 3: Implement post-render QA and release package**

Create `packages/core/src/schemas/release.ts`:

```ts
import { z } from "zod";
import { LicenseInfoSchema } from "./assets";

export const ReleaseMetadataSchema = z.object({
  version: z.literal(1),
  titles: z.array(z.string().min(1)).min(1),
  description: z.string().min(1),
  tags: z.array(z.string().min(1))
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

export type LicenseReport = z.infer<typeof LicenseReportSchema>;
```

Append `export * from "./release";` to `packages/core/src/schemas/index.ts`, so the core package re-exports the release schemas.

Create `packages/media/src/postrender-qa.ts`:

```ts
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";
import {
  QaReportSchema,
  type EffectiveConfig,
  type QaIssue,
  type QaReport,
  type Timeline
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";

const LOUDNESS_TARGET_LUFS = -16;
const LOUDNESS_WARNING_TOLERANCE_LUFS = 4;

export async function runPostRenderQa(input: {
  videoPath: string;
  config: EffectiveConfig;
  timeline: Timeline;
  contactSheetPath?: string;
}): Promise<QaReport> {
  const issues: QaIssue[] = [];
  const metadata = await probeMedia(input.videoPath);
  if (metadata.width !== input.config.video.width || metadata.height !== input.config.video.height) {
    issues.push({ code: "wrong_resolution", severity: "error", message: `分辨率 ${metadata.width}x${metadata.height} 不符合配置`, stage: "render" });
  }
  if (Math.abs((metadata.fps ?? 0) - input.config.video.fps) > 0.2) {
    issues.push({ code: "wrong_fps", severity: "error", message: `帧率 ${metadata.fps} 不符合配置`, stage: "render" });
  }
  if (!metadata.hasAudio) {
    issues.push({ code: "missing_audio", severity: "error", message: "成片缺少音轨", stage: "render" });
  }
  if (Math.abs(metadata.durationSeconds - input.timeline.durationSeconds) > 0.75) {
    issues.push({ code: "duration_mismatch", severity: "error", message: "成片时长与时间轴偏差过大", stage: "render" });
  }

  const result = await execa("ffmpeg", [
    "-hide_banner", "-i", input.videoPath,
    "-vf", "blackdetect=d=1:pix_th=0.10",
    "-af", "silencedetect=noise=-50dB:d=2,ebur128=peak=true",
    "-f", "null", "-"
  ], { reject: false });
  const stderr = result.stderr;
  for (const match of stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) {
    issues.push({ code: "black_segment", severity: "warning", message: `检测到黑帧 ${match[1]}–${match[2]} 秒`, stage: "render" });
  }
  for (const match of stderr.matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_end: ([\d.]+)/g)) {
    issues.push({ code: "silence_segment", severity: "warning", message: `检测到静音 ${match[1]}–${match[2]} 秒`, stage: "render" });
  }
  const loudnessMatch = stderr.match(
    /Integrated loudness:[\s\S]*?I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/
  );
  const integratedLoudnessLufs = loudnessMatch ? Number(loudnessMatch[1]) : null;
  if (integratedLoudnessLufs === null) {
    issues.push({ code: "loudness_unavailable", severity: "warning", message: "无法读取整体响度", stage: "render" });
  } else if (
    integratedLoudnessLufs < LOUDNESS_TARGET_LUFS - LOUDNESS_WARNING_TOLERANCE_LUFS ||
    integratedLoudnessLufs > LOUDNESS_TARGET_LUFS + LOUDNESS_WARNING_TOLERANCE_LUFS
  ) {
    issues.push({
      code: "loudness_out_of_range",
      severity: "warning",
      message: `整体响度 ${integratedLoudnessLufs.toFixed(1)} LUFS 偏离目标 ${LOUDNESS_TARGET_LUFS} LUFS`,
      stage: "render"
    });
  }

  if (input.contactSheetPath && metadata.durationSeconds > 0) {
    await mkdir(path.dirname(input.contactSheetPath), { recursive: true });
    const sampleFps = 16 / metadata.durationSeconds;
    await execa("ffmpeg", [
      "-y", "-i", input.videoPath,
      "-vf", `fps=${sampleFps.toFixed(6)},scale=320:-1,tile=4x4`,
      "-frames:v", "1", input.contactSheetPath
    ]);
  }

  return QaReportSchema.parse({
    version: 1,
    phase: "postrender",
    passed: issues.every((issue) => issue.severity !== "error"),
    issues,
    metrics: {
      durationSeconds: metadata.durationSeconds,
      width: metadata.width ?? 0,
      height: metadata.height ?? 0,
      fps: metadata.fps ?? 0,
      integratedLoudnessLufs: integratedLoudnessLufs ?? "unavailable"
    }
  });
}
```

Post-render QA 默认以 `-16 LUFS` 为目标；低于 `-20 LUFS` 或高于 `-12 LUFS` 记为 warning，不阻断发布但会写入报告。

Create `packages/media/src/release-package.ts`:

```ts
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { zipSync } from "fflate";
import fg from "fast-glob";
import {
  AssetManifestSchema,
  EvidenceStoreSchema,
  LicenseReportSchema,
  QaReportSchema,
  ReleaseMetadataSchema,
  SourceManifestSchema,
  TimelineSchema,
  readJsonFile,
  writeJsonAtomic,
  type EvidenceStore,
  type LicenseReport,
  type SourceManifest
} from "@story-diff/core";

function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export function buildChapters(timeline: { shots: Array<{ startSeconds: number; visual: { type: string; title?: string } }> }, fallbackTitle: string): string {
  const chapters = timeline.shots
    .filter((shot) => shot.visual.type === "chapter_card" && shot.visual.title)
    .map((shot) => `- ${clock(shot.startSeconds)} ${shot.visual.title}`);
  if (chapters.length === 0 || !chapters[0]!.startsWith("- 00:00")) {
    chapters.unshift(`- 00:00 ${fallbackTitle}`);
  }
  return `${chapters.join("\n")}\n`;
}

export function buildSourceAppendix(
  evidence: EvidenceStore,
  sources: SourceManifest
): string {
  const sourceById = new Map(sources.sources.map((source) => [source.id, source]));
  const lines = ["# 参考来源", ""];
  for (const item of evidence.items) {
    lines.push(`## ${item.id}`, "", `- 结论：${item.claim}`, `- 状态：${item.status}`);
    for (const locator of item.locators) {
      const source = sourceById.get(locator.sourceId);
      lines.push(`- 来源：${source?.relativePath ?? locator.url ?? locator.sourceId}`);
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export async function buildReleasePackage(projectDir: string): Promise<void> {
  const root = path.resolve(projectDir);
  const qa = await readJsonFile(path.join(root, "reports/qa-report.json"), QaReportSchema);
  if (!qa.passed) throw new Error("Release blocked: post-render QA did not pass");
  const metadata = await readJsonFile(path.join(root, "creative/release.json"), ReleaseMetadataSchema);
  const timeline = await readJsonFile(path.join(root, "render/timeline.json"), TimelineSchema);
  const evidence = await readJsonFile(path.join(root, "analysis/evidence.json"), EvidenceStoreSchema);
  const sources = await readJsonFile(path.join(root, "sources/source-manifest.json"), SourceManifestSchema);
  const assets = await readJsonFile(path.join(root, "assets/asset-manifest.json"), AssetManifestSchema);

  await mkdir(path.join(root, "release/video"), { recursive: true });
  await mkdir(path.join(root, "release/cover"), { recursive: true });
  await mkdir(path.join(root, "release/metadata"), { recursive: true });
  await mkdir(path.join(root, "release/sources"), { recursive: true });
  await mkdir(path.join(root, "release/qa"), { recursive: true });
  await copyFile(path.join(root, "render/final.mp4"), path.join(root, "release/video/final.mp4"));
  await copyFile(path.join(root, "render/cover.png"), path.join(root, "release/cover/cover.png"));
  await copyFile(path.join(root, "reports/qa-report.json"), path.join(root, "release/qa/qa-report.json"));
  const attributionLines = assets.assets
    .filter((asset) => asset.provenance.license?.attributionText)
    .map((asset) => `- ${asset.provenance.license!.attributionText}`);
  const description = attributionLines.length > 0
    ? `${metadata.description}\n\n素材署名：\n${attributionLines.join("\n")}`
    : metadata.description;
  await writeFile(path.join(root, "release/metadata/titles.md"), `${metadata.titles.map((title) => `- ${title}`).join("\n")}\n`, "utf8");
  await writeFile(path.join(root, "release/metadata/description.md"), `${description}\n`, "utf8");
  await writeFile(path.join(root, "release/metadata/tags.json"), `${JSON.stringify(metadata.tags, null, 2)}\n`, "utf8");
  await writeFile(path.join(root, "release/metadata/chapters.md"), buildChapters(timeline, metadata.titles[0]!), "utf8");
  await writeFile(path.join(root, "release/sources/sources.md"), buildSourceAppendix(evidence, sources), "utf8");
  const licenseReport: LicenseReport = {
    version: 1,
    assets: assets.assets
      .filter((asset) => asset.provenance.license)
      .map((asset) => ({
        id: asset.id,
        license: asset.provenance.license!,
        attribution: asset.provenance.attribution ?? null
      }))
  };
  await writeJsonAtomic(
    path.join(root, "release/sources/license-report.json"),
    licenseReport,
    LicenseReportSchema
  );

  const files = await fg([
    "project.json", "state.json", "config.effective.json",
    "sources/source-manifest.json", "research/**/*.json", "analysis/**/*.json",
    "creative/**/*", "assets/asset-manifest.json", "render/timeline.json",
    "reports/**/*.json", "release/metadata/**/*", "release/sources/**/*"
  ], { cwd: root, onlyFiles: true });
  const zipEntries: Record<string, Uint8Array> = {};
  for (const file of files) {
    zipEntries[file] = new Uint8Array(await readFile(path.join(root, file)));
  }
  await writeFile(path.join(root, "release/project-snapshot.zip"), zipSync(zipEntries));
}
```

Add CLI commands:

```ts
import { runPostRenderQa } from "@story-diff/media";
import { buildReleasePackage } from "@story-diff/media";

program.command("postrender-qa <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const timeline = await readJsonFile(path.join(root, "render/timeline.json"), TimelineSchema);
    const report = await runPostRenderQa({
      videoPath: path.join(root, "render/final.mp4"),
      config: project.config,
      timeline,
      contactSheetPath: path.join(root, "reports/contact-sheet.png")
    });
    await writeJsonAtomic(path.join(root, "reports/postrender-qa.json"), report, QaReportSchema);
    await writeJsonAtomic(path.join(root, "reports/qa-report.json"), report, QaReportSchema);
    if (!report.passed) process.exitCode = 1;
  });

program.command("package <projectDir>")
  .action(async (projectDir) => {
    await buildReleasePackage(projectDir);
    console.log("Release package created");
  });
```

Create `skills/release-qa/SKILL.md`:

```markdown
---
name: release-qa
description: "检查成片技术质量，生成标题、简介、章节、来源、许可证报告和最终发布包。"
---

# 成片质检与发布包

1. 读取 `render/final.mp4` 和 `render/timeline.json`，运行 `npm run story-diff -- postrender-qa <projectDir>`。
2. 修复所有 error：分辨率、帧率、音轨、时长偏差或读取失败；warning 写入报告并请用户确认。
3. 根据内容和来源写出 `creative/release.json`，包含多个标题候选、简介和标签。
4. 运行 `npm run story-diff -- package <projectDir>`。
5. 运行 `npm run story-diff -- complete <projectDir> release_qa`。

规则：
- 不自动发布到 B 站或其他平台。
- 不删除许可证报告或来源附录。
- QC 未通过时不得生成最终发布包。
```

Update `README.md` with the full command sequence from init through package and an example `voice` config block.

Create `tests/e2e-synthetic.test.ts`:

```ts
import { access, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  QaReportSchema,
  ResearchNotesSchema,
  SourceManifestSchema,
  TimelineSchema,
  readJsonFile,
  writeJsonAtomic
} from "@story-diff/core";
import {
  approveProjectGate,
  completeProjectStage,
  initProject,
  readProject
} from "../packages/cli/src/project-service";
import { buildProjectTimeline } from "../packages/cli/src/timeline-service";
import {
  buildReleasePackage,
  indexProjectMedia,
  materializeAssets,
  runPostRenderQa,
  scanSources,
  synthesizeVoiceover,
  writeSubtitleFiles
} from "../packages/media/src";

describe("synthetic end-to-end pipeline", () => {
  it("produces a release package from local media and fake IndexTTS", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-e2e-"));
    await initProject({
      projectDir,
      workTitle: "测试作品",
      scope: "episode",
      scopeLabel: "第 1 集",
      configOverrides: {
        video: { targetMinSeconds: 5, targetMaxSeconds: 30 },
        clips: { minSeconds: 1, maxSeconds: 4, maxTotalRatio: 0.5 },
        voice: {
          pythonPath: "python3",
          repoPath: path.resolve("tests/helpers/fake-indextts"),
          modelVersion: "v2",
          referenceAudio: "reference.wav",
          device: "cpu"
        }
      }
    });
    for (const dir of ["sources/anime", "sources/manga", "sources/novel"]) {
      await mkdir(path.join(projectDir, dir), { recursive: true });
    }
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=1920x1080:rate=30",
      "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    await writeFile(
      path.join(projectDir, "sources/anime/ep01.srt"),
      "1\n00:00:00,000 --> 00:00:02,000\n动画新增对峙。\n",
      "utf8"
    );
    await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffffff" } })
      .png().toFile(path.join(projectDir, "sources/manga/page.png"));
    await writeFile(
      path.join(projectDir, "sources/novel/book.txt"),
      "第一章 开始\n这是原文。",
      "utf8"
    );

    const scanned = await scanSources(projectDir);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      scanned,
      SourceManifestSchema
    );
    const manifest = await indexProjectMedia(projectDir);
    const anime = manifest.sources.find((source) => source.kind === "anime_video")!;
    const manga = manifest.sources.find((source) => source.kind === "manga")!;
    const novel = manifest.sources.find((source) => source.kind === "novel")!;

    await writeJsonAtomic(
      path.join(projectDir, "research/notes.json"),
      { version: 1, notes: [] },
      ResearchNotesSchema
    );
    await writeFile(path.join(projectDir, "analysis/evidence.json"), JSON.stringify({
      version: 1,
      items: [
        { id: "e1", claim: "动画新增对峙", medium: "anime", status: "verified", locators: [{ sourceId: anime.id, type: "time", startSeconds: 0, endSeconds: 2 }] },
        { id: "e2", claim: "漫画没有对峙", medium: "manga", status: "verified", locators: [{ sourceId: manga.id, type: "page", page: 1 }] },
        { id: "e3", claim: "小说原文", medium: "novel", status: "verified", locators: [{ sourceId: novel.id, type: "chapter", chapter: "第一章 开始", quote: "这是原文。" }] }
      ]
    }), "utf8");
    await writeFile(path.join(projectDir, "analysis/diff-matrix.json"), JSON.stringify({
      version: 1,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot",
        cells: {
          anime: { status: "verified", summary: "动画有对峙", evidenceIds: ["e1"] },
          manga: { status: "verified", summary: "漫画无对峙", evidenceIds: ["e2"] },
          novel: { status: "verified", summary: "小说保留原文", evidenceIds: ["e3"] }
        },
        differenceSummary: "三版处理不同",
        evidenceIds: ["e1", "e2", "e3"]
      }],
      coverage: { anime: true, manga: true, novel: true },
      gaps: []
    }), "utf8");
    await writeFile(path.join(projectDir, "creative/plan.json"), JSON.stringify({
      version: 1,
      selectedOptionId: "o1",
      options: [1, 2, 3].map((index) => ({
        id: `o${index}`,
        title: `方案 ${index}`,
        thesis: "三版差异",
        angle: "对比",
        outline: ["开场", "对比"],
        estimatedSeconds: 6,
        evidenceIds: ["e1", "e2", "e3"],
        risks: []
      }))
    }), "utf8");
    const script = {
      version: 1 as const,
      title: "三版差异",
      thesis: "对比",
      beats: [
        { id: "b1", order: 0, text: "动画新增对峙。", claimType: "factual" as const, plannedSeconds: 2, evidenceIds: ["e1"], visualIntent: "片段", spoiler: false },
        { id: "b2", order: 1, text: "漫画没有对峙，小说保留原文。", claimType: "factual" as const, plannedSeconds: 2, evidenceIds: ["e2", "e3"], visualIntent: "对比", spoiler: false },
        { id: "b3", order: 2, text: "总结差异。", claimType: "opinion" as const, plannedSeconds: 2, evidenceIds: [], visualIntent: "总结", spoiler: false }
      ]
    };
    await writeFile(path.join(projectDir, "creative/script.json"), JSON.stringify(script), "utf8");
    await writeFile(path.join(projectDir, "creative/storyboard.json"), JSON.stringify({
      version: 1,
      shots: [
        { id: "s1", order: 0, beatId: "b1", plannedSeconds: 2, narration: "动画新增对峙。", visual: { type: "original_clip", sourceId: anime.id, startSeconds: 0, endSeconds: 2, evidenceIds: ["e1"] } },
        { id: "s2", order: 1, beatId: "b2", plannedSeconds: 1, narration: "漫画没有对峙，", visual: { type: "manga_panel", sourceId: manga.id, page: 1, crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }, evidenceIds: ["e2"] } },
        { id: "s3", order: 2, beatId: "b2", plannedSeconds: 1, narration: "小说保留原文。", visual: { type: "novel_quote", sourceId: novel.id, chapter: "第一章 开始", quote: "这是原文。", evidenceIds: ["e3"] } },
        { id: "s4", order: 3, beatId: "b3", plannedSeconds: 2, narration: "总结差异。", visual: { type: "chapter_card", title: "总结" } }
      ]
    }), "utf8");

    await completeProjectStage(projectDir, "intake");
    await completeProjectStage(projectDir, "research");
    await completeProjectStage(projectDir, "diff_matrix");
    await completeProjectStage(projectDir, "plan");
    await approveProjectGate(projectDir, "topic");
    await completeProjectStage(projectDir, "script");
    await approveProjectGate(projectDir, "script");
    await completeProjectStage(projectDir, "storyboard");
    await materializeAssets(projectDir);
    await completeProjectStage(projectDir, "assets");
    const project = await readProject(projectDir);
    await synthesizeVoiceover({ projectDir, script, config: project.config });
    await completeProjectStage(projectDir, "voiceover");
    await writeSubtitleFiles(projectDir);
    await completeProjectStage(projectDir, "subtitles");
    const built = await buildProjectTimeline(projectDir);
    expect(built.report.passed).toBe(true);
    await completeProjectStage(projectDir, "timeline");
    await approveProjectGate(projectDir, "render");

    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=navy:s=1920x1080:r=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "6", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
      path.join(projectDir, "render/final.mp4")
    ]);
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=navy:s=1920x1080",
      "-frames:v", "1", path.join(projectDir, "render/cover.png")
    ]);
    await completeProjectStage(projectDir, "render");
    await writeFile(path.join(projectDir, "creative/release.json"), JSON.stringify({
      version: 1,
      titles: ["动画、漫画、小说哪里不一样"],
      description: "本期比较三个版本的差异。",
      tags: ["动画", "漫画", "小说"]
    }), "utf8");
    const timeline = await readJsonFile(path.join(projectDir, "render/timeline.json"), TimelineSchema);
    const report = await runPostRenderQa({
      videoPath: path.join(projectDir, "render/final.mp4"),
      config: project.config,
      timeline,
      contactSheetPath: path.join(projectDir, "reports/contact-sheet.png")
    });
    await writeJsonAtomic(path.join(projectDir, "reports/qa-report.json"), report, QaReportSchema);
    expect(report.passed).toBe(true);
    await buildReleasePackage(projectDir);
    await completeProjectStage(projectDir, "release_qa");
    for (const file of [
      "release/video/final.mp4",
      "release/metadata/titles.md",
      "release/sources/sources.md",
      "release/sources/license-report.json",
      "release/project-snapshot.zip"
    ]) {
      await expect(access(path.join(projectDir, file))).resolves.toBeUndefined();
    }
  }, 60_000);
});
```

- [ ] **Step 4: Run the full test suite and typecheck**

Run:

```bash
npm test
npm run typecheck
```

Expected: all tests pass and typecheck succeeds; the local Remotion integration test remains skipped unless `RUN_REMOTION_INTEGRATION=1`.

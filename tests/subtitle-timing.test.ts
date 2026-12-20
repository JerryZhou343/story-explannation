import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import {
  EffectiveConfigSchema,
  SubtitleFileSchema,
  VoiceTimingSchema,
  writeJsonAtomic,
  type EffectiveConfig,
  type SubtitleFile,
  type VoiceTiming
} from "../packages/core/src";
import { validateSubtitles } from "../packages/core/src/subtitles";
import {
  buildSubtitleCues,
  renderAss,
  renderSrt,
  splitCaptionChunks,
  writeSubtitleFiles
} from "../packages/media/src/subtitle-timing";
import { validateStageSemantics } from "../packages/cli/src/stage-validators";

function configFor(maxCharsPerLine: number, maxLines: number): EffectiveConfig {
  return {
    ...DEFAULT_CONFIG,
    subtitles: {
      ...DEFAULT_CONFIG.subtitles,
      maxCharsPerLine,
      maxLines
    }
  };
}

function timingWith(segments: VoiceTiming["segments"]): VoiceTiming {
  const totalDurationSeconds = segments.reduce(
    (latest, segment) => Math.max(latest, segment.endSeconds),
    0
  );
  return VoiceTimingSchema.parse({
    version: 1,
    provider: "indextts",
    totalDurationSeconds,
    segments
  });
}

function okSegment(
  id: string,
  beatId: string,
  text: string,
  startSeconds: number,
  endSeconds: number
): VoiceTiming["segments"][number] {
  return {
    id,
    beatId,
    text,
    path: `assets/voice/${beatId}.wav`,
    startSeconds,
    endSeconds,
    durationSeconds: endSeconds - startSeconds,
    status: "ok"
  };
}

describe("subtitle timing", () => {
  it("splits long Chinese text and allocates segment time by length", () => {
    const config = configFor(4, 1);
    const cues = buildSubtitleCues(timingWith([
      okSegment("voice_b1", "b1", "第一句，第二句。", 0, 4)
    ]), config);

    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({ startSeconds: 0, endSeconds: 2, text: "第一句，" });
    expect(cues[1]).toMatchObject({ startSeconds: 2, endSeconds: 4, text: "第二句。" });
    const srt = renderSrt(cues);
    expect(srt).toContain("00:00:00,000 --> 00:00:02,000");
    const ass = renderAss(cues);
    expect(ass).toContain("Dialogue: 0,0:00:00.00,0:00:02.00");
  });

  it("keeps Supplementary Unicode characters intact and wraps within configured lines", () => {
    expect(splitCaptionChunks("😀😀😀", 2, 1)).toEqual(["😀😀", "😀"]);
    expect(splitCaptionChunks("一二三四五六", 3, 2)).toEqual(["一二三\n四五六"]);
  });

  it("escapes raw braces in ASS dialogue text so they are not parsed as override tags", () => {
    const ass = renderAss([
      { id: "c1", startSeconds: 0, endSeconds: 1, text: "保留 {花括号} 文本" }
    ]);
    const dialogue = ass.split("\n").find((line) => line.startsWith("Dialogue:"));
    expect(dialogue).toContain("｛花括号｝");
    expect(dialogue).not.toContain("{花括号}");
  });
});

describe("subtitle validation", () => {
  const config = configFor(8, 2);
  const timing = timingWith([
    okSegment("voice_b1", "b1", "一二三四五六", 0, 6)
  ]);

  function subtitleFile(cues: SubtitleFile["cues"]): SubtitleFile {
    return SubtitleFileSchema.parse({ version: 1, cues });
  }

  it("accepts ordered cues that fully cover every OK voice segment", () => {
    const issues = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 0, endSeconds: 3, text: "一二三" },
      { id: "c2", startSeconds: 3, endSeconds: 6, text: "四五六" }
    ]), timing, config);
    expect(issues).toEqual([]);
  });

  it("rejects a single cue as incomplete coverage and detects internal gaps", () => {
    const partial = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 0, endSeconds: 1, text: "一" }
    ]), timing, config);
    expect(partial.map((issue) => issue.code)).toContain("subtitle_coverage");

    const gapped = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 0, endSeconds: 2, text: "一二" },
      { id: "c2", startSeconds: 3, endSeconds: 6, text: "四五六" }
    ]), timing, config);
    expect(gapped.map((issue) => issue.code)).toContain("subtitle_coverage");
  });

  it("rejects cues outside voice bounds, overlapping cues, and out-of-order cues", () => {
    const boundedTiming = timingWith([
      okSegment("voice_b1", "b1", "一二", 0, 2)
    ]);
    const outOfBounds = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 2.5, endSeconds: 3.5, text: "一二" }
    ]), boundedTiming, config);
    expect(outOfBounds.map((issue) => issue.code)).toContain("subtitle_out_of_voice_bounds");

    const crossingBoundary = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 1.5, endSeconds: 2.5, text: "一二" }
    ]), boundedTiming, config);
    expect(crossingBoundary.map((issue) => issue.code)).toContain("subtitle_out_of_voice_bounds");

    const overlapping = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 0, endSeconds: 3, text: "一二三" },
      { id: "c2", startSeconds: 2, endSeconds: 6, text: "四五六" }
    ]), timing, config);
    expect(overlapping.map((issue) => issue.code)).toContain("subtitle_overlap");

    const outOfOrder = validateSubtitles(subtitleFile([
      { id: "c2", startSeconds: 3, endSeconds: 6, text: "四五六" },
      { id: "c1", startSeconds: 0, endSeconds: 3, text: "一二三" }
    ]), timing, config);
    expect(outOfOrder.map((issue) => issue.code)).toContain("subtitle_order");
  });

  it("rejects too many lines and oversized lines", () => {
    const detailed = validateSubtitles(
      subtitleFile([
        { id: "c1", startSeconds: 0, endSeconds: 6, text: "12345\n12" }
      ]),
      timing,
      configFor(4, 1)
    );
    const codes = detailed.map((issue) => issue.code);
    expect(codes).toContain("subtitle_too_many_lines");
    expect(codes).toContain("subtitle_line_too_long");
  });

  it("rejects subtitle text that no longer matches the OK voice segment", () => {
    const stale = validateSubtitles(subtitleFile([
      { id: "c1", startSeconds: 0, endSeconds: 3, text: "一二三" },
      { id: "c2", startSeconds: 3, endSeconds: 6, text: "四五六七" }
    ]), timing, config);
    expect(stale.map((issue) => issue.code)).toContain("subtitle_text_mismatch");
  });

  it("rejects failed voice segments at the subtitles stage", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-subtitle-stage-"));
    const config = configFor(8, 1);
    await writeJsonAtomic(
      path.join(projectDir, "config.effective.json"),
      config,
      EffectiveConfigSchema
    );
    const timing = timingWith([
      okSegment("voice_b1", "b1", "第一句。", 0, 2),
      {
        ...okSegment("voice_b2", "b2", "第二句。", 2, 4),
        status: "failed",
        error: "boom"
      }
    ]);
    await writeJsonAtomic(
      path.join(projectDir, "assets/voice-timing.json"),
      timing,
      VoiceTimingSchema
    );
    const subtitles = SubtitleFileSchema.parse({
      version: 1,
      cues: buildSubtitleCues(timing, config)
    });

    const issues = await validateStageSemantics(projectDir, "subtitles", subtitles);
    expect(issues.map((issue) => issue.code)).toContain("voice_failed");
  });
});

describe("subtitle output files", () => {
  it("writes the subtitle JSON, SRT, and ASS artifacts and validates the stage", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-subtitle-files-"));
    await writeJsonAtomic(
      path.join(projectDir, "config.effective.json"),
      configFor(8, 1),
      EffectiveConfigSchema
    );
    const timing = timingWith([
      okSegment("voice_b1", "b1", "第一句。", 0, 2),
      okSegment("voice_b2", "b2", "第二句。", 2, 4)
    ]);
    await writeJsonAtomic(
      path.join(projectDir, "assets/voice-timing.json"),
      timing,
      VoiceTimingSchema
    );

    const file = await writeSubtitleFiles(projectDir);
    expect(file.cues).toHaveLength(2);
    await expect(validateStageSemantics(projectDir, "subtitles", file)).resolves.toEqual([]);
    expect(await readFile(path.join(projectDir, "release/subtitles/final.srt"), "utf8"))
      .toContain("00:00:00,000 --> 00:00:02,000");
    expect(await readFile(path.join(projectDir, "release/subtitles/final.ass"), "utf8"))
      .toContain("Dialogue: 0,0:00:00.00,0:00:02.00");
  });

  it("generates subtitles through the CLI", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-subtitle-cli-"));
    await writeJsonAtomic(
      path.join(projectDir, "config.effective.json"),
      configFor(8, 1),
      EffectiveConfigSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "assets/voice-timing.json"),
      timingWith([
        okSegment("voice_b1", "b1", "第一句。", 0, 2),
        okSegment("voice_b2", "b2", "第二句。", 2, 4)
      ]),
      VoiceTimingSchema
    );

    const result = await execa(
      "npm",
      ["run", "story-diff", "--", "subtitles", projectDir],
      { cwd: process.cwd() }
    );
    expect(result.stdout).toContain("Generated 2 subtitle cues");
  }, 30_000);
});

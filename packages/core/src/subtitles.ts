import type { EffectiveConfig } from "./config";
import type { SubtitleFile, VoiceTiming } from "./schemas/assets";
import type { QaIssue } from "./schemas/common";

const TIME_TOLERANCE_SECONDS = 0.001;

function normalizeNarrationText(text: string): string {
  return text.replace(/\s+/g, "");
}

function subtitlesIssue(code: string, message: string): QaIssue {
  return {
    code,
    severity: "error",
    message,
    stage: "subtitles"
  };
}

export function validateSubtitles(
  subtitles: SubtitleFile,
  timing: VoiceTiming,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  const orderedByTime = [...subtitles.cues].sort(
    (left, right) => left.startSeconds - right.startSeconds || left.endSeconds - right.endSeconds
  );

  for (let index = 1; index < subtitles.cues.length; index += 1) {
    const previous = subtitles.cues[index - 1]!;
    const current = subtitles.cues[index]!;
    if (current.startSeconds < previous.startSeconds - TIME_TOLERANCE_SECONDS) {
      issues.push(subtitlesIssue(
        "subtitle_order",
        `字幕 ${current.id} 的顺序早于前一条字幕`
      ));
    }
  }

  for (let index = 1; index < orderedByTime.length; index += 1) {
    const previous = orderedByTime[index - 1]!;
    const current = orderedByTime[index]!;
    if (current.startSeconds < previous.endSeconds - TIME_TOLERANCE_SECONDS) {
      issues.push(subtitlesIssue(
        "subtitle_overlap",
        `字幕 ${current.id} 与前一条字幕重叠`
      ));
    }
  }

  const okSegments = timing.segments.filter((segment) => segment.status === "ok");

  for (const cue of subtitles.cues) {
    if (cue.endSeconds <= cue.startSeconds) {
      issues.push(subtitlesIssue(
        "subtitle_invalid_range",
        `字幕 ${cue.id} 的结束时间必须晚于开始时间`
      ));
    }

    const lines = cue.text.split(/\r?\n/);
    if (lines.length > config.subtitles.maxLines) {
      issues.push(subtitlesIssue(
        "subtitle_too_many_lines",
        `字幕 ${cue.id} 超过 ${config.subtitles.maxLines} 行`
      ));
    }
    if (
      lines.some((line) =>
        Array.from(line).length > config.subtitles.maxCharsPerLine
      )
    ) {
      issues.push(subtitlesIssue(
        "subtitle_line_too_long",
        `字幕 ${cue.id} 单行超过 ${config.subtitles.maxCharsPerLine} 个字符`
      ));
    }

    const insideOkSegment = okSegments.some(
      (segment) =>
        cue.startSeconds >= segment.startSeconds - TIME_TOLERANCE_SECONDS &&
        cue.endSeconds <= segment.endSeconds + TIME_TOLERANCE_SECONDS
    );
    if (!insideOkSegment) {
      issues.push(subtitlesIssue(
        "subtitle_out_of_voice_bounds",
        `字幕 ${cue.id} 不在任何有效配音分段内`
      ));
    }
  }

  for (const segment of okSegments) {
    const segmentCues = subtitles.cues
      .filter((cue) =>
        cue.startSeconds >= segment.startSeconds - TIME_TOLERANCE_SECONDS &&
        cue.endSeconds <= segment.endSeconds + TIME_TOLERANCE_SECONDS
      )
      .sort((left, right) => left.startSeconds - right.startSeconds);
    let fullyCovered = segmentCues.length > 0;

    if (fullyCovered) {
      const first = segmentCues[0]!;
      if (first.startSeconds > segment.startSeconds + TIME_TOLERANCE_SECONDS) {
        fullyCovered = false;
      }
      let coveredUntil = first.endSeconds;
      for (let index = 1; index < segmentCues.length; index += 1) {
        const cue = segmentCues[index]!;
        if (cue.startSeconds > coveredUntil + TIME_TOLERANCE_SECONDS) {
          fullyCovered = false;
          break;
        }
        coveredUntil = Math.max(coveredUntil, cue.endSeconds);
      }
      if (segment.endSeconds - coveredUntil > TIME_TOLERANCE_SECONDS) {
        fullyCovered = false;
      }
    }

    if (!fullyCovered) {
      issues.push(subtitlesIssue(
        "subtitle_coverage",
        `配音段 ${segment.id} 的字幕未连续覆盖完整分段`
      ));
    }

    const subtitleText = segmentCues.map((cue) => cue.text).join("");
    if (
      normalizeNarrationText(subtitleText) !==
      normalizeNarrationText(segment.text)
    ) {
      issues.push(subtitlesIssue(
        "subtitle_text_mismatch",
        `配音段 ${segment.id} 的字幕文本与配音文本不一致`
      ));
    }
  }

  return issues;
}

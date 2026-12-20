import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { TranscriptIndexSchema } from "@story-diff/core";
import { probeMedia } from "../packages/media/src/ffprobe";
import {
  buildTranscriptIndex,
  parseAss,
  parseSrt,
  parseSubtitleFile
} from "../packages/media/src/subtitles";

describe("media and subtitles", () => {
  it("probes a synthetic mp4", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-probe-"));
    const output = path.join(dir, "sample.mp4");
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-f", "lavfi", "-i", "sine=frequency=440",
      "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", output
    ]);
    const metadata = await probeMedia(output);
    expect(metadata).toMatchObject({ width: 320, height: 180, fps: 30 });
    expect(metadata.durationSeconds).toBeGreaterThan(1.8);
  });

  it("parses SRT and ASS timestamps and removes style tags", () => {
    const srt = parseSrt("1\n00:00:01,000 --> 00:00:03,500\n第一句\n\n2\n00:00:04,000 --> 00:00:05,000\n<i>第二句</i>\n");
    expect(srt).toEqual([
      { startSeconds: 1, endSeconds: 3.5, text: "第一句" },
      { startSeconds: 4, endSeconds: 5, text: "第二句" }
    ]);
    const ass = parseAss([
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\an8}第一句\\N第二行"
    ].join("\n"));
    expect(ass[0]).toEqual({ startSeconds: 1, endSeconds: 3.5, text: "第一句\n第二行" });
  });

  it("indexes subtitle files chronologically and writes the transcript artifact", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-transcript-"));
    const animeDir = path.join(projectDir, "sources/anime");
    await mkdir(animeDir, { recursive: true });
    const assPath = path.join(animeDir, "ep01.ass");
    await writeFile(assPath, [
      "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,第一句"
    ].join("\n"), "utf8");
    await writeFile(
      path.join(animeDir, "ep02.srt"),
      "1\n00:00:05,000 --> 00:00:06,000\n第二句\n",
      "utf8"
    );

    expect((await parseSubtitleFile(assPath))[0]?.text).toBe("第一句");

    const result = await buildTranscriptIndex(projectDir, {
      sources: [
        { id: "src_ep02", kind: "anime_subtitle", relativePath: "sources/anime/ep02.srt" },
        { id: "src_ep01", kind: "anime_subtitle", relativePath: "sources/anime/ep01.ass" }
      ]
    });
    expect(result.segments.map((segment) => [segment.id, segment.sourceId, segment.startSeconds]))
      .toEqual([
        ["seg_0001", "src_ep01", 1],
        ["seg_0002", "src_ep02", 5]
      ]);

    const written = TranscriptIndexSchema.parse(
      JSON.parse(await readFile(path.join(projectDir, "analysis/source-index/transcript.json"), "utf8"))
    );
    expect(written).toEqual(result);
  });
});

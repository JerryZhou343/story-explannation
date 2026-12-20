import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import {
  readJsonFile,
  ScriptSchema,
  VoiceTimingSchema,
  sha256File,
  writeJsonAtomic
} from "../packages/core/src";
import { synthesizeVoiceover } from "../packages/media/src/indextts";
import { validateStageSemantics } from "../packages/cli/src/stage-validators";
import { initProject } from "../packages/cli/src/project-service";

const fakeRepo = path.resolve("tests/helpers/fake-indextts");
const VOICE_CONTENT = {
  b1: "voice-b1",
  b2: "voice-b2"
} as const;
const VOICE_HASHES = {
  b1: createHash("sha256").update(VOICE_CONTENT.b1).digest("hex"),
  b2: createHash("sha256").update(VOICE_CONTENT.b2).digest("hex")
};

function testConfig() {
  return {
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
}

function testScript(secondText = "第二句。") {
  return {
    version: 1 as const,
    title: "测试",
    thesis: "测试",
    beats: [
      {
        id: "b1",
        order: 0,
        text: "第一句。",
        claimType: "transition" as const,
        plannedSeconds: 5,
        evidenceIds: [],
        visualIntent: "开场",
        spoiler: false
      },
      {
        id: "b2",
        order: 1,
        text: secondText,
        claimType: "transition" as const,
        plannedSeconds: 5,
        evidenceIds: [],
        visualIntent: "对比",
        spoiler: false
      }
    ]
  };
}

describe("IndexTTS adapter", () => {
  it("synthesizes every segment and computes contiguous timing", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-tts-"));
    await mkdir(path.join(projectDir, "assets"), { recursive: true });
    const config = testConfig();
    const script = testScript();

    const timing = await synthesizeVoiceover({ projectDir, script, config });

    expect(timing.segments).toHaveLength(2);
    expect(timing.segments.every((segment) => segment.status === "ok")).toBe(true);
    expect(timing.segments[0]).toMatchObject({ startSeconds: 0, durationSeconds: 2 });
    expect(timing.segments[1]).toMatchObject({ startSeconds: 2, durationSeconds: 2 });
    expect(timing.totalDurationSeconds).toBe(4);
    expect(timing.segments[0]?.sha256).toBe(
      await sha256File(path.join(projectDir, "assets/voice/b1.wav"))
    );
    const stored = await readJsonFile(
      path.join(projectDir, "assets/voice-timing.json"),
      VoiceTimingSchema
    );
    expect(stored).toEqual(timing);
    await expect(access(path.join(projectDir, "assets/voice/b1.wav"))).resolves.toBeUndefined();
    await expect(access(path.join(projectDir, "assets/voice/b2.wav"))).resolves.toBeUndefined();
  });

  it("retains failed segment status instead of marking a placeholder as ok", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-tts-"));
    await mkdir(path.join(projectDir, "assets"), { recursive: true });

    const timing = await synthesizeVoiceover({
      projectDir,
      script: testScript("__FAIL_INDEXTTS__"),
      config: testConfig()
    });

    expect(timing.segments.map((segment) => segment.status)).toEqual(["ok", "failed"]);
    expect(timing.segments[1]?.error).toContain("fake IndexTTS failure");
    expect(timing.totalDurationSeconds).toBe(2);
  });
});

describe("voiceover stage validation", () => {
  async function createProject() {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-voice-stage-"));
    await mkdir(path.join(projectDir, "creative"), { recursive: true });
    await mkdir(path.join(projectDir, "assets/voice"), { recursive: true });
    await writeFile(
      path.join(projectDir, "assets/voice/b1.wav"),
      VOICE_CONTENT.b1,
      "utf8"
    );
    await writeFile(
      path.join(projectDir, "assets/voice/b2.wav"),
      VOICE_CONTENT.b2,
      "utf8"
    );
    const script = testScript();
    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      ScriptSchema.parse(script),
      ScriptSchema
    );
    return { projectDir, script };
  }

  function timingWith(overrides: {
    segments?: Array<Record<string, unknown>>;
    totalDurationSeconds?: number;
  }) {
    const withHashes = (segments: Array<Record<string, unknown>>) =>
      segments.map((segment) => {
        const beatId = segment.beatId;
        const hash = beatId === "b1"
          ? VOICE_HASHES.b1
          : beatId === "b2"
            ? VOICE_HASHES.b2
            : undefined;
        return (
          segment.status === "ok" &&
          segment.sha256 === undefined &&
          hash !== undefined
        )
          ? { ...segment, sha256: hash }
          : segment;
      });
    const segments = overrides.segments ?? [
      {
        id: "voice_b1",
        beatId: "b1",
        text: "第一句。",
        path: "assets/voice/b1.wav",
        startSeconds: 0,
        endSeconds: 2,
        durationSeconds: 2,
        status: "ok"
      },
      {
        id: "voice_b2",
        beatId: "b2",
        text: "第二句。",
        path: "assets/voice/b2.wav",
        startSeconds: 2,
        endSeconds: 4,
        durationSeconds: 2,
        status: "ok"
      }
    ];
    return {
      version: 1,
      provider: "indextts",
      totalDurationSeconds: overrides.totalDurationSeconds ?? 4,
      segments: withHashes(segments)
    };
  }

  it("accepts complete, ordered, contiguous timing", async () => {
    const { projectDir } = await createProject();
    const issues = await validateStageSemantics(projectDir, "voiceover", timingWith({}));
    expect(issues).toEqual([]);
  });

  it("rejects failed, duplicate, missing, reordered, gapped, and totals-mismatched timing", async () => {
    const { projectDir } = await createProject();
    const cases = [
      {
        timing: timingWith({
          segments: [
            {
              id: "voice_b1", beatId: "b1", text: "第一句。", path: "assets/voice/b1.wav",
              startSeconds: 0, endSeconds: 2, durationSeconds: 2, status: "ok"
            },
            {
              id: "voice_b2", beatId: "b2", text: "第二句。", path: "assets/voice/b2.wav",
              startSeconds: 2, endSeconds: 2.001, durationSeconds: 0.001, status: "failed",
              error: "boom"
            }
          ],
          totalDurationSeconds: 2
        }),
        code: "voice_failed"
      },
      {
        timing: timingWith({
          segments: [
            {
              id: "duplicate", beatId: "b1", text: "第一句。", path: "assets/voice/b1.wav",
              startSeconds: 0, endSeconds: 2, durationSeconds: 2, status: "ok"
            },
            {
              id: "duplicate", beatId: "b2", text: "第二句。", path: "assets/voice/b2.wav",
              startSeconds: 2, endSeconds: 4, durationSeconds: 2, status: "ok"
            }
          ]
        }),
        code: "duplicate_voice_segment_id"
      },
      {
        timing: timingWith({
          segments: [
            {
              id: "voice_b1", beatId: "b1", text: "第一句。", path: "assets/voice/b1.wav",
              startSeconds: 0, endSeconds: 2, durationSeconds: 2, status: "ok"
            },
            {
              id: "voice_b1_again", beatId: "b1", text: "第一句。", path: "assets/voice/b1b.wav",
              startSeconds: 2, endSeconds: 4, durationSeconds: 2, status: "ok"
            }
          ]
        }),
        code: "duplicate_voice_segment"
      },
      {
        timing: timingWith({
          segments: [
            {
              id: "voice_b1", beatId: "b1", text: "第一句。", path: "assets/voice/b1.wav",
              startSeconds: 0, endSeconds: 2, durationSeconds: 2, status: "ok"
            }
          ],
          totalDurationSeconds: 2
        }),
        code: "missing_voice_segment"
      },
      {
        timing: timingWith({
          segments: [
            {
              id: "voice_b2", beatId: "b2", text: "第二句。", path: "assets/voice/b2.wav",
              startSeconds: 0, endSeconds: 2, durationSeconds: 2, status: "ok"
            },
            {
              id: "voice_b1", beatId: "b1", text: "第一句。", path: "assets/voice/b1.wav",
              startSeconds: 2, endSeconds: 4, durationSeconds: 2, status: "ok"
            }
          ]
        }),
        code: "voice_segment_order"
      },
      {
        timing: timingWith({
          segments: [
            {
              id: "voice_b1", beatId: "b1", text: "第一句。", path: "assets/voice/b1.wav",
              startSeconds: 0, endSeconds: 2, durationSeconds: 2, status: "ok"
            },
            {
              id: "voice_b2", beatId: "b2", text: "第二句。", path: "assets/voice/b2.wav",
              startSeconds: 3, endSeconds: 5, durationSeconds: 2, status: "ok"
            }
          ],
          totalDurationSeconds: 5
        }),
        code: "voice_timing_gap"
      },
      {
        timing: timingWith({ totalDurationSeconds: 5 }),
        code: "voice_total_duration_mismatch"
      }
    ];

    for (const item of cases) {
      const issues = await validateStageSemantics(projectDir, "voiceover", item.timing);
      expect(issues.map((issue) => issue.code), item.code).toContain(item.code);
    }
  });

  it("rejects stale script text, missing hashes, and missing or tampered WAV files", async () => {
    const { projectDir } = await createProject();

    const drifted = timingWith({});
    drifted.segments[0] = {
      ...drifted.segments[0],
      text: "脚本已经改过了。"
    };
    expect(
      (await validateStageSemantics(projectDir, "voiceover", drifted))
        .map((issue) => issue.code)
    ).toContain("voice_text_mismatch");

    const hashless = timingWith({});
    const secondSegment = hashless.segments[1];
    if (secondSegment) delete secondSegment.sha256;
    expect(
      (await validateStageSemantics(projectDir, "voiceover", hashless))
        .map((issue) => issue.code)
    ).toContain("voice_hash_missing");

    await unlink(path.join(projectDir, "assets/voice/b1.wav"));
    expect(
      (await validateStageSemantics(projectDir, "voiceover", timingWith({})))
        .map((issue) => issue.code)
    ).toContain("voice_file_missing");

    await writeFile(
      path.join(projectDir, "assets/voice/b1.wav"),
      "tampered-voice",
      "utf8"
    );
    expect(
      (await validateStageSemantics(projectDir, "voiceover", timingWith({})))
        .map((issue) => issue.code)
    ).toContain("voice_hash_mismatch");
  });
});

describe("voiceover CLI", () => {
  it("synthesizes voiceover through the CLI and fails visibly on segment errors", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-voice-cli-"));
    await initProject({
      projectDir,
      workTitle: "测试",
      scope: "episode",
      configOverrides: {
        voice: {
          pythonPath: "python3",
          repoPath: fakeRepo,
          modelVersion: "v2",
          modelDir: "unused",
          cfgPath: "unused.yaml",
          referenceAudio: "reference.wav",
          device: "cpu"
        }
      }
    });
    await writeJsonAtomic(
      path.join(projectDir, "creative/script.json"),
      ScriptSchema.parse(testScript()),
      ScriptSchema
    );

    const success = await execa(
      "npm",
      ["run", "story-diff", "--", "voiceover", projectDir],
      { cwd: process.cwd() }
    );
    expect(success.stdout).toContain("Generated 2 voice segments");
    await expect(access(path.join(projectDir, "assets/voice-timing.json")))
      .resolves.toBeUndefined();

    await writeFile(
      path.join(projectDir, "creative/script.json"),
      JSON.stringify(testScript("__FAIL_INDEXTTS__")),
      "utf8"
    );
    const failure = await execa(
      "npm",
      ["run", "story-diff", "--", "voiceover", projectDir],
      { cwd: process.cwd(), reject: false }
    );
    expect(failure.exitCode).not.toBe(0);
    expect(failure.stderr).toContain("b2: fake IndexTTS failure");
  }, 30_000);
});

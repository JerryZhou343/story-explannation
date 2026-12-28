import { describe, expect, it } from "vitest";
import {
  DEFAULT_CONFIG,
  type AssetManifest,
  type EffectiveConfig,
  type EvidenceStore,
  type Script,
  type Storyboard,
  type SubtitleFile,
  type VoiceTiming
} from "@story-diff/core";
import { buildTimeline, validatePreRender } from "../packages/core/src/timeline";

const EMPTY_EVIDENCE: EvidenceStore = { version: 1, items: [] };

function testConfig(options: {
  targetMin?: number;
  targetMax?: number;
  clipsMin?: number;
  clipsMax?: number;
  maxTotalRatio?: number;
  minShot?: number;
  maxSilence?: number;
} = {}): EffectiveConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.video = {
    ...config.video,
    targetMinSeconds: options.targetMin ?? 5,
    targetMaxSeconds: options.targetMax ?? 30
  };
  config.clips = {
    ...config.clips,
    minSeconds: options.clipsMin ?? 1,
    maxSeconds: options.clipsMax ?? 4,
    maxTotalRatio: options.maxTotalRatio ?? DEFAULT_CONFIG.clips.maxTotalRatio
  };
  config.timing = {
    ...config.timing,
    minShotSeconds: options.minShot ?? 0.5,
    maxSilencePaddingSeconds: options.maxSilence ?? 0.75
  };
  return config;
}

function makeValidFixture(): {
  config: EffectiveConfig;
  script: Script;
  storyboard: Storyboard;
  voiceTiming: VoiceTiming;
  subtitles: SubtitleFile;
  assets: AssetManifest;
  evidence: EvidenceStore;
} {
  const config = testConfig({ clipsMax: 8 });
  const script: Script = {
    version: 1,
    title: "测试",
    thesis: "测试",
    beats: [{
      id: "b1",
      order: 0,
      text: "一段解说。",
      claimType: "transition",
      plannedSeconds: 6,
      evidenceIds: [],
      visualIntent: "解释",
      spoiler: false
    }]
  };
  const storyboard: Storyboard = {
    version: 1,
    shots: [{
      id: "s1",
      order: 0,
      beatId: "b1",
      plannedSeconds: 6,
      narration: "一段解说。",
      visual: {
        type: "diagram",
        diagramType: "timeline",
        data: {},
        evidenceIds: []
      }
    }]
  };
  const voiceTiming: VoiceTiming = {
    version: 1,
    provider: "indextts",
    totalDurationSeconds: 6,
    segments: [{
      id: "voice_b1",
      beatId: "b1",
      text: "一段解说。",
      path: "assets/voice/b1.wav",
      startSeconds: 0,
      endSeconds: 6,
      durationSeconds: 6,
      status: "ok"
    }]
  };
  const subtitles: SubtitleFile = {
    version: 1,
    cues: [{ id: "cue1", startSeconds: 0, endSeconds: 6, text: "一段解说。" }]
  };
  const assets: AssetManifest = {
    version: 1,
    missing: [],
    assets: [{
      id: "asset_s1",
      shotId: "s1",
      kind: "diagram",
      path: "assets/diagrams/s1.json",
      sha256: "b".repeat(64),
      provenance: { aiGenerated: false }
    }]
  };
  return {
    config,
    script,
    storyboard,
    voiceTiming,
    subtitles,
    assets,
    evidence: structuredClone(EMPTY_EVIDENCE)
  };
}

describe("timeline assembly", () => {
  it("allocates flexible shots around fixed original clips and checks the target duration", () => {
    const config = testConfig({ targetMin: 5, targetMax: 30, clipsMin: 1, clipsMax: 4 });
    const script: Script = {
      version: 1,
      title: "测试",
      thesis: "测试",
      beats: [{
        id: "b1",
        order: 0,
        text: "一段解说。",
        claimType: "transition",
        plannedSeconds: 4,
        evidenceIds: [],
        visualIntent: "片段",
        spoiler: false
      }]
    };
    const storyboard: Storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 3,
          narration: "一段",
          visual: {
            type: "original_clip",
            sourceId: "src",
            startSeconds: 0,
            endSeconds: 3,
            evidenceIds: []
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b1",
          plannedSeconds: 1,
          narration: "解说。",
          visual: {
            type: "diagram",
            diagramType: "timeline",
            data: {},
            evidenceIds: []
          }
        }
      ]
    };
    const voiceTiming: VoiceTiming = {
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 4,
      segments: [{
        id: "voice_b1",
        beatId: "b1",
        text: "一段解说。",
        path: "assets/voice/b1.wav",
        startSeconds: 0,
        endSeconds: 4,
        durationSeconds: 4,
        status: "ok"
      }]
    };
    const subtitles: SubtitleFile = {
      version: 1,
      cues: [{ id: "cue1", startSeconds: 0, endSeconds: 4, text: "一段解说。" }]
    };
    const assets: AssetManifest = {
      version: 1,
      missing: [],
      assets: [
        {
          id: "asset_s1",
          shotId: "s1",
          kind: "original_clip",
          path: "assets/clips/s1.mp4",
          sha256: "a".repeat(64),
          durationSeconds: 3,
          provenance: { sourceId: "src", aiGenerated: false }
        },
        {
          id: "asset_s2",
          shotId: "s2",
          kind: "diagram",
          path: "assets/diagrams/s2.json",
          sha256: "b".repeat(64),
          provenance: { aiGenerated: false }
        }
      ]
    };

    const result = buildTimeline({
      config,
      script,
      storyboard,
      voiceTiming,
      subtitles,
      assets,
      evidence: EMPTY_EVIDENCE
    });

    expect(result.timeline.shots.map((shot) => [shot.startSeconds, shot.endSeconds]))
      .toEqual([[0, 3], [3, 4]]);
    expect(result.timeline.audio).toEqual([
      expect.objectContaining({
        id: "audio_voice_b1",
        beatId: "b1",
        path: "assets/voice/b1.wav",
        startSeconds: 0,
        endSeconds: 4,
        volume: 1
      })
    ]);
    expect(result.timeline.clipStats.totalRatio).toBeCloseTo(0.75);
    expect(result.issues.some((issue) => issue.code === "duration_out_of_range")).toBe(true);
  });

  it("keeps flexible shots and later beats contiguous when narration is shorter than minimum visuals", () => {
    const config = testConfig({
      targetMin: 1,
      targetMax: 30,
      clipsMin: 1,
      clipsMax: 8,
      maxTotalRatio: 1,
      minShot: 0.5,
      maxSilence: 0.75
    });
    const script: Script = {
      version: 1,
      title: "测试",
      thesis: "测试",
      beats: [
        {
          id: "b1",
          order: 0,
          text: "长段。",
          claimType: "transition",
          plannedSeconds: 6,
          evidenceIds: [],
          visualIntent: "开场",
          spoiler: false
        },
        {
          id: "b2",
          order: 1,
          text: "结束。",
          claimType: "transition",
          plannedSeconds: 1,
          evidenceIds: [],
          visualIntent: "结尾",
          spoiler: false
        }
      ]
    };
    const storyboard: Storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 4,
          narration: "长",
          visual: {
            type: "original_clip",
            sourceId: "src",
            startSeconds: 0,
            endSeconds: 6,
            evidenceIds: []
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b1",
          plannedSeconds: 1,
          narration: "段。",
          visual: { type: "diagram", diagramType: "timeline", data: {}, evidenceIds: [] }
        },
        {
          id: "s3",
          order: 2,
          beatId: "b2",
          plannedSeconds: 1,
          narration: "结束。",
          visual: { type: "chapter_card", title: "结尾" }
        }
      ]
    };
    const voiceTiming: VoiceTiming = {
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 7,
      segments: [
        {
          id: "voice_b1",
          beatId: "b1",
          text: "长段。",
          path: "assets/voice/b1.wav",
          startSeconds: 0,
          endSeconds: 6,
          durationSeconds: 6,
          status: "ok"
        },
        {
          id: "voice_b2",
          beatId: "b2",
          text: "结束。",
          path: "assets/voice/b2.wav",
          startSeconds: 6,
          endSeconds: 7,
          durationSeconds: 1,
          status: "ok"
        }
      ]
    };
    const subtitles: SubtitleFile = {
      version: 1,
      cues: [
        { id: "cue1", startSeconds: 0, endSeconds: 6, text: "长段。" },
        { id: "cue2", startSeconds: 6, endSeconds: 7, text: "结束。" }
      ]
    };
    const assets: AssetManifest = {
      version: 1,
      missing: [],
      assets: [
        {
          id: "asset_s1",
          shotId: "s1",
          kind: "original_clip",
          path: "assets/clips/s1.mp4",
          sha256: "a".repeat(64),
          provenance: { sourceId: "src", aiGenerated: false }
        },
        {
          id: "asset_s2",
          shotId: "s2",
          kind: "diagram",
          path: "assets/diagrams/s2.json",
          sha256: "b".repeat(64),
          provenance: { aiGenerated: false }
        }
      ]
    };

    const result = buildTimeline({
      config,
      script,
      storyboard,
      voiceTiming,
      subtitles,
      assets,
      evidence: EMPTY_EVIDENCE
    });

    expect(result.timeline.shots.map((shot) => [shot.startSeconds, shot.endSeconds]))
      .toEqual([[0, 6], [6, 6.5], [6.5, 7.5]]);
    expect(result.timeline.durationSeconds).toBe(7.5);
    expect(result.timeline.audio.map((track) => [track.beatId, track.startSeconds, track.endSeconds]))
      .toEqual([
        ["b1", 0, 6],
        ["b2", 6.5, 7.5]
      ]);
    expect(result.issues.some((issue) => issue.code === "shot_too_short")).toBe(false);
    expect(result.issues.some((issue) => issue.code === "beat_audio_visual_mismatch")).toBe(false);
  });

  it("extends the last fixed clip for narration overflow and flags excess padding", () => {
    const config = testConfig({
      targetMin: 1,
      targetMax: 30,
      clipsMin: 1,
      clipsMax: 8,
      maxTotalRatio: 1,
      maxSilence: 0.75
    });
    const script: Script = {
      version: 1,
      title: "测试",
      thesis: "测试",
      beats: [{
        id: "b1",
        order: 0,
        text: "一段解说。",
        claimType: "transition",
        plannedSeconds: 5,
        evidenceIds: [],
        visualIntent: "片段",
        spoiler: false
      }]
    };
    const storyboard: Storyboard = {
      version: 1,
      shots: [{
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 4,
        narration: "一段解说。",
        visual: {
          type: "original_clip",
          sourceId: "src",
          startSeconds: 0,
          endSeconds: 4,
          evidenceIds: []
        }
      }]
    };
    const voiceTiming: VoiceTiming = {
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 5,
      segments: [{
        id: "voice_b1",
        beatId: "b1",
        text: "一段解说。",
        path: "assets/voice/b1.wav",
        startSeconds: 0,
        endSeconds: 5,
        durationSeconds: 5,
        status: "ok"
      }]
    };
    const subtitles: SubtitleFile = {
      version: 1,
      cues: [{ id: "cue1", startSeconds: 0, endSeconds: 5, text: "一段解说。" }]
    };
    const assets: AssetManifest = {
      version: 1,
      missing: [],
      assets: [{
        id: "asset_s1",
        shotId: "s1",
        kind: "original_clip",
        path: "assets/clips/s1.mp4",
        sha256: "a".repeat(64),
        provenance: { sourceId: "src", aiGenerated: false }
      }]
    };

    const result = buildTimeline({
      config,
      script,
      storyboard,
      voiceTiming,
      subtitles,
      assets,
      evidence: EMPTY_EVIDENCE
    });

    expect(result.timeline.shots.map((shot) => [shot.startSeconds, shot.endSeconds]))
      .toEqual([[0, 5]]);
    expect(result.timeline.durationSeconds).toBe(5);
    expect(result.timeline.audio[0]).toMatchObject({ startSeconds: 0, endSeconds: 5 });
    expect(result.timeline.clipStats.originalClipSeconds).toBe(4);
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: "beat_audio_visual_mismatch",
      severity: "error"
    }));
  });

  it("reports excess silence when narration is shorter than fixed original clips", () => {
    const config = testConfig({
      targetMin: 1,
      targetMax: 30,
      clipsMin: 1,
      clipsMax: 8,
      maxTotalRatio: 1,
      maxSilence: 0.75
    });
    const script: Script = {
      version: 1,
      title: "测试",
      thesis: "测试",
      beats: [{
        id: "b1",
        order: 0,
        text: "短句。",
        claimType: "transition",
        plannedSeconds: 1,
        evidenceIds: [],
        visualIntent: "片段",
        spoiler: false
      }]
    };
    const storyboard: Storyboard = {
      version: 1,
      shots: [{
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 4,
        narration: "短句。",
        visual: {
          type: "original_clip",
          sourceId: "src",
          startSeconds: 0,
          endSeconds: 4,
          evidenceIds: []
        }
      }]
    };
    const voiceTiming: VoiceTiming = {
      version: 1,
      provider: "indextts",
      totalDurationSeconds: 1,
      segments: [{
        id: "voice_b1",
        beatId: "b1",
        text: "短句。",
        path: "assets/voice/b1.wav",
        startSeconds: 0,
        endSeconds: 1,
        durationSeconds: 1,
        status: "ok"
      }]
    };
    const subtitles: SubtitleFile = {
      version: 1,
      cues: [{ id: "cue1", startSeconds: 0, endSeconds: 1, text: "短句。" }]
    };
    const assets: AssetManifest = {
      version: 1,
      missing: [],
      assets: [{
        id: "asset_s1",
        shotId: "s1",
        kind: "original_clip",
        path: "assets/clips/s1.mp4",
        sha256: "a".repeat(64),
        provenance: { sourceId: "src", aiGenerated: false }
      }]
    };

    const result = buildTimeline({
      config,
      script,
      storyboard,
      voiceTiming,
      subtitles,
      assets,
      evidence: EMPTY_EVIDENCE
    });

    expect(result.timeline.shots.map((shot) => [shot.startSeconds, shot.endSeconds]))
      .toEqual([[0, 4]]);
    expect(result.timeline.audio[0]).toMatchObject({ startSeconds: 0, endSeconds: 1 });
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: "beat_audio_visual_mismatch",
      severity: "error"
    }));
  });

  it("passes valid pre-render QA and keeps warning-only missing audio non-blocking", () => {
    const fixture = makeValidFixture();
    const built = buildTimeline(fixture);

    const passed = validatePreRender({
      timeline: built.timeline,
      script: fixture.script,
      evidence: fixture.evidence,
      assets: fixture.assets,
      voiceTiming: fixture.voiceTiming,
      subtitles: fixture.subtitles,
      config: fixture.config
    });
    expect(passed.passed).toBe(true);
    expect(passed.issues).toEqual([]);

    const warning = validatePreRender({
      timeline: built.timeline,
      script: fixture.script,
      evidence: fixture.evidence,
      assets: {
        ...fixture.assets,
        missing: [{
          shotId: "s1",
          reason: "音频下载失败: timeout",
          severity: "warning"
        }]
      },
      voiceTiming: fixture.voiceTiming,
      subtitles: fixture.subtitles,
      config: fixture.config
    });
    expect(warning.passed).toBe(true);
    expect(warning.issues).toContainEqual(expect.objectContaining({
      code: "missing_audio",
      severity: "warning"
    }));

    const blocked = validatePreRender({
      timeline: built.timeline,
      script: fixture.script,
      evidence: fixture.evidence,
      assets: {
        ...fixture.assets,
        missing: [{ shotId: "s1", reason: "缺少画面" }]
      },
      voiceTiming: fixture.voiceTiming,
      subtitles: fixture.subtitles,
      config: fixture.config
    });
    expect(blocked.passed).toBe(false);
    expect(blocked.issues).toContainEqual(expect.objectContaining({
      code: "missing_asset",
      severity: "error"
    }));
  });

  it("rejects AI shots when the visible label or AI-generated provenance is missing", () => {
    const fixture = makeValidFixture();
    fixture.storyboard = {
      version: 1,
      shots: [{
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 6,
        narration: "一段解说。",
        visual: { type: "ai_visual", prompt: "abstract shapes", label: "AI 示意" }
      }]
    };
    fixture.assets = {
      version: 1,
      missing: [],
      assets: [{
        id: "asset_s1",
        shotId: "s1",
        kind: "ai_visual",
        path: "assets/ai/s1.png",
        sha256: "c".repeat(64),
        provenance: { aiGenerated: true, attribution: "AI 示意" }
      }]
    };
    const built = buildTimeline(fixture);
    expect(built.timeline.shots[0]?.aiLabel).toBe("AI 示意");
    expect(validatePreRender({
      timeline: built.timeline,
      script: fixture.script,
      evidence: fixture.evidence,
      assets: fixture.assets,
      voiceTiming: fixture.voiceTiming,
      subtitles: fixture.subtitles,
      config: fixture.config
    }).passed).toBe(true);

    const unlabeled = validatePreRender({
      timeline: {
        ...built.timeline,
        shots: built.timeline.shots.map((shot) => ({ ...shot, aiLabel: null }))
      },
      script: fixture.script,
      evidence: fixture.evidence,
      assets: fixture.assets,
      voiceTiming: fixture.voiceTiming,
      subtitles: fixture.subtitles,
      config: fixture.config
    });
    expect(unlabeled.passed).toBe(false);
    expect(unlabeled.issues).toContainEqual(expect.objectContaining({
      code: "ai_visual_unlabeled",
      severity: "error"
    }));
  });

  it("maps external audio to its shot and reports orphan audio", () => {
    const fixture = makeValidFixture();
    const license = {
      licenseId: "CC0-1.0",
      title: "Theme",
      author: "Author",
      sourceUrl: "https://example.com/theme",
      attributionText: "Theme by Author",
      obtainedAt: "2026-12-20T00:00:00.000Z"
    };
    const assets: AssetManifest = {
      ...fixture.assets,
      assets: [
        ...fixture.assets.assets,
        {
          id: "asset_audio_s1",
          shotId: "s1",
          kind: "audio",
          path: "assets/audio/s1.mp3",
          sha256: "d".repeat(64),
          provenance: { aiGenerated: false, license }
        },
        {
          id: "asset_audio_orphan",
          shotId: "missing_shot",
          kind: "audio",
          path: "assets/audio/orphan.mp3",
          sha256: "e".repeat(64),
          provenance: { aiGenerated: false, license }
        }
      ]
    };

    const result = buildTimeline({ ...fixture, assets });
    expect(result.timeline.shots[0]?.assetIds).toEqual(["asset_s1"]);
    expect(result.timeline.audio).toEqual([
      expect.objectContaining({
        id: "audio_voice_b1",
        assetId: null,
        startSeconds: 0,
        endSeconds: 6,
        volume: 1
      }),
      expect.objectContaining({
        id: "audio_asset_audio_s1",
        assetId: "asset_audio_s1",
        startSeconds: 0,
        endSeconds: 6,
        volume: 0.2
      })
    ]);
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: "orphan_audio_asset",
      severity: "error"
    }));
  });

  it("places beat-ranged background music with fades and rejects tracks shorter than the range", () => {
    const fixture = makeValidFixture();
    const license = {
      licenseId: "CC-BY-4.0",
      title: "Theme",
      author: "Author",
      sourceUrl: "https://example.com/theme.mp3",
      attributionText: "Theme by Author, CC BY 4.0",
      obtainedAt: "2026-12-20T00:00:00.000Z"
    };
    const placement = {
      startBeatId: "b1",
      endBeatId: "b1",
      volume: 0.14,
      fadeInSeconds: 2,
      fadeOutSeconds: 1.5,
      duckUnderVoice: true,
      mood: "流亡与决断"
    };
    const assets: AssetManifest = {
      ...fixture.assets,
      assets: [
        ...fixture.assets.assets,
        {
          id: "asset_audio_bgm",
          shotId: null,
          kind: "audio",
          path: "assets/audio/bgm.mp3",
          sha256: "d".repeat(64),
          durationSeconds: 6,
          audioPlacement: placement,
          provenance: { aiGenerated: false, license }
        }
      ]
    };

    const result = buildTimeline({ ...fixture, assets });
    expect(result.timeline.audio).toContainEqual(expect.objectContaining({
      id: "audio_asset_audio_bgm",
      beatId: "b1",
      assetId: "asset_audio_bgm",
      startSeconds: 0,
      endSeconds: 6,
      volume: 0.14,
      fadeInSeconds: 2,
      fadeOutSeconds: 1.5,
      duckUnderVoice: true,
      mood: "流亡与决断"
    }));
    expect(result.timeline.ducking).toEqual({
      depthDb: DEFAULT_CONFIG.audio.duckUnderVoiceDb,
      attackSeconds: DEFAULT_CONFIG.audio.duckAttackSeconds,
      releaseSeconds: DEFAULT_CONFIG.audio.duckReleaseSeconds
    });
    expect(result.issues).toEqual([]);

    const short = buildTimeline({
      ...fixture,
      assets: {
        ...assets,
        assets: assets.assets.map((asset) =>
          asset.id === "asset_audio_bgm" ? { ...asset, durationSeconds: 5 } : asset
        )
      }
    });
    expect(short.issues).toContainEqual(expect.objectContaining({
      code: "audio_placement_exceeds_duration",
      severity: "error"
    }));
  });

  it("recomputes clip policy in validatePreRender instead of trusting stored clipStats", () => {
    const fixture = makeValidFixture();
    fixture.config = testConfig({
      targetMin: 1,
      targetMax: 30,
      clipsMin: 1,
      clipsMax: 8,
      maxTotalRatio: 0.5
    });
    fixture.storyboard = {
      version: 1,
      shots: [
        {
          id: "s1",
          order: 0,
          beatId: "b1",
          plannedSeconds: 4,
          narration: "一段",
          visual: {
            type: "original_clip",
            sourceId: "src",
            startSeconds: 0,
            endSeconds: 4,
            evidenceIds: []
          }
        },
        {
          id: "s2",
          order: 1,
          beatId: "b1",
          plannedSeconds: 2,
          narration: "解说。",
          visual: { type: "diagram", diagramType: "timeline", data: {}, evidenceIds: [] }
        }
      ]
    };
    fixture.assets = {
      version: 1,
      missing: [],
      assets: [
        {
          id: "asset_s1",
          shotId: "s1",
          kind: "original_clip",
          path: "assets/clips/s1.mp4",
          sha256: "a".repeat(64),
          durationSeconds: 4,
          provenance: { sourceId: "src", aiGenerated: false }
        },
        {
          id: "asset_s2",
          shotId: "s2",
          kind: "diagram",
          path: "assets/diagrams/s2.json",
          sha256: "b".repeat(64),
          provenance: { aiGenerated: false }
        }
      ]
    };

    const built = buildTimeline(fixture);
    expect(built.timeline.clipStats).toMatchObject({ originalClipSeconds: 4 });
    expect(built.timeline.clipStats.violations).toContainEqual(expect.objectContaining({
      code: "original_clip_ratio_exceeded",
      severity: "error"
    }));

    const tampered = {
      ...built.timeline,
      clipStats: {
        ...built.timeline.clipStats,
        originalClipSeconds: 0,
        totalRatio: 0,
        violations: []
      }
    };
    const report = validatePreRender({
      timeline: tampered,
      script: fixture.script,
      evidence: fixture.evidence,
      assets: fixture.assets,
      voiceTiming: fixture.voiceTiming,
      subtitles: fixture.subtitles,
      config: fixture.config
    });

    expect(report.passed).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "original_clip_ratio_exceeded",
      severity: "error"
    }));
    expect(report.issues).toContainEqual(expect.objectContaining({
      code: "clip_stats_mismatch",
      severity: "error"
    }));
  });
});

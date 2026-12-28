import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  StoryboardSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic
} from "@story-diff/core";
import { initProject, validateProjectStage } from "../packages/cli/src/project-service";
import { validateStageSemantics } from "../packages/cli/src/stage-validators";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import { validateAudioLicenses } from "../packages/core/src/licensing";
import { addAudioAsset, downloadAudio } from "../packages/media/src/audio-assets";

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

async function createProject(prefix: string): Promise<string> {
  const projectDir = await mkdtemp(path.join(tmpdir(), prefix));
  await initProject({
    projectDir,
    workTitle: "测试",
    scope: "episode",
    scopeLabel: "第 1 集"
  });
  return projectDir;
}

async function createVisualCoverage(projectDir: string): Promise<{
  id: string;
  shotId: string;
  kind: "diagram";
  path: string;
  sha256: string;
  provenance: { aiGenerated: false };
}> {
  await writeJsonAtomic(
    path.join(projectDir, "creative/storyboard.json"),
    {
      version: 1,
      shots: [{
        id: "s1",
        order: 0,
        beatId: "b1",
        plannedSeconds: 2,
        narration: "图示",
        visual: {
          type: "diagram",
          diagramType: "timeline",
          data: { points: [1, 2] },
          evidenceIds: []
        }
      }]
    },
    StoryboardSchema
  );
  const relativePath = "assets/diagrams/s1.json";
  const absolutePath = path.join(projectDir, relativePath);
  await mkdir(path.dirname(absolutePath), { recursive: true });
  await writeFile(absolutePath, JSON.stringify({ version: 1, points: [1, 2] }), "utf8");
  return {
    id: "asset_s1",
    shotId: "s1",
    kind: "diagram",
    path: relativePath,
    sha256: await sha256File(absolutePath),
    provenance: { aiGenerated: false }
  };
}

describe("audio licensing", () => {
  it("accepts attributed CC-BY and rejects missing attribution, missing license, and disallowed licenses", () => {
    expect(validateAudioLicenses({ version: 1, assets: [baseAsset], missing: [] }, DEFAULT_CONFIG)).toEqual([]);

    const missingAttribution = validateAudioLicenses({
      version: 1,
      assets: [{
        ...baseAsset,
        provenance: {
          ...baseAsset.provenance,
          license: { ...baseAsset.provenance.license, attributionText: "" }
        }
      }],
      missing: []
    } as never, DEFAULT_CONFIG);
    expect(missingAttribution.some((issue) => issue.code === "missing_attribution")).toBe(true);

    const missingLicense = validateAudioLicenses({
      version: 1,
      assets: [{ ...baseAsset, provenance: { aiGenerated: false } }],
      missing: []
    }, DEFAULT_CONFIG);
    expect(missingLicense.some((issue) => issue.code === "missing_license")).toBe(true);

    const disallowed = validateAudioLicenses({
      version: 1,
      assets: [{
        ...baseAsset,
        provenance: {
          ...baseAsset.provenance,
          license: { ...baseAsset.provenance.license, licenseId: "CC-BY-NC-4.0" }
        }
      }],
      missing: []
    }, DEFAULT_CONFIG);
    expect(disallowed.some((issue) => issue.code === "license_not_allowed")).toBe(true);
  });

  it("downloads bytes through an injected fetch and rejects oversized files without leaving output", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-audio-"));
    const output = path.join(dir, "theme.mp3");
    const fetchImpl = async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    await downloadAudio({ url: "https://example.com/theme.mp3", outputPath: output, fetchImpl });
    expect(await readFile(output)).toEqual(Buffer.from([1, 2, 3]));

    const oversized = path.join(dir, "oversized.mp3");
    await expect(downloadAudio({
      url: "https://example.com/oversized.mp3",
      outputPath: oversized,
      fetchImpl,
      maxBytes: 2
    })).rejects.toThrow(/size limit/);
    await expect(access(oversized)).rejects.toThrow();
  });

  it("restricts audio URLs to http and https before fetching", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-audio-protocol-"));
    let fetchCalled = false;
    const fetchImpl = async () => {
      fetchCalled = true;
      return new Response(new Uint8Array([1]), { status: 200 });
    };
    await expect(downloadAudio({
      url: "file:///tmp/theme.mp3",
      outputPath: path.join(dir, "theme.mp3"),
      fetchImpl
    })).rejects.toThrow(/protocol/i);
    expect(fetchCalled).toBe(false);

    const projectDir = await createProject("story-diff-audio-protocol-");
    await expect(addAudioAsset(projectDir, {
      shotId: "s1",
      url: "ftp://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    })).rejects.toThrow(/protocol/i);
    expect(fetchCalled).toBe(false);
  });

  it("registers a downloaded audio asset and persists its manifest", async () => {
    const projectDir = await createProject("story-diff-add-audio-");
    let fetchedUrl = "";
    const fetchImpl = async (input: RequestInfo | URL) => {
      fetchedUrl = String(input);
      return new Response(new Uint8Array([4, 5, 6]), { status: 200 });
    };

    const manifest = await addAudioAsset(projectDir, {
      shotId: "s1",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    });

    expect(fetchedUrl).toBe("https://example.com/theme.mp3");
    expect(manifest.assets).toHaveLength(1);
    const asset = manifest.assets[0]!;
    expect(asset.path).toBe("assets/audio/s1.mp3");
    expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(asset.provenance.license?.licenseId).toBe("CC-BY-4.0");
    expect(await readFile(path.join(projectDir, asset.path))).toEqual(Buffer.from([4, 5, 6]));
    expect(
      await readJsonFile(path.join(projectDir, "assets/asset-manifest.json"), AssetManifestSchema)
    ).toEqual(manifest);
  });

  it("registers a named background music asset with beat placement", async () => {
    const projectDir = await createProject("story-diff-add-bgm-");
    const fetchImpl = async () =>
      new Response(new Uint8Array([4, 5, 6]), { status: 200 });

    const manifest = await addAudioAsset(projectDir, {
      shotId: null,
      name: "bgm_exile",
      audioPlacement: {
        startBeatId: "b01",
        endBeatId: "b14",
        volume: 0.14,
        fadeInSeconds: 2,
        fadeOutSeconds: 2,
        duckUnderVoice: true,
        mood: "沉重、悬念"
      },
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    });

    expect(manifest.assets).toHaveLength(1);
    expect(manifest.assets[0]).toMatchObject({
      id: "asset_audio_bgm_exile",
      shotId: null,
      path: "assets/audio/bgm_exile.mp3",
      audioPlacement: {
        startBeatId: "b01",
        endBeatId: "b14",
        volume: 0.14,
        fadeInSeconds: 2,
        fadeOutSeconds: 2,
        duckUnderVoice: true,
        mood: "沉重、悬念"
      }
    });
  });

  it("defaults background music volume according to ducking mode", async () => {
    const projectDir = await createProject("story-diff-default-bgm-volume-");
    const fetchImpl = async () =>
      new Response(new Uint8Array([4, 5, 6]), { status: 200 });
    const common = {
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    };

    await addAudioAsset(projectDir, {
      ...common,
      name: "bgm_plain",
      audioPlacement: {
        startBeatId: "b01",
        endBeatId: "b14"
      }
    });
    await addAudioAsset(projectDir, {
      ...common,
      name: "bgm_ducked",
      audioPlacement: {
        startBeatId: "b01",
        endBeatId: "b14",
        duckUnderVoice: true
      }
    });

    const manifest = await readJsonFile(
      path.join(projectDir, "assets/asset-manifest.json"),
      AssetManifestSchema
    );
    expect(manifest.assets.find((item) => item.id === "asset_audio_bgm_plain")
      ?.audioPlacement?.volume).toBe(0.32);
    expect(manifest.assets.find((item) => item.id === "asset_audio_bgm_ducked")
      ?.audioPlacement?.volume).toBe(0.52);
  });

  it("propagates corrupt manifests instead of silently resetting them", async () => {
    const projectDir = await createProject("story-diff-corrupt-manifest-");
    const manifestPath = path.join(projectDir, "assets/asset-manifest.json");
    await mkdir(path.dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, "{not-json", "utf8");
    let fetchCalled = false;
    const fetchImpl = async () => {
      fetchCalled = true;
      return new Response(new Uint8Array([1]), { status: 200 });
    };

    await expect(addAudioAsset(projectDir, {
      shotId: "s1",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    })).rejects.toThrow();
    expect(fetchCalled).toBe(false);
    expect(await readFile(manifestPath, "utf8")).toBe("{not-json");
  });

  it("refuses network downloads when allowNetwork is false and rejects path escapes", async () => {
    const projectDir = await createProject("story-diff-network-guard-");
    const configPath = path.join(projectDir, "config.effective.json");
    const config = await readJsonFile(configPath, EffectiveConfigSchema);
    config.research.allowNetwork = false;
    await writeJsonAtomic(configPath, config, EffectiveConfigSchema);
    let fetchCalled = false;
    const fetchImpl = async () => {
      fetchCalled = true;
      return new Response(new Uint8Array([1]), { status: 200 });
    };

    await expect(addAudioAsset(projectDir, {
      shotId: "s1",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    })).rejects.toThrow(/allowNetwork|network/i);
    expect(fetchCalled).toBe(false);

    const relaxedConfig = structuredClone(config);
    relaxedConfig.research.allowNetwork = true;
    await writeJsonAtomic(configPath, relaxedConfig, EffectiveConfigSchema);

    await expect(addAudioAsset(projectDir, {
      shotId: "../escape",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl
    })).rejects.toThrow(/shotId|path|inside/i);

    await expect(addAudioAsset(projectDir, {
      shotId: "s1",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "../../escape",
      fetchImpl
    })).rejects.toThrow(/extension|path|inside/i);
    expect(fetchCalled).toBe(false);
  });

  it("rejects missing assets and disallowed licenses through assets stage validation", async () => {
    const projectDir = await createProject("story-diff-assets-stage-");
    const manifestPath = path.join(projectDir, "assets/asset-manifest.json");
    const visualAsset = await createVisualCoverage(projectDir);

    await writeJsonAtomic(manifestPath, {
      version: 1,
      assets: [],
      missing: [{ shotId: "s1", reason: "缺少画面" }]
    }, AssetManifestSchema);
    await expect(validateProjectStage(projectDir, "assets")).rejects.toThrow(/missing_asset/);

    const audioPath = path.join(projectDir, baseAsset.path);
    await mkdir(path.dirname(audioPath), { recursive: true });
    await writeFile(audioPath, "audio", "utf8");
    await writeJsonAtomic(manifestPath, {
      version: 1,
      assets: [
        visualAsset,
        {
          ...baseAsset,
          sha256: await sha256File(audioPath),
          provenance: {
            ...baseAsset.provenance,
            license: { ...baseAsset.provenance.license, licenseId: "CC-BY-NC-4.0" }
          }
        }
      ],
      missing: []
    }, AssetManifestSchema);
    await expect(validateProjectStage(projectDir, "assets")).rejects.toThrow(/license_not_allowed/);
  });

  it("records a warning gap on failed audio downloads and clears it after a successful retry", async () => {
    const projectDir = await createProject("story-diff-audio-warning-");
    const manifestPath = path.join(projectDir, "assets/asset-manifest.json");
    const visualAsset = await createVisualCoverage(projectDir);
    await writeJsonAtomic(manifestPath, {
      version: 1,
      assets: [visualAsset],
      missing: []
    }, AssetManifestSchema);

    const failingFetch = async () => new Response("unavailable", { status: 503 });
    await expect(addAudioAsset(projectDir, {
      shotId: "s1",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl: failingFetch
    })).rejects.toThrow(/recorded warning gap/);

    const failedManifest = await readJsonFile(manifestPath, AssetManifestSchema);
    expect(failedManifest.assets).toEqual([visualAsset]);
    expect(failedManifest.missing).toEqual([{
      shotId: "s1",
      reason: "音频下载失败: Audio download failed: 503",
      severity: "warning"
    }]);
    const issues = await validateStageSemantics(projectDir, "assets", failedManifest);
    expect(issues).toEqual([
      expect.objectContaining({ code: "missing_audio", severity: "warning" })
    ]);
    await expect(validateProjectStage(projectDir, "assets")).resolves.toBeDefined();

    const successFetch = async () => new Response(new Uint8Array([4, 5, 6]), { status: 200 });
    const manifest = await addAudioAsset(projectDir, {
      shotId: "s1",
      url: "https://example.com/theme.mp3",
      title: "Theme",
      author: "Author",
      licenseId: "CC-BY-4.0",
      attributionText: "Theme by Author, CC BY 4.0",
      extension: "mp3",
      fetchImpl: successFetch
    });
    expect(manifest.missing).toEqual([]);
    expect(manifest.assets.some(
      (asset) => asset.kind === "audio" && asset.shotId === "s1"
    )).toBe(true);
    expect(
      (await readJsonFile(manifestPath, AssetManifestSchema)).missing
    ).toEqual([]);
  });
});

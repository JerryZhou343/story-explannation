import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  CoverMetaSchema,
  CoverSpecSchema,
  EffectiveConfigSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type EffectiveConfig
} from "@story-diff/core";
import { DEFAULT_CONFIG } from "../packages/core/src/config";
import {
  generateCover,
  validateCoverArtifact
} from "../packages/media/src/cover";

const COVER_SIZE = 256;

async function patternedPng(width = COVER_SIZE, height = COVER_SIZE): Promise<Buffer> {
  const channels = 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        raw[(y * width + x) * channels + channel] =
          (x * 19 + y * 31 + channel * 67 + ((x * y) % 43)) % 256;
      }
    }
  }
  return sharp(raw, {
    raw: { width, height, channels }
  }).png().toBuffer();
}

async function solidPng(width = COVER_SIZE, height = COVER_SIZE): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 20, g: 30, b: 40 }
    }
  }).png().toBuffer();
}

function coverConfig(workflow: "text2image" | "edit_plus" = "text2image"): EffectiveConfig {
  const config = structuredClone(DEFAULT_CONFIG);
  config.cover = {
    ...config.cover,
    width: COVER_SIZE,
    height: COVER_SIZE,
    comfyuiUrl: "http://comfy.test",
    workflow,
    timeoutSeconds: 2
  };
  return config;
}

async function createCoverProject(): Promise<string> {
  const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-cover-"));
  await mkdir(path.join(projectDir, "creative"), { recursive: true });
  await writeJsonAtomic(
    path.join(projectDir, "config.effective.json"),
    coverConfig(),
    EffectiveConfigSchema
  );
  await writeJsonAtomic(
    path.join(projectDir, "creative/cover.json"),
    {
      version: 1,
      title: "测试封面",
      prompt: "电影感动画解说封面，中文标题清晰",
      negativePrompt: "水印，多余文字"
    },
    CoverSpecSchema
  );
  return projectDir;
}

describe("local cover generation", () => {
  it("runs the ComfyUI HTTP workflow and validates the resulting cover", async () => {
    const projectDir = await createCoverProject();
    const generatedPng = await patternedPng();
    const submittedWorkflows: Array<Record<string, { class_type: string }>> = [];
    const calls: string[] = [];
    let uploadedImages = 0;

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      calls.push(`${url.pathname}${url.search}`);
      if (url.pathname === "/upload/image") {
        uploadedImages += 1;
        return new Response(
          JSON.stringify({ name: "input.png", subfolder: "", type: "input" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.pathname === "/prompt") {
        const payload = JSON.parse(String(init?.body)) as {
          prompt: Record<string, { class_type: string }>;
        };
        submittedWorkflows.push(payload.prompt);
        return new Response(
          JSON.stringify({ prompt_id: "job-cover-1" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.pathname === "/history/job-cover-1") {
        return new Response(
          JSON.stringify({
            "job-cover-1": {
              outputs: {
                "9": {
                  images: [{
                    filename: "cover.png",
                    subfolder: "",
                    type: "output"
                  }]
                }
              }
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.pathname === "/view") {
        return new Response(new Uint8Array(generatedPng), {
          status: 200,
          headers: { "content-type": "image/png" }
        });
      }
      return new Response("not found", { status: 404 });
    };

    const meta = await generateCover({
      projectDir,
      fetchImpl,
      sleep: async () => undefined
    });

    expect(meta).toMatchObject({
      provider: "comfyui",
      workflow: "text2image",
      model: DEFAULT_CONFIG.cover.unetName,
      jobId: "job-cover-1",
      width: COVER_SIZE,
      height: COVER_SIZE
    });
    expect(meta.sha256).toBe(
      await sha256File(path.join(projectDir, "render/cover.png"))
    );
    expect(submittedWorkflows[0]?.["6"]?.class_type).toBe("EmptySD3LatentImage");
    expect(submittedWorkflows[0]?.["10"]).toBeUndefined();
    await expect(validateCoverArtifact(projectDir)).resolves.toEqual([]);
    expect(uploadedImages).toBe(0);
    expect(calls).toContain("/prompt");
    expect(calls).toContain("/history/job-cover-1");
    expect(calls.some((value) => value.startsWith("/view?"))).toBe(true);

    const editConfig = coverConfig("edit_plus");
    await writeJsonAtomic(
      path.join(projectDir, "config.effective.json"),
      editConfig,
      EffectiveConfigSchema
    );
    const inputPath = path.join(projectDir, "sources/cover-input.png");
    await mkdir(path.dirname(inputPath), { recursive: true });
    await writeFile(inputPath, await patternedPng(320, 180));
    await writeJsonAtomic(
      path.join(projectDir, "creative/cover.json"),
      {
        version: 1,
        prompt: "在参考图基础上生成解说封面",
        inputImage: "sources/cover-input.png"
      },
      CoverSpecSchema
    );

    const editMeta = await generateCover({
      projectDir,
      fetchImpl,
      sleep: async () => undefined
    });
    expect(uploadedImages).toBe(1);
    expect(submittedWorkflows[1]?.["10"]?.class_type).toBe("LoadImage");
    expect(submittedWorkflows[1]?.["7"]?.class_type).toBe("KSampler");
    expect(editMeta).toMatchObject({
      provider: "comfyui",
      workflow: "edit_plus",
      sourceImage: inputPath
    });
  });

  it("imports images, rejects uniform placeholders, and disables Remotion fallback by default", async () => {
    const projectDir = await createCoverProject();
    const inputPath = path.join(projectDir, "sources/solid.png");
    await mkdir(path.dirname(inputPath), { recursive: true });
    await writeFile(inputPath, await solidPng());

    const meta = await generateCover({ projectDir, inputPath });
    expect(meta).toMatchObject({
      provider: "import",
      workflow: "import",
      width: COVER_SIZE,
      height: COVER_SIZE
    });
    expect(await readJsonFile(
      path.join(projectDir, "render/cover.meta.json"),
      CoverMetaSchema
    )).toEqual(meta);
    expect((await readFile(path.join(projectDir, "render/cover.png"))).length)
      .toBeGreaterThan(0);
    expect((await validateCoverArtifact(projectDir)).map((issue) => issue.code))
      .toContain("cover_too_uniform");

    await expect(generateCover({
      projectDir,
      provider: "remotion",
      runner: async () => ({ stdout: "", stderr: "" })
    })).rejects.toThrow(/fallback is disabled/i);

    await writeJsonAtomic(
      path.join(projectDir, "config.effective.json"),
      coverConfig("edit_plus"),
      EffectiveConfigSchema
    );
    await writeJsonAtomic(
      path.join(projectDir, "creative/cover.json"),
      { version: 1, prompt: "缺少参考图的编辑封面" },
      CoverSpecSchema
    );
    await expect(generateCover({
      projectDir,
      fetchImpl: async () => {
        throw new Error("should not call ComfyUI");
      }
    })).rejects.toThrow(/requires creative\/cover\.json inputImage/i);
  });
});

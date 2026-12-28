import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  CoverMetaSchema,
  CoverSpecSchema,
  EffectiveConfigSchema,
  ReleaseMetadataSchema,
  readJsonFile,
  sha256File,
  writeJsonAtomic,
  type CoverMeta,
  type CoverSpec,
  type EffectiveConfig,
  type QaIssue
} from "@story-diff/core";
import { prepareRenderProps, renderCover, type RenderRunner } from "./remotion";

export type CoverProvider = "comfyui" | "import" | "remotion";

export type GenerateCoverInput = {
  projectDir: string;
  inputPath?: string;
  provider?: CoverProvider;
  runner?: RenderRunner;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
};

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function joinUrl(baseUrl: string, suffix: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${suffix.replace(/^\/+/, "")}`;
}

async function writeBinaryAtomic(filePath: string, bytes: Uint8Array): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, bytes);
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

async function readCoverSpec(root: string): Promise<CoverSpec> {
  try {
    return await readJsonFile(path.join(root, "creative/cover.json"), CoverSpecSchema);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }

  let title = "动画 · 漫画 · 小说 差异解说";
  try {
    const release = await readJsonFile(
      path.join(root, "creative/release.json"),
      ReleaseMetadataSchema
    );
    title = release.titles[0] ?? title;
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  return CoverSpecSchema.parse({
    version: 1,
    title,
    prompt: `高质量动画解说视频封面，主题是“${title}”，电影级构图，中文标题清晰醒目，16:9，人物表情有戏剧张力，留出标题安全区，不使用水印、错误文字或多余角色`
  });
}

function buildComfyWorkflow(input: {
  config: EffectiveConfig;
  spec: CoverSpec;
  inputImageName?: string;
}): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  const cover = input.config.cover;
  const seed = input.spec.seed ?? cover.seed;
  const steps = input.spec.steps ?? cover.steps;
  const cfg = input.spec.cfg ?? cover.cfg;
  const negativePrompt = input.spec.negativePrompt ?? "";
  const edit = cover.workflow === "edit_plus" && input.inputImageName !== undefined;

  const workflow: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {
    "1": {
      class_type: "UNETLoader",
      inputs: {
        unet_name: cover.unetName,
        weight_dtype: "default"
      }
    },
    "2": {
      class_type: "CLIPLoader",
      inputs: {
        clip_name: cover.clipName,
        type: "qwen_image"
      }
    },
    "3": {
      class_type: "VAELoader",
      inputs: {
        vae_name: cover.vaeName
      }
    },
    "4": {
      class_type: "CLIPTextEncode",
      inputs: {
        text: input.spec.prompt,
        clip: ["2", 0]
      }
    },
    "5": {
      class_type: "CLIPTextEncode",
      inputs: {
        text: negativePrompt,
        clip: ["2", 0]
      }
    },
    "6": {
      class_type: "EmptySD3LatentImage",
      inputs: {
        width: cover.width,
        height: cover.height,
        batch_size: 1
      }
    }
  };

  if (edit) {
    workflow["10"] = {
      class_type: "LoadImage",
      inputs: { image: input.inputImageName }
    };
    workflow["11"] = {
      class_type: "VAEEncode",
      inputs: {
        pixels: ["10", 0],
        vae: ["3", 0]
      }
    };
  }

  workflow["7"] = {
    class_type: "KSampler",
    inputs: {
      model: ["1", 0],
      positive: ["4", 0],
      negative: ["5", 0],
      latent_image: edit ? ["11", 0] : ["6", 0],
      seed,
      steps,
      cfg,
      sampler_name: cover.samplerName,
      scheduler: cover.scheduler,
      denoise: edit ? 0.55 : 1
    }
  };
  workflow["8"] = {
    class_type: "VAEDecode",
    inputs: {
      samples: ["7", 0],
      vae: ["3", 0]
    }
  };
  workflow["9"] = {
    class_type: "SaveImage",
    inputs: {
      images: ["8", 0],
      filename_prefix: "story_diff_cover"
    }
  };
  return workflow;
}

async function uploadComfyImage(input: {
  baseUrl: string;
  filePath: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const bytes = await readFile(input.filePath);
  const form = new FormData();
  form.append(
    "image",
    new Blob([bytes], { type: "application/octet-stream" }),
    path.basename(input.filePath)
  );
  form.append("overwrite", "true");
  const response = await input.fetchImpl(joinUrl(input.baseUrl, "/upload/image"), {
    method: "POST",
    body: form
  });
  if (!response.ok) {
    throw new Error(`ComfyUI image upload failed: ${response.status}`);
  }
  const payload = await response.json() as { name?: unknown; subfolder?: unknown };
  if (typeof payload.name !== "string" || payload.name.length === 0) {
    throw new Error("ComfyUI image upload returned no filename");
  }
  return typeof payload.subfolder === "string" && payload.subfolder.length > 0
    ? `${payload.subfolder}/${payload.name}`
    : payload.name;
}

async function generateWithComfyUi(input: {
  root: string;
  config: EffectiveConfig;
  spec: CoverSpec;
  inputImagePath?: string;
  fetchImpl: typeof fetch;
  sleep: (milliseconds: number) => Promise<void>;
}): Promise<{ bytes: Uint8Array; jobId: string }> {
  const baseUrl = input.config.cover.comfyuiUrl;
  const inputImageName = input.inputImagePath
    ? await uploadComfyImage({
        baseUrl,
        filePath: input.inputImagePath,
        fetchImpl: input.fetchImpl
      })
    : undefined;
  const workflow = buildComfyWorkflow({
    config: input.config,
    spec: input.spec,
    inputImageName
  });
  const submitResponse = await input.fetchImpl(joinUrl(baseUrl, "/prompt"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: workflow,
      client_id: `story-diff-${randomUUID()}`
    })
  });
  if (!submitResponse.ok) {
    throw new Error(`ComfyUI prompt submission failed: ${submitResponse.status}`);
  }
  const submitted = await submitResponse.json() as { prompt_id?: unknown };
  if (typeof submitted.prompt_id !== "string" || submitted.prompt_id.length === 0) {
    throw new Error("ComfyUI did not return prompt_id");
  }

  const deadline = Date.now() + input.config.cover.timeoutSeconds * 1000;
  let imageReference: { filename: string; subfolder: string; type: string } | null = null;
  while (Date.now() <= deadline) {
    const historyResponse = await input.fetchImpl(
      joinUrl(baseUrl, `/history/${encodeURIComponent(submitted.prompt_id)}`)
    );
    if (historyResponse.ok) {
      const history = await historyResponse.json() as Record<string, {
        outputs?: Record<string, {
          images?: Array<{ filename?: unknown; subfolder?: unknown; type?: unknown }>;
        }>;
      }>;
      const job = history[submitted.prompt_id];
      if (job?.outputs) {
        for (const output of Object.values(job.outputs)) {
          const image = output.images?.[0];
          if (
            image &&
            typeof image.filename === "string"
          ) {
            imageReference = {
              filename: image.filename,
              subfolder: typeof image.subfolder === "string" ? image.subfolder : "",
              type: typeof image.type === "string" ? image.type : "output"
            };
            break;
          }
        }
      }
      if (imageReference) break;
    }
    await input.sleep(500);
  }
  if (!imageReference) {
    throw new Error(`ComfyUI job ${submitted.prompt_id} timed out before producing an image`);
  }

  const query = new URLSearchParams({
    filename: imageReference.filename,
    subfolder: imageReference.subfolder,
    type: imageReference.type
  });
  const imageResponse = await input.fetchImpl(
    `${joinUrl(baseUrl, "/view")}?${query.toString()}`
  );
  if (!imageResponse.ok) {
    throw new Error(`ComfyUI image download failed: ${imageResponse.status}`);
  }
  const bytes = new Uint8Array(await imageResponse.arrayBuffer());
  if (bytes.length === 0) {
    throw new Error("ComfyUI returned an empty cover image");
  }
  return { bytes, jobId: submitted.prompt_id };
}

async function writeCoverMeta(
  root: string,
  meta: CoverMeta
): Promise<CoverMeta> {
  return writeJsonAtomic(
    path.join(root, "render/cover.meta.json"),
    meta,
    CoverMetaSchema
  );
}

export async function generateCover(
  input: GenerateCoverInput
): Promise<CoverMeta> {
  const root = path.resolve(input.projectDir);
  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  const spec = await readCoverSpec(root);
  const outputPath = path.join(root, "render/cover.png");
  const provider = input.inputPath ? "import" : input.provider ?? config.cover.provider;
  const generatedAt = new Date().toISOString();

  if (provider === "import") {
    if (!input.inputPath) {
      throw new Error("Cover import requires an input image path");
    }
    const inputPath = path.resolve(input.inputPath);
    const info = await stat(inputPath).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`Cover input image not found: ${inputPath}`);
    }
    await mkdir(path.dirname(outputPath), { recursive: true });
    const tempPath = `${outputPath}.${randomUUID()}.tmp`;
    await sharp(inputPath)
      .rotate()
      .resize(config.cover.width, config.cover.height, { fit: "cover", position: "attention" })
      .png()
      .toFile(tempPath);
    await rename(tempPath, outputPath);
    const meta = CoverMetaSchema.parse({
      version: 1,
      provider: "import",
      workflow: "import",
      model: "import",
      prompt: spec.prompt,
      negativePrompt: spec.negativePrompt ?? null,
      seed: null,
      steps: null,
      cfg: null,
      samplerName: null,
      scheduler: null,
      jobId: null,
      width: config.cover.width,
      height: config.cover.height,
      sha256: await sha256File(outputPath),
      generatedAt,
      sourceImage: inputPath
    });
    return writeCoverMeta(root, meta);
  }

  if (provider === "remotion") {
    if (!config.cover.allowRemotionFallback) {
      throw new Error(
        "Remotion cover fallback is disabled; set cover.allowRemotionFallback=true to allow it"
      );
    }
    await prepareRenderProps(root);
    await renderCover({ projectDir: root, runner: input.runner });
    const meta = CoverMetaSchema.parse({
      version: 1,
      provider: "remotion",
      workflow: "remotion",
      model: "remotion",
      prompt: spec.prompt,
      negativePrompt: spec.negativePrompt ?? null,
      seed: null,
      steps: null,
      cfg: null,
      samplerName: null,
      scheduler: null,
      jobId: null,
      width: config.cover.width,
      height: config.cover.height,
      sha256: await sha256File(outputPath),
      generatedAt,
      sourceImage: null
    });
    return writeCoverMeta(root, meta);
  }

  let inputImagePath: string | undefined;
  if (config.cover.workflow === "edit_plus") {
    if (!spec.inputImage) {
      throw new Error(
        "ComfyUI edit_plus workflow requires creative/cover.json inputImage"
      );
    }
    inputImagePath = path.resolve(root, spec.inputImage);
    const info = await stat(inputImagePath).catch(() => null);
    if (!info?.isFile()) {
      throw new Error(`Cover edit source image not found: ${inputImagePath}`);
    }
  }
  const generated = await generateWithComfyUi({
    root,
    config,
    spec,
    inputImagePath,
    fetchImpl: input.fetchImpl ?? fetch,
    sleep: input.sleep ?? defaultSleep
  });
  await writeBinaryAtomic(outputPath, generated.bytes);
  const resizedTemp = `${outputPath}.${randomUUID()}.resized.png`;
  try {
    await sharp(outputPath)
      .resize(config.cover.width, config.cover.height, { fit: "cover" })
      .png()
      .toFile(resizedTemp);
    await rename(resizedTemp, outputPath);
  } catch (error) {
    await rm(resizedTemp, { force: true });
    throw error;
  }
  const meta = CoverMetaSchema.parse({
    version: 1,
    provider: "comfyui",
    workflow: config.cover.workflow,
    model: config.cover.unetName,
    prompt: spec.prompt,
    negativePrompt: spec.negativePrompt ?? null,
    seed: spec.seed ?? config.cover.seed,
    steps: spec.steps ?? config.cover.steps,
    cfg: spec.cfg ?? config.cover.cfg,
    samplerName: config.cover.samplerName,
    scheduler: config.cover.scheduler,
    jobId: generated.jobId,
    width: config.cover.width,
    height: config.cover.height,
    sha256: await sha256File(outputPath),
    generatedAt,
    sourceImage: inputImagePath ?? null
  });
  return writeCoverMeta(root, meta);
}

export async function validateCoverArtifact(
  projectDir: string,
  artifactPath = "render/cover.png"
): Promise<QaIssue[]> {
  const root = path.resolve(projectDir);
  const imagePath = path.resolve(root, artifactPath);
  const relative = path.relative(root, imagePath);
  if (
    relative.length === 0 ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    return [{
      code: "cover_path_outside_project",
      severity: "error",
      message: `封面路径超出项目目录: ${artifactPath}`,
      stage: "cover"
    }];
  }

  const config = await readJsonFile(
    path.join(root, "config.effective.json"),
    EffectiveConfigSchema
  );
  const issues: QaIssue[] = [];
  const pushIssue = (code: string, message: string) => {
    issues.push({ code, severity: "error", message, stage: "cover" });
  };
  const fileInfo = await stat(imagePath).catch(() => null);
  if (!fileInfo?.isFile() || fileInfo.size === 0) {
    pushIssue("cover_file_missing", `封面文件不存在或为空: ${artifactPath}`);
    return issues;
  }

  const metaPath = path.join(path.dirname(imagePath), "cover.meta.json");
  try {
    const meta = await readJsonFile(metaPath, CoverMetaSchema);
    if (
      meta.width !== config.cover.width ||
      meta.height !== config.cover.height
    ) {
      pushIssue(
        "cover_metadata_dimension_mismatch",
        `封面元数据尺寸 ${meta.width}x${meta.height} 不符合配置 ${config.cover.width}x${config.cover.height}`
      );
    }
    const actualSha256 = await sha256File(imagePath);
    if (meta.sha256 !== actualSha256) {
      pushIssue(
        "cover_metadata_hash_mismatch",
        "封面元数据中的 SHA-256 与图片文件不一致"
      );
    }
  } catch {
    pushIssue(
      "cover_metadata_invalid",
      "缺少或无法解析 render/cover.meta.json"
    );
  }

  try {
    const metadata = await sharp(imagePath).metadata();
    if (
      metadata.width !== config.cover.width ||
      metadata.height !== config.cover.height
    ) {
      pushIssue(
        "cover_dimension_mismatch",
        `封面尺寸 ${metadata.width ?? "?"}x${metadata.height ?? "?"} 不符合配置 ${config.cover.width}x${config.cover.height}`
      );
    }
    const stats = await sharp(imagePath).stats();
    const entropy = (stats as unknown as { entropy?: number }).entropy ?? 0;
    const maxChannelStdev = Math.max(
      0,
      ...stats.channels.map((channel) => channel.stdev ?? 0)
    );
    if (entropy < 1 || maxChannelStdev < 8) {
      pushIssue(
        "cover_too_uniform",
        `封面信息量过低（entropy=${entropy.toFixed(2)}, stdev=${maxChannelStdev.toFixed(2)}），疑似纯色或占位图`
      );
    }
  } catch (error) {
    pushIssue(
      "cover_unreadable",
      `封面图片无法读取: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return issues;
}

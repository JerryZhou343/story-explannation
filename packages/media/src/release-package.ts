import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import { zipSync } from "fflate";
import { z } from "zod";
import {
  AssetManifestSchema,
  CoverMetaSchema,
  EvidenceStoreSchema,
  LicenseReportSchema,
  QaReportSchema,
  ReleaseMetadataSchema,
  SourceManifestSchema,
  TimelineSchema,
  readJsonFile,
  writeJsonAtomic,
  type AssetManifest,
  type EvidenceStore,
  type LicenseReport,
  type SourceManifest,
  type Timeline
} from "@story-diff/core";
import { validateQaSummaryBindings } from "./postrender-qa";

export const ReleaseTagsSchema = z.array(z.string().min(1));

function assetAttribution(
  asset: AssetManifest["assets"][number]
): string | null {
  const license = asset.provenance.license;
  if (!license) return null;
  return asset.provenance.attribution ?? license.attributionText;
}

async function writeTextAtomic(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

async function writeBinaryAtomic(
  filePath: string,
  content: Uint8Array
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, content);
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

async function copyFileAtomic(
  sourcePath: string,
  destinationPath: string
): Promise<void> {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.${randomUUID()}.tmp`;
  try {
    await copyFile(sourcePath, tempPath);
    await rename(tempPath, destinationPath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const remaining = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
}

export function buildChapters(
  timeline: Pick<Timeline, "shots">,
  fallbackTitle: string
): string {
  const chapters = [...timeline.shots]
    .sort((left, right) => left.startSeconds - right.startSeconds)
    .flatMap((shot) => shot.visual.type === "chapter_card"
      ? [`- ${clock(shot.startSeconds)} ${shot.visual.title}`]
      : []);
  if (chapters.length === 0 || !chapters[0]!.startsWith("- 00:00")) {
    chapters.unshift(`- 00:00 ${fallbackTitle}`);
  }
  return `${chapters.join("\n")}\n`;
}

export function buildPlatformDescription(input: {
  description: string;
  attributionLines: string[];
  fullSeasonSpoiler?: boolean;
}): string {
  const blocks = [input.description.trim()];
  if (input.attributionLines.length > 0) {
    blocks.push(
      `素材署名：\n${input.attributionLines.map((line) => `- ${line}`).join("\n")}`
    );
  }
  if (input.fullSeasonSpoiler !== false) {
    blocks.push(
      "全季剧透提示：本期解说涉及整季或相关篇章的核心剧情与结局，建议看完原作后再观看。"
    );
  }
  blocks.push(
    "发布说明：本视频仅生成本地发布素材，不会自动上传到哔哩哔哩或任何其他平台，请人工预览确认后发布。"
  );
  return `${blocks.filter(Boolean).join("\n\n")}\n`;
}

function locatorDetail(
  locator: EvidenceStore["items"][number]["locators"][number]
): string {
  const parts: string[] = [];
  if (locator.type === "time") {
    parts.push(`${locator.startSeconds ?? 0}–${locator.endSeconds ?? 0}s`);
  } else if (locator.type === "page") {
    parts.push(`p.${locator.page ?? "?"}`);
  } else if (locator.type === "chapter" && locator.chapter) {
    parts.push(locator.chapter);
  } else if (locator.type === "url" && locator.url) {
    parts.push(locator.url);
  }
  if (locator.quote) parts.push(`“${locator.quote}”`);
  return parts.join(" ");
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
      const detail = locatorDetail(locator);
      lines.push(
        `- 来源：${source?.relativePath ?? locator.url ?? locator.sourceId}${detail ? `（${detail}）` : ""}`
      );
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

async function requireFile(filePath: string, label: string): Promise<void> {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) {
    throw new Error(`Release blocked: missing ${label}: ${filePath}`);
  }
}

export async function buildReleasePackage(projectDir: string): Promise<void> {
  const root = path.resolve(projectDir);
  const qa = await readJsonFile(path.join(root, "reports/qa-report.json"), QaReportSchema);
  if (qa.phase !== "postrender") {
    throw new Error("Release blocked: QA report is not post-render QA");
  }
  if (!qa.passed || qa.issues.some((issue) => issue.severity === "error")) {
    throw new Error("Release blocked: post-render QA did not pass");
  }

  const renderVideoPath = path.join(root, "render/final.mp4");
  const renderCoverPath = path.join(root, "render/cover.png");
  const renderTimelinePath = path.join(root, "render/timeline.json");
  const renderPropsPath = path.join(root, "render/props.json");
  const renderCoverMetaPath = path.join(root, "render/cover.meta.json");
  await requireFile(renderVideoPath, "final video");
  await requireFile(renderCoverPath, "cover image");
  await requireFile(renderCoverMetaPath, "cover metadata");
  const coverMeta = await readJsonFile(renderCoverMetaPath, CoverMetaSchema);

  const bindingIssues = await validateQaSummaryBindings({
    qa,
    stage: "render",
    bindings: [
      {
        label: "render/final.mp4",
        filePath: renderVideoPath,
        sha256Metric: "videoSha256",
        bytesMetric: "videoBytes",
        requiresSummary: true
      },
      {
        label: "render/cover.png",
        filePath: renderCoverPath,
        sha256Metric: "coverSha256",
        bytesMetric: "coverBytes",
        requiresSummary: true
      },
      {
        label: "render/timeline.json",
        filePath: renderTimelinePath,
        sha256Metric: "timelineSha256",
        requiresSummary: false
      },
      {
        label: "render/props.json",
        filePath: renderPropsPath,
        sha256Metric: "propsSha256",
        requiresSummary: false
      }
    ]
  });
  if (bindingIssues.length > 0) {
    throw new Error(
      `Release blocked: ${bindingIssues.map((issue) => `${issue.code}: ${issue.message}`).join("; ")}`
    );
  }

  const metadata = await readJsonFile(
    path.join(root, "creative/release.json"),
    ReleaseMetadataSchema
  );
  const timeline = await readJsonFile(
    renderTimelinePath,
    TimelineSchema
  );
  const evidence = await readJsonFile(
    path.join(root, "analysis/evidence.json"),
    EvidenceStoreSchema
  );
  const sources = await readJsonFile(
    path.join(root, "sources/source-manifest.json"),
    SourceManifestSchema
  );
  const assets = await readJsonFile(
    path.join(root, "assets/asset-manifest.json"),
    AssetManifestSchema
  );

  await Promise.all([
    mkdir(path.join(root, "release/video"), { recursive: true }),
    mkdir(path.join(root, "release/cover"), { recursive: true }),
    mkdir(path.join(root, "release/metadata"), { recursive: true }),
    mkdir(path.join(root, "release/metadata/bilibili"), { recursive: true }),
    mkdir(path.join(root, "release/sources"), { recursive: true }),
    mkdir(path.join(root, "release/qa"), { recursive: true })
  ]);

  await copyFileAtomic(
    renderVideoPath,
    path.join(root, "release/video/final.mp4")
  );
  await copyFileAtomic(
    renderCoverPath,
    path.join(root, "release/cover/cover.png")
  );
  await copyFileAtomic(
    renderCoverMetaPath,
    path.join(root, "release/cover/cover.meta.json")
  );
  await copyFileAtomic(
    path.join(root, "reports/qa-report.json"),
    path.join(root, "release/qa/qa-report.json")
  );

  const attributionLines = [...new Set(
    assets.assets
      .map(assetAttribution)
      .filter((value): value is string => Boolean(value))
  )];
  const description = attributionLines.length > 0
    ? `${metadata.description}\n\n素材署名：\n${attributionLines.map((line) => `- ${line}`).join("\n")}`
    : metadata.description;
  const bilibiliMetadata = metadata.platforms?.bilibili ?? {};
  const bilibiliTitle = bilibiliMetadata.title ?? metadata.titles[0]!;
  const bilibiliDescription = buildPlatformDescription({
    description: bilibiliMetadata.description ?? metadata.description,
    attributionLines
  });
  const bilibiliTags = bilibiliMetadata.tags ?? metadata.tags;
  const chapters = buildChapters(timeline, metadata.titles[0]!);

  await writeTextAtomic(
    path.join(root, "release/metadata/titles.md"),
    `${metadata.titles.map((title) => `- ${title}`).join("\n")}\n`
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/description.md"),
    `${description}\n`
  );
  await writeJsonAtomic(
    path.join(root, "release/metadata/tags.json"),
    metadata.tags,
    ReleaseTagsSchema
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/chapters.md"),
    chapters
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/bilibili/title.txt"),
    `${bilibiliTitle}\n`
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/bilibili/description.md"),
    bilibiliDescription
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/bilibili/tags.txt"),
    `${bilibiliTags.join("\n")}\n`
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/bilibili/chapters.md"),
    chapters
  );
  await writeTextAtomic(
    path.join(root, "release/metadata/bilibili/upload-checklist.md"),
    [
      "# 哔哩哔哩人工上传清单",
      "",
      `- [ ] 标题：${bilibiliTitle}`,
      "- [ ] 上传成片：`release/video/final.mp4`",
      "- [ ] 上传封面：`release/cover/cover.png`（已按 16:9 校验）",
      "- [ ] 上传字幕：`release/subtitles/final.srt` 或 `final.ass`",
      "- [ ] 核对简介、章节时间点与话题标签",
      "- [ ] 确认 BGM / CC-BY 4.0 署名完整保留",
      "- [ ] 人工选择分区、原创/转载声明和发布范围",
      "- [ ] 本流程不会自动上传到哔哩哔哩，提交前请再次预览成片与封面",
      ""
    ].join("\n")
  );
  await writeTextAtomic(
    path.join(root, "release/sources/sources.md"),
    buildSourceAppendix(evidence, sources)
  );

  const licenseReport: LicenseReport = {
    version: 1,
    assets: assets.assets.flatMap((asset) => {
      const license = asset.provenance.license;
      if (!license) return [];
      return [{
        id: asset.id,
        license,
        attribution: assetAttribution(asset)
      }];
    })
  };
  await writeJsonAtomic(
    path.join(root, "release/sources/license-report.json"),
    licenseReport,
    LicenseReportSchema
  );

  const files = (await fg([
    "project.json",
    "state.json",
    "config.effective.json",
    "sources/source-manifest.json",
    "research/**/*.json",
    "analysis/**/*.json",
    "creative/**/*",
    "assets/asset-manifest.json",
    "render/timeline.json",
    "render/props.json",
    "render/cover.meta.json",
    "reports/**/*.json",
    "release/metadata/**/*",
    "release/sources/**/*",
    "release/subtitles/**/*"
  ], { cwd: root, onlyFiles: true })).sort();

  const zipEntries: Record<string, Uint8Array> = {};
  for (const file of files) {
    zipEntries[file] = new Uint8Array(await readFile(path.join(root, file)));
  }
  await writeBinaryAtomic(
    path.join(root, "release/project-snapshot.zip"),
    zipSync(zipEntries)
  );
}

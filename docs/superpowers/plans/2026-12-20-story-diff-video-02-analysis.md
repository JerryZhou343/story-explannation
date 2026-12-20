# Story Diff Video Intake and Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将用户提供的视频、字幕、漫画、小说和参考材料登记并索引，建立可追溯的证据库和差异矩阵。

**Architecture:** `@story-diff/media` 负责文件扫描、FFmpeg、字幕、漫画和小说解析；`@story-diff/core` 负责证据与差异矩阵的语义校验；CLI 将解析结果写入 `analysis/source-index/` 和阶段 Artifact。缺少某一版素材时，矩阵明确降级为两版或局部对照。

**Tech Stack:** Node.js 22、TypeScript、FFmpeg/ffprobe、fast-glob、fflate、sharp、pdf-to-img、iconv-lite、jschardet、fast-xml-parser、cheerio。

**Spec:** `docs/superpowers/specs/2026-12-20-story-diff-video-repo-design.md`

## Global Constraints

- 继承计划 1 的配置、状态机、原子写入和“CLI 独占状态推进”规则。
- 本地素材默认不上传外部服务；联网只用于公开资料和明确允许的免费素材。
- 缺少动画、漫画或小说任一版本时，只能降级并标记 `not_covered`，不得补写记忆中的剧情。
- 证据定位必须指向已登记 `sourceId` 或带 URL 的公开来源。
- 测试用素材必须由测试即时生成到临时目录，不提交大型二进制文件。
- 未经用户明确要求，不创建 Git 提交。

---

### Task 1: Source Scanner and Manifest

**Files:**
- Create: `packages/media/package.json`
- Create: `packages/media/src/scan-sources.ts`
- Modify: `packages/cli/package.json`
- Modify: `packages/cli/src/main.ts`
- Create: `tests/source-scan.test.ts`

**Interfaces:**
- Consumes: `SourceManifestSchema`、`SourceKind`、`sha256File`。
- Produces: `classifySource(relativePath: string): SourceKind`、`scanSources(projectDir: string): Promise<SourceManifest>`。

- [ ] **Step 1: Write the failing scanner test**

```ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifySource, scanSources } from "../packages/media/src/scan-sources";

describe("source scanner", () => {
  it("classifies files by folder hint and extension", () => {
    expect(classifySource("sources/anime/ep01.mp4")).toBe("anime_video");
    expect(classifySource("sources/anime/ep01.srt")).toBe("anime_subtitle");
    expect(classifySource("sources/manga/vol01.cbz")).toBe("manga");
    expect(classifySource("sources/novel/book.epub")).toBe("novel");
    expect(classifySource("misc/notes.md")).toBe("reference");
  });

  it("creates deterministic ids, hashes, and gaps", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-scan-"));
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await writeFile(path.join(projectDir, "sources/anime/ep01.mp4"), "video");
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "小说正文");

    const manifest = await scanSources(projectDir);
    expect(manifest.sources.map((item) => item.kind).sort()).toEqual(["anime_video", "novel"]);
    expect(manifest.sources[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.gaps.map((gap) => gap.code)).toContain("missing_manga");
    expect(manifest.gaps.map((gap) => gap.code)).toContain("missing_anime_subtitle");
    expect(manifest.gaps.map((gap) => gap.code)).not.toContain("insufficient_media");
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/source-scan.test.ts`

Expected: FAIL because `packages/media` and the scanner do not exist.

- [ ] **Step 3: Implement the scanner**

Create `packages/media/package.json`:

```json
{
  "name": "@story-diff/media",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "dependencies": {
    "@story-diff/core": "*",
    "cheerio": "^1.0.0",
    "execa": "^9.5.2",
    "fast-glob": "^3.3.3",
    "fast-xml-parser": "^4.5.1",
    "fflate": "^0.8.2",
    "iconv-lite": "^0.6.3",
    "jschardet": "^3.1.4",
    "pdf-to-img": "^7.0.2",
    "sharp": "^0.33.5"
  }
}
```

Create `packages/media/src/scan-sources.ts`:

```ts
import { createHash } from "node:crypto";
import path from "node:path";
import fg from "fast-glob";
import {
  SourceManifestSchema,
  sha256File,
  type SourceKind,
  type SourceManifest
} from "@story-diff/core";

const VIDEO = new Set([".mp4", ".mkv", ".webm", ".mov"]);
const SUBTITLE = new Set([".srt", ".ass", ".vtt"]);
const MANGA = new Set([".pdf", ".cbz", ".jpg", ".jpeg", ".png", ".webp"]);
const NOVEL = new Set([".epub", ".txt"]);
const AUDIO = new Set([".mp3", ".wav", ".flac", ".ogg", ".m4a"]);

export function classifySource(relativePath: string): SourceKind {
  const normalized = relativePath.split(path.sep).join("/").toLowerCase();
  const extension = path.extname(normalized);
  const segments = normalized.split("/");
  const area = segments.includes("anime")
    ? "anime"
    : segments.includes("manga")
      ? "manga"
      : segments.includes("novel")
        ? "novel"
        : segments.includes("audio")
          ? "audio"
          : "other";

  if (area === "anime") {
    if (VIDEO.has(extension)) return "anime_video";
    if (SUBTITLE.has(extension)) return "anime_subtitle";
    return "reference";
  }
  if (area === "manga") return MANGA.has(extension) || extension === ".zip" ? "manga" : "reference";
  if (area === "novel") return NOVEL.has(extension) ? "novel" : "reference";
  if (area === "audio") return AUDIO.has(extension) ? "audio" : "reference";

  if (VIDEO.has(extension)) return "anime_video";
  if (SUBTITLE.has(extension)) return "anime_subtitle";
  if (MANGA.has(extension)) return "manga";
  if (NOVEL.has(extension)) return "novel";
  if (AUDIO.has(extension)) return "audio";
  return "reference";
}

export function sourceIdFor(relativePath: string): string {
  const normalized = relativePath.split(path.sep).join("/");
  const base = path.basename(normalized, path.extname(normalized))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 24) || "source";
  const suffix = createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  return `src_${base}_${suffix}`;
}

export async function scanSources(projectDir: string): Promise<SourceManifest> {
  const root = path.resolve(projectDir);
  const files = await fg("sources/**/*", {
    cwd: root,
    onlyFiles: true,
    dot: false,
    ignore: [
      "**/.DS_Store",
      "sources/source-manifest.json",
      "sources/source-manifest.json.last-good"
    ]
  });
  files.sort();

  const sources = [];
  for (const relativePath of files) {
    const absolutePath = path.join(root, relativePath);
    const stat = await import("node:fs/promises").then((fs) => fs.stat(absolutePath));
    sources.push({
      id: sourceIdFor(relativePath),
      kind: classifySource(relativePath),
      relativePath: relativePath.split(path.sep).join("/"),
      sizeBytes: stat.size,
      sha256: await sha256File(absolutePath),
      metadata: {}
    });
  }

  const hasAnime = sources.some((item) => item.kind === "anime_video");
  const hasSubtitle = sources.some((item) => item.kind === "anime_subtitle");
  const hasManga = sources.some((item) => item.kind === "manga");
  const hasNovel = sources.some((item) => item.kind === "novel");
  const activeMediums = [hasAnime, hasManga, hasNovel].filter(Boolean).length;
  const gaps = [];

  if (!hasAnime) {
    gaps.push({ id: "gap_missing_anime", medium: "anime" as const, code: "missing_anime", description: "未提供动画视频", blocking: false });
  }
  if (!hasManga) {
    gaps.push({ id: "gap_missing_manga", medium: "manga" as const, code: "missing_manga", description: "未提供漫画素材", blocking: false });
  }
  if (!hasNovel) {
    gaps.push({ id: "gap_missing_novel", medium: "novel" as const, code: "missing_novel", description: "未提供小说素材", blocking: false });
  }
  if (hasAnime && !hasSubtitle) {
    gaps.push({ id: "gap_missing_subtitle", medium: "anime" as const, code: "missing_anime_subtitle", description: "未提供动画字幕，需要后续 ASR 或人工时间点", blocking: false });
  }
  if (activeMediums < 2) {
    gaps.push({ id: "gap_insufficient_media", code: "insufficient_media", description: "至少需要动画、漫画、小说中的两个版本才能比较", blocking: true });
  }

  return SourceManifestSchema.parse({
    version: 1,
    generatedAt: new Date().toISOString(),
    sources,
    gaps
  });
}
```

Add the `intake` command to `packages/cli/src/main.ts`:

Add `"@story-diff/media": "*"` to the dependencies in `packages/cli/package.json`.

```ts
import { scanSources } from "@story-diff/media";
import path from "node:path";
import { writeJsonAtomic, SourceManifestSchema } from "@story-diff/core";

program.command("intake <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const manifest = await scanSources(root);
    await writeJsonAtomic(
      path.join(root, "sources/source-manifest.json"),
      manifest,
      SourceManifestSchema
    );
    console.log(`Indexed ${manifest.sources.length} sources, ${manifest.gaps.length} gaps`);
  });
```

Create `packages/media/src/index.ts` exporting current modules; later tasks append exports.

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm install
npm test -- tests/source-scan.test.ts
npm run typecheck
```

Expected: the scanner tests pass and typecheck succeeds.

---

### Task 2: FFprobe and Subtitle Parsing

**Files:**
- Create: `packages/media/src/ffprobe.ts`
- Create: `packages/media/src/subtitles.ts`
- Create: `packages/core/src/schemas/source-index.ts`
- Modify: `packages/core/src/schemas/index.ts`
- Modify: `packages/core/src/export-schemas.ts`
- Modify: `packages/media/src/index.ts`
- Create: `tests/media-subtitles.test.ts`

**Interfaces:**
- Consumes: `execa`、`SourceManifest`。
- Produces: `probeMedia(filePath)`、`parseSrt(text)`、`parseAss(text)`、`parseSubtitleFile(filePath)`、`buildTranscriptIndex(projectDir, manifest)`、`TranscriptIndexSchema`。

- [ ] **Step 1: Write failing media and subtitle tests**

```ts
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { probeMedia } from "../packages/media/src/ffprobe";
import { parseAss, parseSrt } from "../packages/media/src/subtitles";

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
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/media-subtitles.test.ts`

Expected: FAIL because the FFprobe and subtitle modules do not exist.

- [ ] **Step 3: Implement media probing, subtitle parsing, and transcript index**

Create `packages/media/src/ffprobe.ts`:

```ts
import { execa } from "execa";

export type MediaMetadata = {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  formatName: string;
};

export async function probeMedia(filePath: string): Promise<MediaMetadata> {
  const { stdout } = await execa("ffprobe", [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
    }>;
  };
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio");
  const fpsParts = video?.avg_frame_rate?.split("/").map(Number) ?? [];
  const fps = fpsParts.length === 2 && fpsParts[1]
    ? Number((fpsParts[0] / fpsParts[1]).toFixed(3))
    : null;
  return {
    durationSeconds: Number(parsed.format?.duration ?? 0),
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps,
    hasAudio: Boolean(audio),
    formatName: parsed.format?.format_name ?? "unknown"
  };
}
```

Create `packages/media/src/subtitles.ts`:

```ts
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  TranscriptIndexSchema,
  writeJsonAtomic,
  type TranscriptIndex
} from "@story-diff/core";

export type TranscriptSegment = {
  startSeconds: number;
  endSeconds: number;
  text: string;
};

function parseClock(value: string): number {
  const match = value.trim().match(/^(\d+):(\d{2}):(\d{2})[,.](\d{2,3})$/);
  if (!match) throw new Error(`Invalid subtitle timestamp: ${value}`);
  const fraction = match[4].length === 2 ? Number(match[4]) / 100 : Number(match[4]) / 1000;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + fraction;
}

function cleanText(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/\{\\[^}]+\}/g, "")
    .replace(/\\N|\\n/g, "\n")
    .replace(/\r/g, "")
    .trim();
}

export function parseSrt(content: string): TranscriptSegment[] {
  return content
    .replace(/^\uFEFF/, "")
    .trim()
    .split(/\r?\n\r?\n+/)
    .map((block) => {
      const lines = block.split(/\r?\n/);
      const timeIndex = lines.findIndex((line) => line.includes("-->"));
      if (timeIndex < 0) return null;
      const [start, end] = lines[timeIndex].split("-->").map((item) => item.trim());
      const text = cleanText(lines.slice(timeIndex + 1).join("\n"));
      if (!start || !end || !text) return null;
      return {
        startSeconds: parseClock(start),
        endSeconds: parseClock(end),
        text
      };
    })
    .filter((item): item is TranscriptSegment => item !== null);
}

export function parseAss(content: string): TranscriptSegment[] {
  const eventsIndex = content.indexOf("[Events]");
  if (eventsIndex < 0) return [];
  const lines = content.slice(eventsIndex).split(/\r?\n/);
  const formatLine = lines.find((line) => line.trim().startsWith("Format:"));
  if (!formatLine) return [];
  const fields = formatLine.replace(/^Format:\s*/, "").split(",").map((item) => item.trim());
  const startIndex = fields.indexOf("Start");
  const endIndex = fields.indexOf("End");
  const textIndex = fields.indexOf("Text");
  if (startIndex < 0 || endIndex < 0 || textIndex < 0) return [];

  return lines
    .filter((line) => line.trim().startsWith("Dialogue:"))
    .map((line) => {
      const body = line.replace(/^Dialogue:\s*/, "");
      const values = body.split(",");
      const firstTextPart = values.slice(textIndex).join(",");
      const normalized = [...values.slice(0, textIndex), firstTextPart];
      const start = normalized[startIndex];
      const end = normalized[endIndex];
      if (!start || !end) return null;
      return {
        startSeconds: parseClock(start),
        endSeconds: parseClock(end),
        text: cleanText(normalized[textIndex] ?? "")
      };
    })
    .filter((item): item is TranscriptSegment => item !== null && Boolean(item.text));
}

export async function parseSubtitleFile(filePath: string): Promise<TranscriptSegment[]> {
  const content = await readFile(filePath, "utf8");
  return path.extname(filePath).toLowerCase() === ".ass" ? parseAss(content) : parseSrt(content);
}

export async function buildTranscriptIndex(projectDir: string, manifest: {
  sources: Array<{ id: string; kind: string; relativePath: string }>;
}): Promise<TranscriptIndex> {
  const root = path.resolve(projectDir);
  const subtitles = manifest.sources.filter((source) => source.kind === "anime_subtitle");
  const segments = [];
  for (const source of subtitles) {
    const parsed = await parseSubtitleFile(path.join(root, source.relativePath));
    for (const segment of parsed) {
      segments.push({ ...segment, sourceId: source.id });
    }
  }
  segments.sort((left, right) => left.startSeconds - right.startSeconds);
  const output = path.join(root, "analysis/source-index/transcript.json");
  return writeJsonAtomic(output, {
    version: 1,
    segments: segments.map((segment, index) => ({
      ...segment,
      id: `seg_${String(index + 1).padStart(4, "0")}`
    }))
  }, TranscriptIndexSchema);
}
```

Create `packages/core/src/schemas/source-index.ts`:

```ts
import { z } from "zod";

export const TranscriptSegmentSchema = z.object({
  id: z.string().min(1),
  sourceId: z.string().min(1),
  startSeconds: z.number().nonnegative(),
  endSeconds: z.number().positive(),
  text: z.string().min(1)
}).strict();

export const TranscriptIndexSchema = z.object({
  version: z.literal(1),
  segments: z.array(TranscriptSegmentSchema)
}).strict();

export type TranscriptIndex = z.infer<typeof TranscriptIndexSchema>;
```

Append `export * from "./source-index";` to `packages/core/src/schemas/index.ts`, and add `"transcript-index.schema.json": TranscriptIndexSchema` to `EXPORTS` in `packages/core/src/export-schemas.ts`.

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/media-subtitles.test.ts
npm run typecheck
```

Expected: both tests pass and typecheck succeeds.

---

### Task 3: Manga and Novel Indexing

**Files:**
- Create: `packages/media/src/manga.ts`
- Create: `packages/media/src/novel.ts`
- Modify: `packages/core/src/schemas/source-index.ts`
- Modify: `packages/core/src/export-schemas.ts`
- Modify: `packages/media/src/index.ts`
- Create: `tests/manga-novel-index.test.ts`

**Interfaces:**
- Consumes: `SourceEntry`（从 `packages/core/src/schemas/sources.ts` 导出类型）、`sharp`、`fflate`、`pdf-to-img`、`iconv-lite`、`jschardet`、`fast-xml-parser`、`cheerio`。
- Produces: `indexMangaSource(projectDir, source)`、`indexNovelSource(projectDir, source)`、`MangaIndexSchema`、`NovelIndexSchema`。

Schema shapes follow the indexer return values exactly:

```ts
export const MangaPageSchema = z.object({
  page: z.number().int().positive(),
  imagePath: z.string().min(1),
  thumbnailPath: z.string().min(1),
  width: z.number().int().positive(),
  height: z.number().int().positive()
}).strict();

export const MangaIndexSchema = z.object({
  version: z.literal(1),
  sourceId: z.string().min(1),
  pageCount: z.number().int().nonnegative(),
  pages: z.array(MangaPageSchema)
}).strict();

export const NovelChapterSchema = z.object({
  index: z.number().int().positive(),
  title: z.string().min(1),
  text: z.string(),
  charStart: z.number().int().nonnegative(),
  charEnd: z.number().int().nonnegative()
}).strict();

export const NovelIndexSchema = z.object({
  version: z.literal(1),
  sourceId: z.string().min(1),
  encoding: z.string().min(1),
  chapters: z.array(NovelChapterSchema)
}).strict();
```

Add `"manga-index.schema.json": MangaIndexSchema` and `"novel-index.schema.json": NovelIndexSchema` to `EXPORTS` in `packages/core/src/export-schemas.ts`.

- [ ] **Step 1: Write failing manga and novel tests**

```ts
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { indexMangaSource } from "../packages/media/src/manga";
import { indexNovelSource } from "../packages/media/src/novel";

describe("manga and novel indexing", () => {
  it("extracts CBZ pages in natural order", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-cbz-"));
    const image = await sharp({ create: { width: 64, height: 96, channels: 3, background: "#ffffff" } })
      .png().toBuffer();
    const cbz = zipSync({ "page10.png": image, "page2.png": image, "readme.txt": new TextEncoder().encode("ignore") });
    const file = path.join(projectDir, "sources/manga/vol.cbz");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, cbz);

    const index = await indexMangaSource(projectDir, {
      id: "src_cbz",
      kind: "manga",
      relativePath: "sources/manga/vol.cbz",
      sizeBytes: cbz.length,
      sha256: "a".repeat(64),
      metadata: {}
    });
    expect(index.pageCount).toBe(2);
    expect(index.pages.map((page) => page.page)).toEqual([1, 2]);
  });

  it("renders a PDF page and splits a TXT novel into chapters", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-novel-"));
    const pdfPath = path.join(projectDir, "sources/manga/sample.pdf");
    await mkdir(path.dirname(pdfPath), { recursive: true });
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 300]);
    await writeFile(pdfPath, await pdf.save());

    const manga = await indexMangaSource(projectDir, {
      id: "src_pdf", kind: "manga", relativePath: "sources/manga/sample.pdf",
      sizeBytes: 1, sha256: "b".repeat(64), metadata: {}
    });
    expect(manga.pageCount).toBe(1);
    expect(await readFile(path.join(projectDir, manga.pages[0]!.imagePath))).not.toHaveLength(0);

    const txtPath = path.join(projectDir, "sources/novel/book.txt");
    await mkdir(path.dirname(txtPath), { recursive: true });
    await writeFile(txtPath, "第一章 起点\n这是第一段。\n第二章 转折\n这是第二段。", "utf8");
    const novel = await indexNovelSource(projectDir, {
      id: "src_txt", kind: "novel", relativePath: "sources/novel/book.txt",
      sizeBytes: 1, sha256: "c".repeat(64), metadata: {}
    });
    expect(novel.chapters.map((chapter) => chapter.title)).toEqual(["第一章 起点", "第二章 转折"]);
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm install -D pdf-lib && npm test -- tests/manga-novel-index.test.ts`

Expected: FAIL because the indexers do not exist.

- [ ] **Step 3: Implement manga and novel indexers**

Create `packages/media/src/manga.ts`:

```ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";
import { pdf } from "pdf-to-img";
import sharp from "sharp";

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

export async function indexMangaSource(projectDir: string, source: {
  id: string;
  relativePath: string;
}): Promise<{
  version: 1;
  sourceId: string;
  pageCount: number;
  pages: Array<{ page: number; imagePath: string; thumbnailPath: string; width: number; height: number }>;
}> {
  const root = path.resolve(projectDir);
  const inputPath = path.join(root, source.relativePath);
  const extension = path.extname(inputPath).toLowerCase();
  const outputDir = path.join(root, "analysis/source-index/pages", source.id);
  const thumbDir = path.join(root, "analysis/source-index/thumbs", source.id);
  await mkdir(outputDir, { recursive: true });
  await mkdir(thumbDir, { recursive: true });

  const pageBuffers: Array<{ extension: string; buffer: Uint8Array }> = [];
  if (extension === ".cbz" || extension === ".zip") {
    const archive = unzipSync(new Uint8Array(await readFile(inputPath)));
    const names = Object.keys(archive)
      .filter((name) => !name.endsWith("/") && IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase()))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    for (const name of names) {
      pageBuffers.push({ extension: path.extname(name).toLowerCase(), buffer: archive[name]! });
    }
  } else if (extension === ".pdf") {
    const document = await pdf(inputPath, { scale: 1.5 });
    for await (const image of document) {
      pageBuffers.push({ extension: ".png", buffer: image });
    }
  } else if (IMAGE_EXTENSIONS.has(extension)) {
    pageBuffers.push({ extension, buffer: new Uint8Array(await readFile(inputPath)) });
  } else {
    throw new Error(`Unsupported manga file: ${source.relativePath}`);
  }

  const pages = [];
  for (const [index, page] of pageBuffers.entries()) {
    const pageNumber = String(index + 1).padStart(3, "0");
    const imagePath = path.join(outputDir, `page-${pageNumber}.png`);
    const thumbnailPath = path.join(thumbDir, `page-${pageNumber}.webp`);
    const normalized = await sharp(page.buffer).png().toBuffer();
    const metadata = await sharp(normalized).metadata();
    await writeFile(imagePath, normalized);
    await sharp(normalized).resize({ width: 320, withoutEnlargement: true }).webp().toFile(thumbnailPath);
    pages.push({
      page: index + 1,
      imagePath: path.relative(root, imagePath).split(path.sep).join("/"),
      thumbnailPath: path.relative(root, thumbnailPath).split(path.sep).join("/"),
      width: metadata.width ?? 0,
      height: metadata.height ?? 0
    });
  }
  return { version: 1, sourceId: source.id, pageCount: pages.length, pages };
}
```

Create `packages/media/src/novel.ts`:

```ts
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { load } from "cheerio";
import { XMLParser } from "fast-xml-parser";
import { unzipSync } from "fflate";
import iconv from "iconv-lite";
import jschardet from "jschardet";

export type NovelChapter = {
  index: number;
  title: string;
  text: string;
  charStart: number;
  charEnd: number;
};

function decodeText(buffer: Buffer): { encoding: string; text: string } {
  const detected = jschardet.detect(buffer);
  const rawEncoding = (detected.encoding ?? "utf-8").toLowerCase();
  const encoding = rawEncoding.includes("gb") ? "gb18030" : rawEncoding;
  const text = iconv.decode(buffer, encoding).replace(/^\uFEFF/, "");
  return { encoding, text };
}

function splitChapters(text: string): NovelChapter[] {
  const heading = /^(第[零一二三四五六七八九十百千万0-9]+[章回节卷].*)$/gm;
  const matches = [...text.matchAll(heading)];
  if (matches.length === 0) {
    return [{ index: 1, title: "正文", text, charStart: 0, charEnd: text.length }];
  }
  return matches.map((match, index) => {
    const start = match.index ?? 0;
    const nextStart = matches[index + 1]?.index ?? text.length;
    const title = match[1]!.trim();
    const body = text.slice(start + match[0].length, nextStart).trim();
    return { index: index + 1, title, text: body, charStart: start, charEnd: nextStart };
  });
}

async function indexEpub(filePath: string): Promise<NovelChapter[]> {
  const archive = unzipSync(new Uint8Array(await readFile(filePath)));
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });
  const container = parser.parse(Buffer.from(archive["META-INF/container.xml"]!).toString("utf8"));
  const rootfileValue = container.container.rootfiles.rootfile;
  const rootfile = Array.isArray(rootfileValue) ? rootfileValue[0] : rootfileValue;
  const opfPath = rootfile["full-path"] as string;
  const opfDir = path.posix.dirname(opfPath);
  const opf = parser.parse(Buffer.from(archive[opfPath]!).toString("utf8"));
  const manifestValue = opf.package.manifest.item;
  const items = (Array.isArray(manifestValue) ? manifestValue : [manifestValue]) as Array<Record<string, string>>;
  const byId = new Map(items.map((item) => [item.id, item]));
  const spineValue = opf.package.spine.itemref;
  const spine = (Array.isArray(spineValue) ? spineValue : [spineValue]) as Array<Record<string, string>>;
  const htmlItems = spine
    .map((entry) => byId.get(entry.idref))
    .filter((item): item is Record<string, string> => Boolean(item?.href));

  return htmlItems.map((item, index) => {
    const entryPath = path.posix.normalize(path.posix.join(opfDir, item.href));
    const html = Buffer.from(archive[entryPath]!).toString("utf8");
    const $ = load(html);
    const title = $("h1, h2, title").first().text().trim() || `第 ${index + 1} 章`;
    const body = $("body").text().replace(/\s+/g, " ").trim();
    return { index: index + 1, title, text: body, charStart: 0, charEnd: body.length };
  });
}

export async function indexNovelSource(projectDir: string, source: {
  id: string;
  relativePath: string;
}): Promise<{ version: 1; sourceId: string; encoding: string; chapters: NovelChapter[] }> {
  const root = path.resolve(projectDir);
  const filePath = path.join(root, source.relativePath);
  const extension = path.extname(filePath).toLowerCase();
  if (extension === ".txt") {
    const { encoding, text } = decodeText(await readFile(filePath));
    const chapters = splitChapters(text);
    return { version: 1, sourceId: source.id, encoding, chapters };
  }
  if (extension === ".epub") {
    return { version: 1, sourceId: source.id, encoding: "utf-8", chapters: await indexEpub(filePath) };
  }
  throw new Error(`Unsupported novel file: ${source.relativePath}`);
}
```

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/manga-novel-index.test.ts
npm run typecheck
```

Expected: both tests pass and typecheck succeeds.

---

### Task 4: Evidence Validation, Coverage Degrade, and Stage Validators

**Files:**
- Create: `packages/core/src/evidence.ts`
- Create: `packages/core/src/diff-matrix.ts`
- Create: `packages/cli/src/stage-validators.ts`
- Modify: `packages/cli/src/project-service.ts`
- Create: `tests/evidence-diff.test.ts`

**Interfaces:**
- Consumes: `EvidenceStore`、`DiffMatrix`、`SourceManifest`、`ResearchNotes`、`QaIssue`。
- Produces: `validateEvidenceStore`、`validateResearchNotes`、`validateDiffMatrix`、`degradeCoverage`、`validateStageSemantics(projectDir, stage, artifact)`。

- [ ] **Step 1: Write failing evidence and downgrade tests**

```ts
import { describe, expect, it } from "vitest";
import { degradeCoverage, validateDiffMatrix } from "../packages/core/src/diff-matrix";

describe("diff matrix rules", () => {
  it("degrades to the two available media", () => {
    expect(degradeCoverage({ anime: true, manga: true, novel: false })).toEqual({
      coverage: { anime: true, manga: true, novel: false },
      activeMediums: ["anime", "manga"],
      note: "按动画、漫画两版对照生成"
    });
  });

  it("rejects a verified cell that cites a non-verified evidence item", () => {
    const matrix = {
      version: 1 as const,
      scopeLabel: "第 1 集",
      dimensions: [{
        id: "d1",
        name: "plot" as const,
        cells: {
          anime: { status: "verified" as const, summary: "动画", evidenceIds: ["e1"] },
          manga: { status: "not_covered" as const, summary: "缺少", evidenceIds: [] },
          novel: { status: "not_covered" as const, summary: "缺少", evidenceIds: [] }
        },
        differenceSummary: "差异",
        evidenceIds: ["e1"]
      }],
      coverage: { anime: true, manga: false, novel: false },
      gaps: ["缺少漫画和小说"]
    };
    const issues = validateDiffMatrix(matrix, {
      version: 1,
      items: [{
        id: "e1",
        claim: "测试",
        medium: "anime",
        status: "conflict",
        locators: []
      }]
    } as never);
    expect(issues.some((issue) => issue.code === "evidence_not_verified")).toBe(true);
  });
});
```

- [ ] **Step 2: Run the tests and verify they fail**

Run: `npm test -- tests/evidence-diff.test.ts`

Expected: FAIL because the semantic validators do not exist.

- [ ] **Step 3: Implement semantic rules and integrate them with CLI validation**

Create `packages/core/src/evidence.ts`:

```ts
import { QaIssueSchema, type EvidenceStore, type ResearchNotes, type SourceManifest } from "./schemas";

type QaIssue = ReturnType<typeof QaIssueSchema.parse>;

export function validateEvidenceStore(store: EvidenceStore, manifest: SourceManifest): QaIssue[] {
  const issues: QaIssue[] = [];
  const ids = new Set<string>();
  const sourceIds = new Set(manifest.sources.map((source) => source.id));
  for (const item of store.items) {
    if (ids.has(item.id)) {
      issues.push({ code: "duplicate_evidence_id", severity: "error", message: `重复证据编号: ${item.id}` });
    }
    ids.add(item.id);
    for (const locator of item.locators) {
      if (locator.url === undefined && !sourceIds.has(locator.sourceId)) {
        issues.push({ code: "unknown_source", severity: "error", message: `证据 ${item.id} 引用了不存在的来源 ${locator.sourceId}` });
      }
    }
    if (item.status === "verified" && item.locators.length === 0) {
      issues.push({ code: "missing_locator", severity: "error", message: `已核实证据 ${item.id} 缺少定位信息` });
    }
  }
  return issues;
}

export function validateResearchNotes(notes: ResearchNotes, evidence: EvidenceStore | null): QaIssue[] {
  const issues: QaIssue[] = [];
  const ids = new Set(evidence?.items.map((item) => item.id) ?? []);
  for (const note of notes.notes) {
    if (note.url === null && note.evidenceId === null) {
      issues.push({ code: "unlocatable_research", severity: "error", message: `研究记录 ${note.id} 既无 URL 也无 evidenceId` });
    }
    if (note.evidenceId !== null && !ids.has(note.evidenceId)) {
      issues.push({ code: "unknown_evidence", severity: "error", message: `研究记录 ${note.id} 引用了不存在的证据 ${note.evidenceId}` });
    }
  }
  return issues;
}
```

Create `packages/core/src/diff-matrix.ts`:

```ts
import type {
  DiffMatrix,
  EvidenceStore,
  QaIssue
} from "./schemas";

export function degradeCoverage(available: { anime: boolean; manga: boolean; novel: boolean }): {
  coverage: { anime: boolean; manga: boolean; novel: boolean };
  activeMediums: Array<"anime" | "manga" | "novel">;
  note: string;
} {
  const activeMediums = (["anime", "manga", "novel"] as const).filter((medium) => available[medium]);
  const labels = activeMediums.map((medium) => ({ anime: "动画", manga: "漫画", novel: "小说" }[medium]));
  const countLabel = activeMediums.length === 1 ? "单" : activeMediums.length === 2 ? "两" : activeMediums.length === 3 ? "三" : String(activeMediums.length);
  return {
    coverage: { ...available },
    activeMediums: [...activeMediums],
    note: `按${labels.join("、")}${countLabel}版对照生成`
  };
}

export function validateDiffMatrix(matrix: DiffMatrix, evidence: EvidenceStore): QaIssue[] {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const activeMediums = (["anime", "manga", "novel"] as const).filter((medium) => matrix.coverage[medium]);
  if (activeMediums.length < 2) {
    issues.push({ code: "insufficient_mediums", severity: "error", message: "差异矩阵至少需要两个有效版本" });
  }

  const dimensionIds = new Set<string>();
  for (const dimension of matrix.dimensions) {
    if (dimensionIds.has(dimension.id)) {
      issues.push({ code: "duplicate_dimension", severity: "error", message: `重复比较维度 ${dimension.id}` });
    }
    dimensionIds.add(dimension.id);
    for (const evidenceId of dimension.evidenceIds) {
      if (!evidenceById.has(evidenceId)) {
        issues.push({ code: "unknown_evidence", severity: "error", message: `差异维度 ${dimension.id} 引用了不存在的证据 ${evidenceId}` });
      }
    }
    for (const medium of ["anime", "manga", "novel"] as const) {
      const cell = dimension.cells[medium];
      if (!matrix.coverage[medium] && cell.status !== "not_covered") {
        issues.push({ code: "missing_medium_must_be_not_covered", severity: "error", message: `${dimension.id}.${medium} 缺少素材，必须标记 not_covered` });
      }
      for (const evidenceId of cell.evidenceIds) {
        const item = evidenceById.get(evidenceId);
        if (!item) {
          issues.push({ code: "unknown_evidence", severity: "error", message: `差异格引用了不存在的证据 ${evidenceId}` });
        } else if (cell.status === "verified" && item.status !== "verified") {
          issues.push({ code: "evidence_not_verified", severity: "error", message: `已核实差异格引用了未核实证据 ${evidenceId}` });
        }
      }
    }
  }
  return issues;
}
```

Create `packages/cli/src/stage-validators.ts`:

```ts
import path from "node:path";
import {
  DiffMatrixSchema,
  EvidenceStoreSchema,
  ResearchNotesSchema,
  SourceManifestSchema,
  readJsonFile,
  validateDiffMatrix,
  validateEvidenceStore,
  validateResearchNotes,
  type QaIssue,
  type StageId
} from "@story-diff/core";

export async function validateStageSemantics(
  projectDir: string,
  stage: StageId,
  artifact: unknown
): Promise<QaIssue[]> {
  if (stage === "research") {
    const notes = ResearchNotesSchema.parse(artifact);
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    ).catch(() => null);
    return validateResearchNotes(notes, evidence);
  }
  if (stage === "diff_matrix") {
    const manifest = await readJsonFile(
      path.join(projectDir, "sources/source-manifest.json"),
      SourceManifestSchema
    );
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    );
    const evidenceIssues = validateEvidenceStore(evidence, manifest);
    const matrix = DiffMatrixSchema.parse(artifact);
    return [...evidenceIssues, ...validateDiffMatrix(matrix, evidence)];
  }
  return [];
}
```

Modify `packages/cli/src/project-service.ts`:

```ts
// In validateProjectStage, after JSON parsing, call semantic validation.
const parsed = schema ? await readJsonFile(absolutePath, schema) : JSON.parse(await readFile(absolutePath, "utf8"));
if (stage !== "render") {
  const issues = await validateStageSemantics(root, stage, parsed);
  const errors = issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(errors.map((issue) => `${issue.code}: ${issue.message}`).join("\n"));
  }
}
```

Also export `validateEvidenceStore`, `validateDiffMatrix`, `degradeCoverage`, `validateResearchNotes` from `packages/core/src/index.ts`.

- [ ] **Step 4: Run tests and typecheck**

Run:

```bash
npm test -- tests/evidence-diff.test.ts
npm run typecheck
```

Expected: the tests pass and typecheck succeeds.

---

### Task 5: Media Index Orchestration and Analysis Skills

**Files:**
- Create: `packages/media/src/project-index.ts`
- Create: `skills/source-intake/SKILL.md`
- Create: `skills/canon-research/SKILL.md`
- Create: `skills/diff-matrix/SKILL.md`
- Modify: `packages/media/src/index.ts`
- Modify: `packages/cli/src/main.ts`
- Create: `tests/intake-integration.test.ts`

**Interfaces:**
- Consumes: scanner、FFprobe、subtitle、manga、novel indexers。
- Produces: `indexProjectMedia(projectDir): Promise<SourceManifest>` 和三个专业技能的稳定输入输出契约。

- [ ] **Step 1: Write a failing integration test**

```ts
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execa } from "execa";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  SourceManifestSchema,
  writeJsonAtomic
} from "@story-diff/core";
import { initProject } from "../packages/cli/src/project-service";
import { indexProjectMedia } from "../packages/media/src/project-index";
import { scanSources } from "../packages/media/src/scan-sources";

describe("intake integration", () => {
  it("indexes video, subtitle, manga image, and novel text", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-intake-"));
    await initProject({ projectDir, workTitle: "测试", scope: "episode", scopeLabel: "第 1 集" });
    await mkdir(path.join(projectDir, "sources/anime"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/manga"), { recursive: true });
    await mkdir(path.join(projectDir, "sources/novel"), { recursive: true });
    await execa("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30",
      "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p",
      path.join(projectDir, "sources/anime/ep01.mp4")
    ]);
    await writeFile(path.join(projectDir, "sources/anime/ep01.srt"), "1\n00:00:00,500 --> 00:00:01,500\n测试台词\n");
    await sharp({ create: { width: 64, height: 96, channels: 3, background: "#ffffff" } })
      .png().toFile(path.join(projectDir, "sources/manga/page1.png"));
    await writeFile(path.join(projectDir, "sources/novel/book.txt"), "第一章 开始\n正文。", "utf8");

    const scanned = await scanSources(projectDir);
    await writeJsonAtomic(
      path.join(projectDir, "sources/source-manifest.json"),
      scanned,
      SourceManifestSchema
    );
    const manifest = await indexProjectMedia(projectDir);
    expect(manifest.sources.find((item) => item.kind === "anime_video")?.metadata.durationSeconds).toBeGreaterThan(1.8);
    expect(manifest.sources.find((item) => item.kind === "manga")?.metadata.pageCount).toBe(1);
    expect(manifest.sources.find((item) => item.kind === "novel")?.metadata.chapterCount).toBe(1);
  });
});
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `npm test -- tests/intake-integration.test.ts`

Expected: FAIL because `indexProjectMedia` does not exist.

- [ ] **Step 3: Implement project indexing and analysis skills**

Create `packages/media/src/project-index.ts`:

```ts
import path from "node:path";
import {
  MangaIndexSchema,
  NovelIndexSchema,
  SourceManifestSchema,
  readJsonFile,
  writeJsonAtomic,
  type SourceManifest
} from "@story-diff/core";
import { probeMedia } from "./ffprobe";
import { buildTranscriptIndex } from "./subtitles";
import { indexMangaSource } from "./manga";
import { indexNovelSource } from "./novel";

export async function indexProjectMedia(projectDir: string): Promise<SourceManifest> {
  const root = path.resolve(projectDir);
  const manifestPath = path.join(root, "sources/source-manifest.json");
  const manifest = await readJsonFile(manifestPath, SourceManifestSchema);
  const sources = structuredClone(manifest.sources);

  for (const source of sources) {
    const filePath = path.join(root, source.relativePath);
    if (source.kind === "anime_video") {
      source.metadata = await probeMedia(filePath);
    } else if (source.kind === "manga") {
      const index = await indexMangaSource(root, source);
      const output = path.join(root, "analysis/source-index/manga", `${source.id}.json`);
      await writeJsonAtomic(output, index, MangaIndexSchema);
      source.metadata = { pageCount: index.pageCount, indexFile: path.relative(root, output).split(path.sep).join("/") };
    } else if (source.kind === "novel") {
      const index = await indexNovelSource(root, source);
      const output = path.join(root, "analysis/source-index/novel", `${source.id}.json`);
      await writeJsonAtomic(output, index, NovelIndexSchema);
      source.metadata = { chapterCount: index.chapters.length, indexFile: path.relative(root, output).split(path.sep).join("/") };
    }
  }

  const updated = SourceManifestSchema.parse({ ...manifest, sources });
  await buildTranscriptIndex(root, updated);
  for (const source of updated.sources.filter((item) => item.kind === "anime_video")) {
    source.metadata = {
      ...source.metadata,
      transcriptIndex: "analysis/source-index/transcript.json"
    };
  }
  await writeJsonAtomic(manifestPath, updated, SourceManifestSchema);
  return updated;
}
```

Add `export * from "./project-index";` to `packages/media/src/index.ts`.

Add the CLI command to `packages/cli/src/main.ts`:

```ts
import { indexProjectMedia } from "@story-diff/media";

program.command("index-media <projectDir>")
  .action(async (projectDir) => {
    const manifest = await indexProjectMedia(projectDir);
    console.log(`Indexed media metadata for ${manifest.sources.length} sources`);
  });
```

Create `skills/source-intake/SKILL.md`:

```markdown
---
name: source-intake
description: "登记并索引动画、字幕、漫画、小说和参考素材，输出缺口清单。"
---

# 素材登记

1. 运行 `npm run story-diff -- intake <projectDir>`。
2. 运行 `npm run story-diff -- index-media <projectDir>`。
3. 阅读 `sources/source-manifest.json` 与 `analysis/source-index/`，向用户报告已识别素材和缺口。
4. 运行 `npm run story-diff -- complete <projectDir> intake`。

规则：
- 文件无法解析时只报告错误，不跳过缺口。
- 不把文件名推断当作剧情事实。
- 缺少动画、漫画或小说时写入 `gaps`，后续降级由 `diff-matrix` 处理。
```

Create `skills/canon-research/SKILL.md`:

```markdown
---
name: canon-research
description: "联网核验作品版本、章节对应和公开佐证，并写入可追溯研究记录。"
---

# 公开资料核验

1. 读取 `sources/source-manifest.json` 和 `analysis/source-index/`。
2. 只通过网络补充作品版本、章节对应、出版信息和公开佐证；每条记录写入 `research/notes.json`。
3. `research/notes.json` 保存 URL、引用、发现和获取时间；`analysis/evidence.json` 保存事实及定位，locator 使用本地 `sourceId` 或公开 URL，并记录片段/页码/章节或引用，不添加 schema 之外的 `accessedAt` 字段。
4. 来源矛盾写入 `status: "conflict"`，不得单方面选边。
5. 运行 `npm run story-diff -- validate <projectDir> --stage research`，再执行 `complete ... research`。

规则：
- 网络不可用时保留本地资料并明确报告未联网核验。
- 禁止用训练记忆替代来源。
- 不保存登录凭证，不抓取付费或 DRM 内容。
```

Create `skills/diff-matrix/SKILL.md`:

```markdown
---
name: diff-matrix
description: "基于证据生成动画、漫画和小说差异矩阵，并正确处理版本缺失。"
---

# 差异矩阵

1. 读取 `analysis/evidence.json` 和 `sources/source-manifest.json`。
2. 根据实际可用版本设置 `coverage`；缺少版本时把对应格标为 `not_covered`。
3. 建立剧情、人物、设定、顺序、增删、结局与主题等维度，每个已核实格绑定 `verified` 证据编号。
4. 写入 `analysis/diff-matrix.json`。
5. 运行 `npm run story-diff -- validate <projectDir> --stage diff_matrix`，修复所有错误后执行 `complete ... diff_matrix`。

规则：
- 至少需要两个有效版本；只有一个版本时停止比较并报告阻塞。
- 冲突证据不得伪装成已核实结论。
- 矩阵只陈述证据支持的差异，不替用户做价值判断。
```

- [ ] **Step 4: Run the full test suite and typecheck**

Run:

```bash
npm test
npm run typecheck
```

Expected: all tests pass, including the intake integration test, and typecheck succeeds.

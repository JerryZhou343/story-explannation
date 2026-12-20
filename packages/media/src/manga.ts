import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  MangaIndexSchema,
  type MangaIndex,
  type SourceEntry
} from "@story-diff/core";
import { unzipSync } from "fflate";
import { pdf } from "pdf-to-img";
import sharp from "sharp";

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, "en", { numeric: true, sensitivity: "base" });
}

export async function indexMangaSource(
  projectDir: string,
  source: SourceEntry
): Promise<MangaIndex> {
  const root = path.resolve(projectDir);
  const inputPath = path.join(root, source.relativePath);
  const extension = path.extname(inputPath).toLowerCase();
  const pageBuffers: Uint8Array[] = [];

  if (extension === ".cbz" || extension === ".zip") {
    const archive = unzipSync(new Uint8Array(await readFile(inputPath)));
    const names = Object.keys(archive)
      .filter((name) => !name.endsWith("/") && IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase()))
      .sort(naturalCompare);
    for (const name of names) {
      const buffer = archive[name];
      if (buffer !== undefined) pageBuffers.push(buffer);
    }
  } else if (extension === ".pdf") {
    const document = await pdf(inputPath, { scale: 1.5 });
    try {
      for await (const image of document) {
        pageBuffers.push(image);
      }
    } finally {
      await document.destroy();
    }
  } else if (IMAGE_EXTENSIONS.has(extension)) {
    pageBuffers.push(new Uint8Array(await readFile(inputPath)));
  } else {
    throw new Error(`Unsupported manga file: ${source.relativePath}`);
  }

  const outputDir = path.join(root, "analysis/source-index/pages", source.id);
  const thumbDir = path.join(root, "analysis/source-index/thumbs", source.id);
  await mkdir(outputDir, { recursive: true });
  await mkdir(thumbDir, { recursive: true });

  const pages: MangaIndex["pages"] = [];
  for (const [index, pageBuffer] of pageBuffers.entries()) {
    const pageNumber = String(index + 1).padStart(3, "0");
    const imagePath = path.join(outputDir, `page-${pageNumber}.png`);
    const thumbnailPath = path.join(thumbDir, `page-${pageNumber}.webp`);
    const normalized = await sharp(pageBuffer).png().toBuffer();
    const metadata = await sharp(normalized).metadata();
    if (!metadata.width || !metadata.height) {
      throw new Error(`Unable to determine dimensions for manga page ${index + 1}`);
    }
    await writeFile(imagePath, normalized);
    await sharp(normalized)
      .resize({ width: 320, withoutEnlargement: true })
      .webp()
      .toFile(thumbnailPath);
    pages.push({
      page: index + 1,
      imagePath: path.relative(root, imagePath).split(path.sep).join("/"),
      thumbnailPath: path.relative(root, thumbnailPath).split(path.sep).join("/"),
      width: metadata.width,
      height: metadata.height
    });
  }

  return MangaIndexSchema.parse({
    version: 1,
    sourceId: source.id,
    pageCount: pages.length,
    pages
  });
}

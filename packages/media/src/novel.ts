import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  NovelIndexSchema,
  type NovelChapter,
  type NovelIndex,
  type SourceEntry
} from "@story-diff/core";
import { load } from "cheerio";
import { XMLParser } from "fast-xml-parser";
import { unzipSync } from "fflate";
import iconv from "iconv-lite";
import jschardet from "jschardet";

export type { NovelChapter } from "@story-diff/core";

function decodeText(buffer: Buffer): { encoding: string; text: string } {
  const detected = jschardet.detect(buffer);
  const rawEncoding = (detected.encoding ?? "utf-8").toLowerCase();
  const normalized = rawEncoding.includes("gb") ? "gb18030" : rawEncoding;
  const encoding = iconv.encodingExists(normalized) ? normalized : "utf-8";
  const text = iconv
    .decode(buffer, encoding)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n");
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
    const title = (match[1] ?? match[0]).trim();
    const body = text.slice(start + match[0].length, nextStart).trim();
    return { index: index + 1, title, text: body, charStart: start, charEnd: nextStart };
  });
}

function asRecords(value: unknown, label: string): Array<Record<string, unknown>> {
  if (value === undefined || value === null) {
    throw new Error(`Invalid EPUB: missing ${label}`);
  }
  const values = Array.isArray(value) ? value : [value];
  if (!values.every((item) => typeof item === "object" && item !== null)) {
    throw new Error(`Invalid EPUB: malformed ${label}`);
  }
  return values as Array<Record<string, unknown>>;
}

async function indexEpub(filePath: string): Promise<NovelChapter[]> {
  const archive = unzipSync(new Uint8Array(await readFile(filePath)));
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "" });

  const containerBytes = archive["META-INF/container.xml"];
  if (containerBytes === undefined) {
    throw new Error("Invalid EPUB: missing META-INF/container.xml");
  }
  const container = parser.parse(Buffer.from(containerBytes).toString("utf8"));
  const rootfiles = asRecords(container?.container?.rootfiles?.rootfile, "container rootfile");
  const opfPath = rootfiles[0]?.["full-path"];
  if (typeof opfPath !== "string" || opfPath.length === 0) {
    throw new Error("Invalid EPUB: missing package document path");
  }

  const opfBytes = archive[opfPath];
  if (opfBytes === undefined) {
    throw new Error(`Invalid EPUB: missing package document ${opfPath}`);
  }
  const opf = parser.parse(Buffer.from(opfBytes).toString("utf8"));
  const manifestItems = asRecords(opf?.package?.manifest?.item, "manifest items");
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of manifestItems) {
    if (typeof item.id === "string") byId.set(item.id, item);
  }

  const spineItems = asRecords(opf?.package?.spine?.itemref, "spine items");
  const opfDir = path.posix.dirname(opfPath);
  const chapters: NovelChapter[] = [];

  for (const spineItem of spineItems) {
    const idref = spineItem.idref;
    if (typeof idref !== "string") continue;
    const item = byId.get(idref);
    if (!item || typeof item.href !== "string") continue;

    const entryPath = path.posix.normalize(path.posix.join(opfDir, item.href));
    const entryBytes = archive[entryPath];
    if (entryBytes === undefined) {
      throw new Error(`Invalid EPUB: missing spine document ${entryPath}`);
    }
    const $ = load(Buffer.from(entryBytes).toString("utf8"));
    const index = chapters.length + 1;
    const title = $("h1, h2, title").first().text().trim() || `第 ${index} 章`;
    const body = $("body").text().replace(/\s+/g, " ").trim();
    chapters.push({
      index,
      title,
      text: body,
      charStart: 0,
      charEnd: body.length
    });
  }

  return chapters;
}

export async function indexNovelSource(
  projectDir: string,
  source: SourceEntry
): Promise<NovelIndex> {
  const root = path.resolve(projectDir);
  const filePath = path.join(root, source.relativePath);
  const extension = path.extname(filePath).toLowerCase();

  let encoding: string;
  let chapters: NovelChapter[];
  if (extension === ".txt") {
    const decoded = decodeText(await readFile(filePath));
    encoding = decoded.encoding;
    chapters = splitChapters(decoded.text);
  } else if (extension === ".epub") {
    encoding = "utf-8";
    chapters = await indexEpub(filePath);
  } else {
    throw new Error(`Unsupported novel file: ${source.relativePath}`);
  }

  return NovelIndexSchema.parse({
    version: 1,
    sourceId: source.id,
    encoding,
    chapters
  });
}

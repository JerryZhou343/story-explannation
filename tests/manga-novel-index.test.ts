import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { zipSync } from "fflate";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { indexMangaSource } from "../packages/media/src/manga";
import { indexNovelSource } from "../packages/media/src/novel";

describe("manga and novel indexing", () => {
  it("extracts CBZ pages in natural order", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-cbz-"));
    const page2Image = await sharp({
      create: {
        width: 64,
        height: 96,
        channels: 3,
        background: "#ffffff"
      }
    }).png().toBuffer();
    const page10Image = await sharp({
      create: {
        width: 80,
        height: 120,
        channels: 3,
        background: "#000000"
      }
    }).png().toBuffer();
    const cbz = zipSync({
      "page10.png": page10Image,
      "page2.png": page2Image,
      "readme.txt": new TextEncoder().encode("ignore")
    });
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
    expect(index.pages.map((page) => page.width)).toEqual([64, 80]);
    expect(index.pages[0]?.thumbnailPath)
      .toBe("analysis/source-index/thumbs/src_cbz/page-001.webp");
    expect(await readFile(path.join(projectDir, index.pages[0]!.thumbnailPath))).not.toHaveLength(0);
  });

  it("renders a PDF page and splits a TXT novel into chapters", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-novel-"));
    const pdfPath = path.join(projectDir, "sources/manga/sample.pdf");
    await mkdir(path.dirname(pdfPath), { recursive: true });
    const pdf = await PDFDocument.create();
    pdf.addPage([200, 300]);
    await writeFile(pdfPath, await pdf.save());

    const manga = await indexMangaSource(projectDir, {
      id: "src_pdf",
      kind: "manga",
      relativePath: "sources/manga/sample.pdf",
      sizeBytes: 1,
      sha256: "b".repeat(64),
      metadata: {}
    });
    expect(manga.pageCount).toBe(1);
    expect(await readFile(path.join(projectDir, manga.pages[0]!.imagePath))).not.toHaveLength(0);

    const txtPath = path.join(projectDir, "sources/novel/book.txt");
    await mkdir(path.dirname(txtPath), { recursive: true });
    await writeFile(txtPath, "第一章 起点\n这是第一段。\n第二章 转折\n这是第二段。", "utf8");
    const novel = await indexNovelSource(projectDir, {
      id: "src_txt",
      kind: "novel",
      relativePath: "sources/novel/book.txt",
      sizeBytes: 1,
      sha256: "c".repeat(64),
      metadata: {}
    });
    expect(novel.chapters.map((chapter) => chapter.title)).toEqual(["第一章 起点", "第二章 转折"]);
  });

  it("indexes EPUB spine documents in reading order", async () => {
    const projectDir = await mkdtemp(path.join(tmpdir(), "story-diff-epub-"));
    const encoder = new TextEncoder();
    const epub = zipSync({
      "mimetype": encoder.encode("application/epub+zip"),
      "META-INF/container.xml": encoder.encode([
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">',
        "<rootfiles>",
        '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>',
        "</rootfiles>",
        "</container>"
      ].join("")),
      "OEBPS/content.opf": encoder.encode([
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<package version="3.0" xmlns="http://www.idpf.org/2007/opf">',
        "<manifest>",
        '<item id="c2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>',
        '<item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>',
        "</manifest>",
        "<spine>",
        '<itemref idref="c1"/>',
        '<itemref idref="c2"/>',
        "</spine>",
        "</package>"
      ].join("")),
      "OEBPS/chapter1.xhtml": encoder.encode(
        "<html><head><title>第一章 开端</title></head><body><p>第一段</p></body></html>"
      ),
      "OEBPS/chapter2.xhtml": encoder.encode(
        "<html><head><title>第二章 结局</title></head><body><p>第二段</p></body></html>"
      )
    });
    const file = path.join(projectDir, "sources/novel/book.epub");
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, epub);

    const novel = await indexNovelSource(projectDir, {
      id: "src_epub",
      kind: "novel",
      relativePath: "sources/novel/book.epub",
      sizeBytes: epub.length,
      sha256: "d".repeat(64),
      metadata: {}
    });
    expect(novel.encoding).toBe("utf-8");
    expect(novel.chapters).toEqual([
      { index: 1, title: "第一章 开端", text: "第一段", charStart: 0, charEnd: 3 },
      { index: 2, title: "第二章 结局", text: "第二段", charStart: 0, charEnd: 3 }
    ]);
  });
});

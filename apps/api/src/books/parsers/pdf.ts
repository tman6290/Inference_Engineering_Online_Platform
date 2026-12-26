import { getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  buildBookDraft,
  countWords,
  deriveTitleFromFileName,
  isStandalonePageNumber,
  joinHyphenatedLineBreaks,
  splitIntoReadableSections,
  stripHeadingNumber,
  type BookAccent,
  type ParsedBookDraft,
  type RawChapterDraft,
  type RawSectionDraft,
} from './types';

export interface PdfParseOptions {
  fileName?: string;
  title?: string;
  author?: string;
  subtitle?: string;
  description?: string;
  accent?: BookAccent;
}

interface TextLine {
  text: string;
  y: number;
  fontSize: number;
  isBold: boolean;
  pageNumber: number;
  lineIndex: number;
}

interface PdfPageData {
  pageNumber: number;
  lines: TextLine[];
}

interface OutlineItem {
  title: string;
  dest: string | unknown[] | null;
  items?: OutlineItem[];
}

interface ResolvedOutlineNode {
  title: string;
  rawTitle: string;
  pageNumber: number;
  children: ResolvedOutlineNode[];
}

const SKIP_OUTLINE_RE =
  /^(?:cover|half\s*title|title\s*page|copyright|dedication|table\s+of\s+contents|contents|toc|blank\s+page)$/i;
const CHAPTER_HEADING_RE = /^(?:chapter|part)\s+(?:\d+|[ivxlcdm]+)\b/i;
const SECTION_NUMBER_RE = /^\d+\.\d+(?!\.\d)\s+\S/;
const SUBSECTION_NUMBER_RE = /^\d+\.\d+\.\d+\s+\S/;

function normalizeChromeKey(line: string): string {
  return line.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function extractPageLines(doc: PDFDocumentProxy): Promise<PdfPageData[]> {
  const pages: PdfPageData[] = [];

  for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
    const page = await doc.getPage(pageNumber);
    const content = await page.getTextContent();
    const styles = content.styles as Record<string, { fontFamily?: string } | undefined>;

    type PositionedItem = {
      str: string;
      x: number;
      y: number;
      width: number;
      fontSize: number;
      isBold: boolean;
    };

    const items: PositionedItem[] = [];
    for (const rawItem of content.items) {
      if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
      const str = rawItem.str;
      if (!str.trim()) continue;
      const transform = Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 1, 0, 0];
      const a = Number(transform[0] ?? 1);
      const b = Number(transform[1] ?? 0);
      const x = Number(transform[4] ?? 0);
      const y = Number(transform[5] ?? 0);
      const rawHeight = typeof rawItem.height === 'number' ? rawItem.height : 0;
      const fontSize = rawHeight > 0 ? rawHeight : Math.hypot(a, b) || 10;
      const width = typeof rawItem.width === 'number' ? rawItem.width : 0;
      const fontName = typeof rawItem.fontName === 'string' ? rawItem.fontName : '';
      const fontFamily = styles[fontName]?.fontFamily ?? '';
      const isBold = /bold|black|heavy|semibold|demi/i.test(`${fontName} ${fontFamily}`);
      items.push({ str, x, y, width, fontSize, isBold });
    }

    // Group items into horizontal lines by Y proximity.
    items.sort((p, q) => q.y - p.y || p.x - q.x);
    const groups: PositionedItem[][] = [];
    for (const item of items) {
      const lastGroup = groups[groups.length - 1];
      if (lastGroup) {
        const ref = lastGroup[0]!;
        const tolerance = Math.max(3, Math.min(ref.fontSize, item.fontSize) * 0.55);
        if (Math.abs(ref.y - item.y) <= tolerance) {
          lastGroup.push(item);
          continue;
        }
      }
      groups.push([item]);
    }

    const lines: TextLine[] = groups
      .map((group, lineIndex) => {
        group.sort((p, q) => p.x - q.x);
        let text = '';
        let prevEndX = -Infinity;
        let maxFontSize = 0;
        let boldChars = 0;
        let totalChars = 0;
        for (const item of group) {
          const piece = item.str;
          const gap = item.x - prevEndX;
          if (text && prevEndX > -Infinity && gap > Math.max(1.5, item.fontSize * 0.16)) {
            if (!text.endsWith(' ') && !piece.startsWith(' ')) {
              text += ' ';
            }
          }
          text += piece;
          prevEndX = item.x + (item.width || piece.length * item.fontSize * 0.45);
          maxFontSize = Math.max(maxFontSize, item.fontSize);
          const len = piece.trim().length;
          totalChars += len;
          if (item.isBold) boldChars += len;
        }
        return {
          text: text.replace(/\s+/g, ' ').trim(),
          y: group[0]!.y,
          fontSize: maxFontSize,
          isBold: totalChars > 0 && boldChars / totalChars >= 0.6,
          pageNumber,
          lineIndex,
        };
      })
      .filter((line) => line.text.length > 0);

    pages.push({ pageNumber, lines });
  }

  return pages;
}

/** Removes duplicate running headers/footers and standalone page numbers from extracted lines. */
function stripRepeatedChrome(pages: PdfPageData[]): PdfPageData[] {
  const nonEmptyPages = pages.filter((p) => p.lines.length > 0).length;
  const counts = new Map<string, number>();

  if (nonEmptyPages >= 3) {
    for (const page of pages) {
      const edges = [...page.lines.slice(0, 2), ...page.lines.slice(-2)];
      const seen = new Set<string>();
      for (const line of edges) {
        if (line.text.length <= 120 && !isStandalonePageNumber(line.text)) {
          seen.add(normalizeChromeKey(line.text));
        }
      }
      for (const key of seen) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }

  const threshold = nonEmptyPages >= 3 ? Math.max(3, Math.ceil(nonEmptyPages * 0.45)) : Infinity;

  return pages.map((page) => {
    const edgeSet = new Set([0, 1, page.lines.length - 1, page.lines.length - 2]);
    const lines = page.lines.filter((line, idx) => {
      if (isStandalonePageNumber(line.text)) return false;
      if (edgeSet.has(idx) && line.text.length <= 120) {
        const key = normalizeChromeKey(line.text);
        if ((counts.get(key) ?? 0) >= threshold) return false;
      }
      return true;
    });
    return { pageNumber: page.pageNumber, lines };
  });
}

/** Estimates body text font size as the mode weighted by character count. */
function estimateBodyFontSize(pages: PdfPageData[]): number {
  const weights = new Map<number, number>();
  for (const page of pages) {
    for (const line of page.lines) {
      const bucket = Math.round(line.fontSize * 2) / 2;
      weights.set(bucket, (weights.get(bucket) ?? 0) + line.text.length);
    }
  }
  let bestSize = 11;
  let bestWeight = -1;
  for (const [size, weight] of weights.entries()) {
    if (weight > bestWeight) {
      bestWeight = weight;
      bestSize = size;
    }
  }
  return bestSize;
}

/** Converts a sequence of PDF lines into clean Markdown paragraphs. */
function linesToMarkdown(lines: TextLine[]): string {
  if (lines.length === 0) return '';
  const paragraphs: string[] = [];
  let currentLines: string[] = [];
  let prev: TextLine | null = null;

  const flush = () => {
    if (currentLines.length === 0) return;
    const joined = joinHyphenatedLineBreaks(currentLines.join('\n'))
      .replace(/\s*\n\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (joined) paragraphs.push(joined);
    currentLines = [];
  };

  for (const line of lines) {
    const trimmed = line.text.trim();
    if (!trimmed) {
      flush();
      prev = null;
      continue;
    }

    const isListItem = /^(?:[-•▪*]|\d+[.)])\s+/.test(trimmed);
    const pageChanged = prev !== null && line.pageNumber !== prev.pageNumber;
    const largeGap =
      prev !== null &&
      !pageChanged &&
      Math.abs(prev.y - line.y) > Math.max(prev.fontSize, line.fontSize) * 1.65;

    if (isListItem) {
      flush();
      currentLines.push(trimmed.replace(/^[•▪*]\s+/, '- '));
      prev = line;
      continue;
    }

    if (largeGap) {
      flush();
    } else if (pageChanged && prev !== null) {
      const prevEndsSentence = /[.!?:;]["')\]]?$/.test(prev.text);
      if (prevEndsSentence && /^[A-Z]/.test(trimmed)) {
        flush();
      }
    }

    currentLines.push(trimmed);
    prev = line;
  }
  flush();

  return paragraphs.join('\n\n').trim();
}

async function resolveDestPage(
  doc: PDFDocumentProxy,
  dest: string | unknown[] | null,
): Promise<number | null> {
  if (!dest) return null;
  try {
    const resolved = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || resolved.length === 0) return null;
    const ref = resolved[0];
    if (typeof ref === 'number') {
      return ref >= 0 && ref < doc.numPages ? ref + 1 : null;
    }
    if (isRecord(ref)) {
      const idx = await doc.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
      return idx >= 0 && idx < doc.numPages ? idx + 1 : null;
    }
    return null;
  } catch {
    return null;
  }
}

async function resolveOutline(
  doc: PDFDocumentProxy,
  items: OutlineItem[],
): Promise<ResolvedOutlineNode[]> {
  const nodes: ResolvedOutlineNode[] = [];
  for (const item of items) {
    const rawTitle = (item.title ?? '').replace(/\s+/g, ' ').trim();
    if (!rawTitle || SKIP_OUTLINE_RE.test(rawTitle)) continue;
    const pageNumber = await resolveDestPage(doc, item.dest);
    const children = item.items?.length ? await resolveOutline(doc, item.items) : [];
    if (pageNumber === null) {
      if (children.length > 0) {
        nodes.push(...children);
      }
      continue;
    }
    nodes.push({
      rawTitle,
      title: stripHeadingNumber(rawTitle) || rawTitle,
      pageNumber,
      children,
    });
  }
  return nodes;
}

function linesInPageRange(pages: PdfPageData[], startPage: number, endPage: number): TextLine[] {
  const out: TextLine[] = [];
  for (const page of pages) {
    if (page.pageNumber >= startPage && page.pageNumber <= endPage) {
      out.push(...page.lines);
    }
  }
  return out;
}

function buildFromOutline(
  pages: PdfPageData[],
  outline: ResolvedOutlineNode[],
  totalPages: number,
): RawChapterDraft[] {
  const sorted = [...outline].sort((a, b) => a.pageNumber - b.pageNumber);
  const chapters: RawChapterDraft[] = [];

  for (let i = 0; i < sorted.length; i += 1) {
    const node = sorted[i]!;
    const nextNode = sorted[i + 1];
    const chapterStart = node.pageNumber;
    const chapterEnd = nextNode
      ? Math.max(chapterStart, nextNode.pageNumber - (nextNode.pageNumber > chapterStart ? 1 : 0))
      : totalPages;

    const validChildren = node.children
      .filter((c) => c.pageNumber >= chapterStart && c.pageNumber <= chapterEnd)
      .sort((a, b) => a.pageNumber - b.pageNumber);

    if (validChildren.length > 0) {
      const firstChildStart = validChildren[0]!.pageNumber;
      const introLines =
        firstChildStart > chapterStart
          ? linesInPageRange(pages, chapterStart, firstChildStart - 1)
          : [];
      const sections: RawSectionDraft[] = validChildren.map((child, idx) => {
        const nextChild = validChildren[idx + 1];
        const secStart = child.pageNumber;
        const secEnd = nextChild
          ? Math.max(secStart, nextChild.pageNumber - (nextChild.pageNumber > secStart ? 1 : 0))
          : chapterEnd;
        const md = linesToMarkdown(linesInPageRange(pages, secStart, secEnd));
        return {
          title: child.title,
          intro: md,
        };
      });
      chapters.push({
        title: node.title,
        intro: linesToMarkdown(introLines),
        sections,
      });
    } else {
      const md = linesToMarkdown(linesInPageRange(pages, chapterStart, chapterEnd));
      const chunks = splitIntoReadableSections(md, { titlePrefix: 'Section' });
      chapters.push({
        title: node.title,
        sections: chunks.map((chunk) => ({ title: chunk.title, intro: chunk.markdown })),
      });
    }
  }

  return chapters.filter((ch) => ch.sections.some((s) => s.intro.trim().length > 0));
}

function classifyLine(
  line: TextLine,
  bodySize: number,
): 'chapter' | 'section' | 'subsection' | null {
  const text = line.text.trim();
  if (!text || text.length > 140) return null;
  // Avoid classifying full prose sentences as headings unless explicitly numbered.
  const endsWithSentencePunct = /[,;]$/.test(text);
  if (endsWithSentencePunct) return null;

  if (
    CHAPTER_HEADING_RE.test(text) &&
    (line.fontSize >= bodySize * 1.04 || line.isBold || text.length <= 80)
  ) {
    return 'chapter';
  }
  if (SUBSECTION_NUMBER_RE.test(text) && text.length <= 120) {
    return 'subsection';
  }
  if (SECTION_NUMBER_RE.test(text) && text.length <= 120) {
    return 'section';
  }
  if (line.fontSize >= bodySize * 1.45 && text.length <= 110 && !/\.$/.test(text)) {
    return 'chapter';
  }
  if (line.fontSize >= bodySize * 1.18 && text.length <= 110 && !/\.$/.test(text)) {
    return 'section';
  }
  return null;
}

function buildFromHeadings(pages: PdfPageData[], bodySize: number): RawChapterDraft[] {
  const allLines = pages.flatMap((p) => p.lines);
  type Block = {
    kind: 'chapter' | 'section' | 'subsection';
    rawTitle: string;
    title: string;
    lines: TextLine[];
  };
  const blocks: Block[] = [];
  const leadingLines: TextLine[] = [];
  let current: Block | null = null;

  for (const line of allLines) {
    const kind = classifyLine(line, bodySize);
    if (kind) {
      if (current) blocks.push(current);
      current = {
        kind,
        rawTitle: line.text,
        title: stripHeadingNumber(line.text) || line.text,
        lines: [],
      };
      continue;
    }
    if (current) {
      current.lines.push(line);
    } else {
      leadingLines.push(line);
    }
  }
  if (current) blocks.push(current);

  const chapterCount = blocks.filter((b) => b.kind === 'chapter').length;
  const sectionCount = blocks.filter((b) => b.kind === 'section').length;
  if (chapterCount === 0 && sectionCount === 0) {
    return [];
  }

  const chapters: RawChapterDraft[] = [];
  let activeChapter: RawChapterDraft | null = null;
  let activeSection: RawSectionDraft | null = null;

  const ensureChapter = (title: string) => {
    activeChapter = { title, intro: '', sections: [] };
    chapters.push(activeChapter);
    activeSection = null;
    return activeChapter;
  };

  for (const block of blocks) {
    const md = linesToMarkdown(block.lines);
    if (block.kind === 'chapter') {
      const ch = ensureChapter(block.title);
      ch.intro = md;
    } else if (block.kind === 'section') {
      const ch = activeChapter ?? ensureChapter('Chapter 1');
      activeSection = { title: block.title, intro: md, subsections: [] };
      ch.sections.push(activeSection);
    } else {
      const ch = activeChapter ?? ensureChapter('Chapter 1');
      if (!activeSection) {
        activeSection = { title: block.title, intro: md, subsections: [] };
        ch.sections.push(activeSection);
      } else {
        activeSection.subsections = activeSection.subsections ?? [];
        activeSection.subsections.push({ title: block.title, markdown: md });
      }
    }
  }

  // Fold any leading prose into the first chapter intro if substantial.
  const leadingMd = linesToMarkdown(leadingLines);
  if (leadingMd && chapters.length > 0 && countWords(leadingMd) >= 20) {
    const first = chapters[0]!;
    first.intro = [leadingMd, first.intro].filter(Boolean).join('\n\n');
  }

  // Ensure every chapter has at least one non-empty section.
  const normalized: RawChapterDraft[] = [];
  for (const ch of chapters) {
    const nonEmpty = ch.sections.filter(
      (s) =>
        s.intro.trim().length > 0 ||
        (s.subsections ?? []).some((sub) => sub.markdown.trim().length > 0),
    );
    if (nonEmpty.length > 0) {
      normalized.push({ ...ch, sections: nonEmpty });
    } else if (ch.intro && ch.intro.trim().length > 0) {
      const chunks = splitIntoReadableSections(ch.intro, { titlePrefix: 'Section' });
      normalized.push({
        title: ch.title,
        intro: '',
        sections: chunks.map((chunk) => ({ title: chunk.title, intro: chunk.markdown })),
      });
    }
  }

  return normalized;
}

function buildFallbackChunks(pages: PdfPageData[]): RawChapterDraft[] {
  const nonEmptyPages = pages.filter((p) => p.lines.length > 0);
  if (nonEmptyPages.length === 0) return [];

  const PAGES_PER_CHAPTER = 12;
  const chapters: RawChapterDraft[] = [];

  for (let start = 0; start < nonEmptyPages.length; start += PAGES_PER_CHAPTER) {
    const slice = nonEmptyPages.slice(start, start + PAGES_PER_CHAPTER);
    const md = linesToMarkdown(slice.flatMap((p) => p.lines));
    if (!md.trim()) continue;
    const chapterIndex = Math.floor(start / PAGES_PER_CHAPTER) + 1;
    const chunks = splitIntoReadableSections(md, { targetWords: 1500, titlePrefix: 'Section' });
    chapters.push({
      title: `Chapter ${chapterIndex}`,
      sections: chunks.map((chunk) => ({ title: chunk.title, intro: chunk.markdown })),
    });
  }

  return chapters;
}

/**
 * Parses a PDF textbook into a structured ParsedBookDraft using:
 * 1. Embedded PDF outline/bookmarks when usable
 * 2. Font-size & heading-regex analysis
 * 3. Page/word-count chunking fallback
 */
export async function parsePdfTextbook(
  bytes: Uint8Array,
  options: PdfParseOptions = {},
): Promise<ParsedBookDraft> {
  const warnings: string[] = [];
  const dataCopy = new Uint8Array(bytes);

  const loadingTask = getDocument({
    data: dataCopy,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });

  try {
    const doc = await loadingTask.promise;
    const rawPages = await extractPageLines(doc);
    const rawText = rawPages
      .flatMap((p) => p.lines.map((l) => l.text))
      .join(' ')
      .trim();

    if (rawText.replace(/\s+/g, '').length < 40 || countWords(rawText) < 8) {
      throw new Error('This PDF appears to contain scanned images with no extractable text.');
    }

    const pages = stripRepeatedChrome(rawPages);
    const bodySize = estimateBodyFontSize(pages);

    let metaTitle = '';
    let metaAuthor = '';
    let metaSubject = '';
    try {
      const meta = await doc.getMetadata();
      const info = isRecord(meta.info) ? meta.info : {};
      metaTitle = typeof info.Title === 'string' ? info.Title.trim() : '';
      metaAuthor = typeof info.Author === 'string' ? info.Author.trim() : '';
      metaSubject = typeof info.Subject === 'string' ? info.Subject.trim() : '';
    } catch {
      // Metadata is optional; continue without it.
    }

    const title =
      options.title?.trim() ||
      metaTitle ||
      (options.fileName ? deriveTitleFromFileName(options.fileName) : 'Untitled PDF');
    const author = options.author?.trim() || metaAuthor;
    const subtitle = options.subtitle?.trim() || '';
    const description = options.description?.trim() || metaSubject;

    let chapters: RawChapterDraft[] = [];

    // Strategy 1: PDF outline/bookmarks
    try {
      const rawOutline = (await doc.getOutline()) as OutlineItem[] | null;
      if (rawOutline && rawOutline.length > 0) {
        const resolved = await resolveOutline(doc, rawOutline);
        if (resolved.length > 0) {
          chapters = buildFromOutline(pages, resolved, doc.numPages);
        }
      }
    } catch {
      warnings.push('Could not read the embedded PDF outline; falling back to heading detection.');
    }

    // Strategy 2: Font-size & heading-regex analysis
    if (chapters.length === 0) {
      chapters = buildFromHeadings(pages, bodySize);
    }

    // Strategy 3: Flat chunking fallback
    if (chapters.length === 0) {
      chapters = buildFallbackChunks(pages);
      warnings.push(
        'No table of contents or headings were detected in this PDF; content was grouped into chapters and sections automatically. You can edit the outline afterward.',
      );
    }

    return buildBookDraft({
      title,
      author,
      subtitle,
      description,
      sourceKind: 'pdf',
      accent: options.accent,
      chapters,
      glossary: [],
      warnings,
    });
  } finally {
    await loadingTask.destroy();
  }
}

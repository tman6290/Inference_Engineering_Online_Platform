import { countWords, firstSectionUsing, readingMinutes, slugify } from '../../book/parse';

export type BookSourceKind = 'builtin' | 'pdf' | 'epub' | 'markdown';

export type BookAccent = 'emerald' | 'amber' | 'cobalt' | 'crimson' | 'violet' | 'teal';

export interface ParsedSubsectionDraft {
  number: string;
  title: string;
  markdown: string;
}

export interface ParsedSectionDraft {
  number: string;
  slug: string;
  title: string;
  summary: string;
  intro: string;
  subsections: ParsedSubsectionDraft[];
  wordCount: number;
  readingMinutes: number;
  boldTerms: string[];
}

export interface ParsedChapterDraft {
  number: number;
  slug: string;
  title: string;
  summary: string;
  intro: string;
  sections: ParsedSectionDraft[];
}

export interface ParsedGlossaryDraft {
  term: string;
  slug: string;
  definition: string;
  sectionNumber: string | null;
}

export interface ParsedBookDraft {
  title: string;
  author: string;
  subtitle: string;
  description: string;
  sourceKind: BookSourceKind;
  accent: BookAccent;
  coverDataUrl?: string | null;
  chapters: ParsedChapterDraft[];
  glossary: ParsedGlossaryDraft[];
  warnings: string[];
}

export interface RawSubsectionDraft {
  title: string;
  markdown: string;
}

export interface RawSectionDraft {
  title: string;
  intro: string;
  subsections?: RawSubsectionDraft[];
  summary?: string;
}

export interface RawChapterDraft {
  title: string;
  intro?: string;
  summary?: string;
  sections: RawSectionDraft[];
}

export interface RawGlossaryDraft {
  term: string;
  definition: string;
  sectionNumber?: string | null;
}

export { countWords, readingMinutes };

function clampText(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : trimmed.slice(0, max).trimEnd();
}

export function cleanSlug(input: string, fallback = 'item'): string {
  const base = slugify(input)
    .slice(0, 80)
    .replace(/^-+|-+$/g, '');
  return base || fallback;
}

export function makeUniqueSlug(input: string, used: Set<string>, fallback = 'item'): string {
  const base = cleanSlug(input, fallback);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  used.add(unique);
  return unique;
}

export function stripHeadingNumber(title: string): string {
  return title
    .replace(/^(?:chapter|part)\s+(?:\d+|[ivxlcdm]+)\s*[:.–—-]\s*/i, '')
    .replace(/^\d+(?:\.\d+)*\.?\s+/, '')
    .trim();
}

export function stripMarkdownForSummary(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** First concise 1-2 sentences, capped at maxChars (default 240). */
export function summarizeText(text: string, maxChars = 240): string {
  const plain = stripMarkdownForSummary(text);
  if (!plain) return '';
  if (plain.length <= maxChars) return plain;

  const sentences = plain.match(/[^.!?]+[.!?]+(?:\s|$)/g);
  if (sentences && sentences.length > 0) {
    let summary = '';
    for (const raw of sentences.slice(0, 2)) {
      const sentence = raw.trim();
      const candidate = summary ? `${summary} ${sentence}` : sentence;
      if (candidate.length <= maxChars) {
        summary = candidate;
      } else {
        break;
      }
    }
    if (summary) return summary;
  }

  const sliced = plain.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = sliced.lastIndexOf(' ');
  const cutoff = lastSpace > maxChars * 0.5 ? lastSpace : sliced.length;
  return `${sliced.slice(0, cutoff).trimEnd()}…`;
}

/** Extracts unique bold terms (`**term**`) outside fenced code blocks. */
export function extractBoldTerms(markdown: string): string[] {
  const withoutCode = markdown.replace(/```[\s\S]*?```/g, ' ');
  const terms = new Set<string>();
  for (const match of withoutCode.matchAll(/\*\*([^*\n]{2,80})\*\*/g)) {
    const cleaned = (match[1] ?? '')
      .trim()
      .replace(/[:.,;!?]+$/, '')
      .trim();
    if (cleaned.length >= 2) {
      terms.add(cleaned);
    }
  }
  return [...terms];
}

const STANDALONE_PAGE_NUMBER =
  /^(?:page\s+\d+(?:\s+of\s+\d+)?|[-–—•|]*\s*\d{1,4}\s*[-–—•|]*|\d{1,4}\s*\/\s*\d{1,4})$/i;

function normalizeChromeLine(line: string): string {
  return line.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isStandalonePageNumber(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return STANDALONE_PAGE_NUMBER.test(trimmed);
}

/** Joins hyphenated line breaks like "optimi-\nzation" -> "optimization". */
export function joinHyphenatedLineBreaks(text: string): string {
  return text
    .replace(/([a-zA-Z]{2,})[-‐‑]\r?\n([a-z]{2,})/g, '$1$2')
    .replace(/([a-zA-Z]{2,})[-‐‑]\s*\r?\n\s*([a-z]{2,})/g, '$1$2');
}

/**
 * Strips repeated running headers/footers across pages (matching normalized top/bottom lines)
 * and removes standalone page numbers.
 */
export function cleanPdfPages(pages: string[]): string[] {
  const normalizedCounts = new Map<string, number>();
  const nonEmptyPages = pages.filter((p) => p.trim().length > 0).length;
  const threshold = nonEmptyPages >= 3 ? Math.max(3, Math.ceil(nonEmptyPages * 0.45)) : Infinity;

  if (nonEmptyPages >= 3) {
    for (const page of pages) {
      const lines = page
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const candidates = new Set<string>();
      for (const edge of [...lines.slice(0, 2), ...lines.slice(-2)]) {
        if (edge.length <= 120 && !isStandalonePageNumber(edge)) {
          candidates.add(normalizeChromeLine(edge));
        }
      }
      for (const key of candidates) {
        normalizedCounts.set(key, (normalizedCounts.get(key) ?? 0) + 1);
      }
    }
  }

  return pages.map((page) => {
    const rawLines = page.replace(/\r\n/g, '\n').split('\n');
    const kept: string[] = [];
    const nonEmptyIndices: number[] = [];
    rawLines.forEach((line, idx) => {
      if (line.trim()) nonEmptyIndices.push(idx);
    });
    const edgeIndices = new Set([...nonEmptyIndices.slice(0, 2), ...nonEmptyIndices.slice(-2)]);

    rawLines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed) {
        kept.push('');
        return;
      }
      if (isStandalonePageNumber(trimmed)) return;
      if (edgeIndices.has(idx)) {
        const key = normalizeChromeLine(trimmed);
        if ((normalizedCounts.get(key) ?? 0) >= threshold) return;
      }
      kept.push(line);
    });

    return joinHyphenatedLineBreaks(kept.join('\n'))
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  });
}

/**
 * Cleans extracted PDF text: joins hyphenated line breaks, strips standalone page numbers,
 * and removes repeated running headers/footers (works on form-feed separated pages or plain text).
 */
export function cleanPdfText(text: string): string {
  if (text.includes('\f')) {
    return cleanPdfPages(text.split('\f')).filter(Boolean).join('\n\n');
  }

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const freq = new Map<string, number>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length > 90 || isStandalonePageNumber(trimmed)) continue;
    const key = normalizeChromeLine(trimmed);
    freq.set(key, (freq.get(key) ?? 0) + 1);
  }

  const filtered = lines.filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (isStandalonePageNumber(trimmed)) return false;
    const key = normalizeChromeLine(trimmed);
    if (trimmed.length <= 90 && (freq.get(key) ?? 0) >= 3) {
      return false;
    }
    return true;
  });

  return joinHyphenatedLineBreaks(filtered.join('\n'))
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export interface SplitSectionsOptions {
  targetWords?: number;
  minWords?: number;
  maxWords?: number;
  titlePrefix?: string;
}

/** Splits long unstructured text into ~1200-2200 word sections on paragraph/heading boundaries. */
export function splitIntoReadableSections(
  text: string,
  options: SplitSectionsOptions = {},
): { title: string; markdown: string }[] {
  const targetWords = options.targetWords ?? 1600;
  const maxWords = options.maxWords ?? 2200;
  const titlePrefix = options.titlePrefix ?? 'Part';

  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const totalWords = countWords(normalized);
  if (totalWords <= maxWords) {
    return [
      { title: deriveSectionTitleFromText(normalized, `${titlePrefix} 1`), markdown: normalized },
    ];
  }

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[][] = [];
  let current: string[] = [];
  let currentWords = 0;

  for (const para of paragraphs) {
    const paraWords = countWords(para);
    const isHeadingLike = /^#{1,4}\s+\S/.test(para);

    const shouldBreak =
      current.length > 0 &&
      ((isHeadingLike && currentWords >= Math.round(targetWords * 0.55)) ||
        currentWords + paraWords > maxWords ||
        currentWords >= targetWords);

    if (shouldBreak) {
      chunks.push(current);
      current = [para];
      currentWords = paraWords;
    } else {
      current.push(para);
      currentWords += paraWords;
    }
  }

  if (current.length > 0) {
    // Merge a tiny trailing tail into the previous chunk when reasonable.
    const minTail = options.minWords ?? 250;
    if (chunks.length > 0 && currentWords < minTail) {
      const prev = chunks[chunks.length - 1]!;
      if (countWords(prev.join('\n\n')) + currentWords <= Math.round(maxWords * 1.25)) {
        prev.push(...current);
      } else {
        chunks.push(current);
      }
    } else {
      chunks.push(current);
    }
  }

  return chunks.map((chunk, index) => {
    const markdown = chunk.join('\n\n').trim();
    const firstPara = chunk[0] ?? '';
    const headingMatch = /^#{1,4}\s+(.+)$/.exec(firstPara);
    const title = headingMatch
      ? stripHeadingNumber(headingMatch[1]!.trim()) || `${titlePrefix} ${index + 1}`
      : `${titlePrefix} ${index + 1}`;
    return { title, markdown };
  });
}

function deriveSectionTitleFromText(text: string, fallback: string): string {
  const firstLine =
    text
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() ?? '';
  const headingMatch = /^#{1,4}\s+(.+)$/.exec(firstLine);
  if (headingMatch) {
    const cleaned = stripHeadingNumber(headingMatch[1]!.trim());
    if (cleaned) return cleaned;
  }
  return fallback;
}

export function naturalSortFiles<T extends { name: string }>(files: T[]): T[] {
  return [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
  );
}

export function deriveTitleFromFileName(fileName: string): string {
  const base = fileName.split('/').pop() ?? fileName;
  const withoutExt = base.replace(/\.(md|markdown|txt|pdf|epub)$/i, '');
  const withoutPrefix = withoutExt.replace(/^\d+[\s._-]+/, '');
  const spaced = (withoutPrefix || withoutExt).replace(/[-_]+/g, ' ').trim();
  if (!spaced) return 'Untitled';
  return spaced.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Normalizes raw chapters/sections/glossary into a validated ParsedBookDraft. */
export function buildBookDraft(input: {
  title: string;
  author?: string;
  subtitle?: string;
  description?: string;
  sourceKind: BookSourceKind;
  accent?: BookAccent;
  chapters: RawChapterDraft[];
  glossary?: RawGlossaryDraft[];
  warnings?: string[];
}): ParsedBookDraft {
  const warnings = [...(input.warnings ?? [])];
  const usedChapterSlugs = new Set<string>();
  const usedSectionSlugs = new Set<string>();
  const chapters: ParsedChapterDraft[] = [];

  let chapterIndex = 0;
  for (const rawChapter of input.chapters) {
    const nonEmptySections = rawChapter.sections.filter(
      (sec) =>
        sec.intro.trim().length > 0 ||
        (sec.subsections ?? []).some((sub) => sub.markdown.trim().length > 0),
    );
    const chapterIntro = (rawChapter.intro ?? '').trim();
    if (nonEmptySections.length === 0 && !chapterIntro) {
      continue;
    }

    chapterIndex += 1;
    const chapterNumber = chapterIndex;
    const chapterTitle = clampText(rawChapter.title.trim() || `Chapter ${chapterNumber}`, 200);
    const chapterSlug = makeUniqueSlug(chapterTitle, usedChapterSlugs, `chapter-${chapterNumber}`);

    const sectionsSource: RawSectionDraft[] =
      nonEmptySections.length > 0
        ? nonEmptySections
        : [{ title: chapterTitle, intro: chapterIntro }];

    const sections: ParsedSectionDraft[] = sectionsSource.map((rawSection, secIdx) => {
      const sectionNumber = `${chapterNumber}.${secIdx + 1}`;
      const sectionTitle = clampText(rawSection.title.trim() || `Section ${sectionNumber}`, 200);
      const sectionSlug = makeUniqueSlug(
        sectionTitle,
        usedSectionSlugs,
        `section-${chapterNumber}-${secIdx + 1}`,
      );

      const subsections: ParsedSubsectionDraft[] = (rawSection.subsections ?? [])
        .filter((sub) => sub.markdown.trim().length > 0 || sub.title.trim().length > 0)
        .map((sub, subIdx) => ({
          number: `${sectionNumber}.${subIdx + 1}`,
          title: clampText(sub.title.trim() || `Part ${subIdx + 1}`, 200),
          markdown: sub.markdown.trim(),
        }));

      const intro = rawSection.intro.trim();
      const combinedText = [
        intro,
        ...subsections.map((sub) => `### ${sub.title}\n\n${sub.markdown}`),
      ]
        .filter(Boolean)
        .join('\n\n');
      const wordCount = countWords(combinedText);
      const summary = clampText(
        rawSection.summary?.trim() || summarizeText(intro || combinedText) || sectionTitle,
        500,
      );

      return {
        number: sectionNumber,
        slug: sectionSlug,
        title: sectionTitle,
        summary,
        intro,
        subsections,
        wordCount,
        readingMinutes: readingMinutes(wordCount),
        boldTerms: extractBoldTerms(combinedText),
      };
    });

    const summary = clampText(
      rawChapter.summary?.trim() ||
        summarizeText(chapterIntro || sections[0]?.summary || sections[0]?.intro || '') ||
        chapterTitle,
      500,
    );

    chapters.push({
      number: chapterNumber,
      slug: chapterSlug,
      title: chapterTitle,
      summary,
      intro: chapterIntro,
      sections,
    });
  }

  // Link glossary entries and deduplicate by slug.
  const searchSections = chapters.flatMap((chapter) =>
    chapter.sections.map((section) => ({
      number: section.number,
      title: section.title,
      text: [section.intro, ...section.subsections.map((sub) => `${sub.title}\n${sub.markdown}`)]
        .filter(Boolean)
        .join('\n\n'),
    })),
  );

  const seenGlossarySlugs = new Set<string>();
  const glossary: ParsedGlossaryDraft[] = [];
  for (const rawTerm of input.glossary ?? []) {
    const term = clampText(rawTerm.term, 120);
    const definition = rawTerm.definition.replace(/\s+/g, ' ').trim();
    if (!term || !definition) continue;
    const slug = cleanSlug(term, 'term');
    if (seenGlossarySlugs.has(slug)) continue;
    seenGlossarySlugs.add(slug);
    glossary.push({
      term,
      slug,
      definition,
      sectionNumber: rawTerm.sectionNumber ?? firstSectionUsing(term, searchSections),
    });
  }

  const description = clampText(
    input.description?.trim() ||
      summarizeText(chapters[0]?.intro || chapters[0]?.sections[0]?.summary || '') ||
      '',
    800,
  );

  return {
    title: clampText(input.title.trim() || 'Untitled Textbook', 180),
    author: clampText(input.author ?? '', 120),
    subtitle: clampText(input.subtitle ?? '', 240),
    description,
    sourceKind: input.sourceKind,
    accent: input.accent ?? 'emerald',
    chapters,
    glossary,
    warnings,
  };
}

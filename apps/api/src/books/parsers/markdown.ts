import {
  buildBookDraft,
  deriveTitleFromFileName,
  naturalSortFiles,
  splitIntoReadableSections,
  stripHeadingNumber,
  type BookAccent,
  type ParsedBookDraft,
  type RawChapterDraft,
  type RawGlossaryDraft,
  type RawSectionDraft,
  type RawSubsectionDraft,
} from './types';

export interface MarkdownFileInput {
  name: string;
  content: string;
}

export interface MarkdownParseOverrides {
  title?: string;
  author?: string;
  subtitle?: string;
  description?: string;
  accent?: BookAccent;
}

interface Frontmatter {
  title?: string;
  author?: string;
  subtitle?: string;
  description?: string;
  body: string;
}

interface HeadingNode {
  level: number;
  title: string;
  rawTitle: string;
  body: string;
}

const GLOSSARY_FILE_RE = /(?:^|\/|[-_])glossary(?:[-_.]|$)/i;
const GLOSSARY_TITLE_RE = /^(?:appendix\s+[a-z0-9]+[:.–—-]\s*)?glossary\b/i;
const CHAPTER_LIKE_RE = /^(?:chapter|part)\s+(?:\d+|[ivxlcdm]+)\b/i;

function extractFrontmatter(markdown: string): Frontmatter {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (!match) {
    return { body: normalized };
  }
  const meta: Frontmatter = { body: normalized.slice(match[0].length) };
  for (const line of match[1]!.split('\n')) {
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const key = kv[1]!.toLowerCase();
    const val = kv[2]!.trim().replace(/^["']|["']$/g, '');
    if (!val) continue;
    if (key === 'title') meta.title = val;
    if (key === 'author') meta.author = val;
    if (key === 'subtitle') meta.subtitle = val;
    if (key === 'description') meta.description = val;
  }
  return meta;
}

/** Splits Markdown into heading blocks while ignoring headings inside fenced code blocks. */
function scanHeadings(markdown: string): { preamble: string; blocks: HeadingNode[] } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const preambleLines: string[] = [];
  const blocks: { level: number; rawTitle: string; lines: string[] }[] = [];
  let inFence = false;
  let fenceChar = '';
  let current: { level: number; rawTitle: string; lines: string[] } | null = null;

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
    }

    if (!inFence) {
      const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
      if (headingMatch) {
        if (current) blocks.push(current);
        current = {
          level: headingMatch[1]!.length,
          rawTitle: headingMatch[2]!.trim(),
          lines: [],
        };
        continue;
      }
    }

    if (current) {
      current.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }

  if (current) blocks.push(current);

  return {
    preamble: preambleLines.join('\n').trim(),
    blocks: blocks.map((b) => ({
      level: b.level,
      rawTitle: b.rawTitle,
      title: stripHeadingNumber(b.rawTitle) || b.rawTitle,
      body: b.lines.join('\n').trim(),
    })),
  };
}

/** Extracts `**Term:** definition` (or `- **Term**: definition` / `**Term** - definition`) entries. */
export function extractGlossaryEntries(markdown: string): RawGlossaryDraft[] {
  const entries: RawGlossaryDraft[] = [];
  const normalized = markdown.replace(/\r\n/g, '\n').trim();
  if (!normalized) return entries;

  const chunks = normalized.split(/\n\s*\n/);
  for (const chunk of chunks) {
    const lines = chunk
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    // Bullet list of terms in a single block (no blank lines between bullets)
    const allBullets = lines.every((l) => /^[-*+]\s+\*\*/.test(l));
    if (allBullets) {
      for (const line of lines) {
        const parsed = parseGlossaryLine(line.replace(/^[-*+]\s+/, ''));
        if (parsed) entries.push(parsed);
      }
      continue;
    }

    const joined = lines.join(' ');
    const parsed = parseGlossaryLine(joined);
    if (parsed) entries.push(parsed);
  }

  return entries;
}

function parseGlossaryLine(text: string): RawGlossaryDraft | null {
  const match = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text.trim());
  if (!match) return null;
  const term = match[1]!.replace(/[:–—-]+$/, '').trim();
  const definition = match[2]!.replace(/^[:–—-]\s*/, '').trim();
  if (!term || !definition) return null;
  return { term, definition };
}

function buildSectionFromNodes(
  title: string,
  intro: string,
  subNodes: HeadingNode[],
): RawSectionDraft {
  const subsections: RawSubsectionDraft[] = [];
  for (const node of subNodes) {
    subsections.push({
      title: node.title,
      markdown: node.body,
    });
  }
  return {
    title,
    intro: intro.trim(),
    subsections,
  };
}

/**
 * Parses a slice of heading blocks into sections (at `sectionLevel`) and subsections
 * (at any deeper level). Any prose before the first section is returned as `intro`.
 */
function parseChapterBlocks(
  preamble: string,
  blocks: HeadingNode[],
  sectionLevel: number,
): { intro: string; sections: RawSectionDraft[]; glossary: RawGlossaryDraft[] } {
  const glossary: RawGlossaryDraft[] = [];
  const introParts: string[] = [];
  if (preamble.trim()) introParts.push(preamble.trim());

  const sections: RawSectionDraft[] = [];
  let currentSection: {
    title: string;
    rawTitle: string;
    introParts: string[];
    subs: HeadingNode[];
  } | null = null;

  const flushSection = () => {
    if (!currentSection) return;
    const rawSubText = currentSection.subs.map((s) => `### ${s.title}\n\n${s.body}`).join('\n\n');
    const combined = [...currentSection.introParts, rawSubText].filter(Boolean).join('\n\n');
    if (
      GLOSSARY_TITLE_RE.test(currentSection.rawTitle) ||
      GLOSSARY_TITLE_RE.test(currentSection.title)
    ) {
      const parsed = extractGlossaryEntries(combined);
      if (parsed.length > 0) {
        glossary.push(...parsed);
        currentSection = null;
        return;
      }
    }
    sections.push(
      buildSectionFromNodes(
        currentSection.title,
        currentSection.introParts.join('\n\n'),
        currentSection.subs,
      ),
    );
    currentSection = null;
  };

  for (const block of blocks) {
    if (block.level <= sectionLevel) {
      flushSection();
      currentSection = {
        title: block.title,
        rawTitle: block.rawTitle,
        introParts: block.body ? [block.body] : [],
        subs: [],
      };
    } else if (currentSection) {
      if (block.level === sectionLevel + 1) {
        currentSection.subs.push({ ...block });
      } else {
        // Nest deeper headings directly as markdown inside the last subsection or intro.
        const prefix = '#'.repeat(Math.min(block.level, 6));
        const rendered = `${prefix} ${block.rawTitle}${block.body ? `\n\n${block.body}` : ''}`;
        const lastSub = currentSection.subs[currentSection.subs.length - 1];
        if (lastSub) {
          lastSub.body = [lastSub.body, rendered].filter(Boolean).join('\n\n');
        } else {
          currentSection.introParts.push(rendered);
        }
      }
    } else {
      const prefix = '#'.repeat(Math.min(block.level, 6));
      const rendered = `${prefix} ${block.rawTitle}${block.body ? `\n\n${block.body}` : ''}`;
      introParts.push(rendered);
    }
  }
  flushSection();

  return {
    intro: introParts.join('\n\n').trim(),
    sections,
    glossary,
  };
}

function parseSingleMarkdownFile(
  file: MarkdownFileInput,
  overrides: MarkdownParseOverrides,
): ParsedBookDraft {
  const warnings: string[] = [];
  const fm = extractFrontmatter(file.content);
  const { preamble, blocks } = scanHeadings(fm.body);

  const h1s = blocks.filter((b) => b.level === 1);
  const h2s = blocks.filter((b) => b.level === 2);
  const h3s = blocks.filter((b) => b.level === 3);

  const glossary: RawGlossaryDraft[] = [];
  const chapters: RawChapterDraft[] = [];

  let bookTitle = overrides.title?.trim() || fm.title || '';

  // Case 1: No H1/H2/H3 headings -> chunk flat unstructured Markdown into Chapter 1 sections.
  if (h1s.length === 0 && h2s.length === 0 && h3s.length === 0) {
    bookTitle ||= deriveTitleFromFileName(file.name);
    const fullText = [
      preamble,
      ...blocks.map((b) => `${'#'.repeat(b.level)} ${b.rawTitle}\n\n${b.body}`.trim()),
    ]
      .filter(Boolean)
      .join('\n\n');
    const chunks = splitIntoReadableSections(fullText, { titlePrefix: 'Section' });
    chapters.push({
      title: bookTitle,
      sections: chunks.map((chunk) => ({ title: chunk.title, intro: chunk.markdown })),
    });
    if (chunks.length > 1) {
      warnings.push(
        'No headings were found in this Markdown file; content was split into readable sections automatically.',
      );
    }
    return buildBookDraft({
      title: bookTitle,
      author: overrides.author ?? fm.author,
      subtitle: overrides.subtitle ?? fm.subtitle,
      description: overrides.description ?? fm.description,
      sourceKind: 'markdown',
      accent: overrides.accent,
      chapters,
      glossary,
      warnings,
    });
  }

  // Case 2: Multiple H1 headings -> each H1 is a Chapter, H2 is a Section, H3 is a Subsection.
  if (h1s.length > 1) {
    bookTitle ||= deriveTitleFromFileName(file.name);
    let currentChapter: {
      rawTitle: string;
      title: string;
      preamble: string;
      blocks: HeadingNode[];
    } | null = null;

    const flushChapter = () => {
      if (!currentChapter) return;
      if (
        GLOSSARY_TITLE_RE.test(currentChapter.rawTitle) ||
        GLOSSARY_TITLE_RE.test(currentChapter.title)
      ) {
        const raw = [currentChapter.preamble, ...currentChapter.blocks.map((b) => b.body)]
          .filter(Boolean)
          .join('\n\n');
        const entries = extractGlossaryEntries(raw);
        if (entries.length > 0) {
          glossary.push(...entries);
          currentChapter = null;
          return;
        }
      }
      const parsed = parseChapterBlocks(currentChapter.preamble, currentChapter.blocks, 2);
      glossary.push(...parsed.glossary);
      const sections =
        parsed.sections.length > 0
          ? parsed.sections
          : splitIntoReadableSections(parsed.intro, { titlePrefix: 'Section' }).map((c) => ({
              title: c.title,
              intro: c.markdown,
            }));
      chapters.push({
        title: currentChapter.title,
        intro: parsed.sections.length > 0 ? parsed.intro : '',
        sections,
      });
      currentChapter = null;
    };

    for (const block of blocks) {
      if (block.level === 1) {
        flushChapter();
        currentChapter = {
          rawTitle: block.rawTitle,
          title: block.title,
          preamble: block.body,
          blocks: [],
        };
      } else if (currentChapter) {
        currentChapter.blocks.push(block);
      }
    }
    flushChapter();

    return buildBookDraft({
      title: bookTitle,
      author: overrides.author ?? fm.author,
      subtitle: overrides.subtitle ?? fm.subtitle,
      description: overrides.description ?? fm.description,
      sourceKind: 'markdown',
      accent: overrides.accent,
      chapters,
      glossary,
      warnings,
    });
  }

  // Case 3: 0 or 1 H1 heading.
  let remainingBlocks = blocks;
  let docPreamble = preamble;
  if (h1s.length === 1 && blocks[0]?.level === 1) {
    bookTitle ||= blocks[0].title;
    docPreamble = [preamble, blocks[0].body].filter(Boolean).join('\n\n');
    remainingBlocks = blocks.slice(1);
  }
  bookTitle ||= deriveTitleFromFileName(file.name);

  const topH2s = remainingBlocks.filter((b) => b.level === 2);
  const h2sLookLikeChapters =
    topH2s.length > 0 && topH2s.some((b) => CHAPTER_LIKE_RE.test(b.rawTitle));

  if (h2sLookLikeChapters) {
    // H2 = Chapter, H3 = Section, H4 = Subsection
    let currentChapter: {
      rawTitle: string;
      title: string;
      preamble: string;
      blocks: HeadingNode[];
    } | null = null;

    const flushChapter = () => {
      if (!currentChapter) return;
      if (
        GLOSSARY_TITLE_RE.test(currentChapter.rawTitle) ||
        GLOSSARY_TITLE_RE.test(currentChapter.title)
      ) {
        const raw = [currentChapter.preamble, ...currentChapter.blocks.map((b) => b.body)]
          .filter(Boolean)
          .join('\n\n');
        const entries = extractGlossaryEntries(raw);
        if (entries.length > 0) {
          glossary.push(...entries);
          currentChapter = null;
          return;
        }
      }
      const parsed = parseChapterBlocks(currentChapter.preamble, currentChapter.blocks, 3);
      glossary.push(...parsed.glossary);
      const sections =
        parsed.sections.length > 0
          ? parsed.sections
          : splitIntoReadableSections(parsed.intro, { titlePrefix: 'Section' }).map((c) => ({
              title: c.title,
              intro: c.markdown,
            }));
      chapters.push({
        title: currentChapter.title,
        intro: parsed.sections.length > 0 ? parsed.intro : '',
        sections,
      });
      currentChapter = null;
    };

    for (const block of remainingBlocks) {
      if (block.level === 2) {
        flushChapter();
        currentChapter = {
          rawTitle: block.rawTitle,
          title: block.title,
          preamble: block.body,
          blocks: [],
        };
      } else if (currentChapter) {
        currentChapter.blocks.push(block);
      }
    }
    flushChapter();
  } else if (topH2s.length > 0) {
    // Single Chapter, H2 = Section, H3 = Subsection
    const parsed = parseChapterBlocks(docPreamble, remainingBlocks, 2);
    glossary.push(...parsed.glossary);
    chapters.push({
      title: bookTitle,
      intro: parsed.intro,
      sections: parsed.sections,
    });
  } else if (remainingBlocks.length > 0) {
    // Only H3+ headings inside the single H1
    const parsed = parseChapterBlocks(docPreamble, remainingBlocks, 3);
    glossary.push(...parsed.glossary);
    chapters.push({
      title: bookTitle,
      intro: parsed.intro,
      sections: parsed.sections,
    });
  } else {
    // Only 1 H1 and body text -> chunk body into sections under Chapter 1
    const chunks = splitIntoReadableSections(docPreamble, { titlePrefix: 'Section' });
    chapters.push({
      title: bookTitle,
      sections: chunks.map((chunk) => ({ title: chunk.title, intro: chunk.markdown })),
    });
  }

  return buildBookDraft({
    title: bookTitle,
    author: overrides.author ?? fm.author,
    subtitle: overrides.subtitle ?? fm.subtitle,
    description: overrides.description ?? fm.description,
    sourceKind: 'markdown',
    accent: overrides.accent,
    chapters,
    glossary,
    warnings,
  });
}

function fileDir(name: string): string {
  const parts = name.replace(/\\/g, '/').split('/');
  parts.pop();
  return parts.join('/');
}

/**
 * Parses one or more Markdown files into a structured ParsedBookDraft.
 */
export function parseMarkdownTextbook(
  files: MarkdownFileInput[],
  overrides: MarkdownParseOverrides = {},
): ParsedBookDraft {
  const nonEmpty = files.filter((file) => file.content.trim().length > 0);
  if (nonEmpty.length === 0) {
    throw new Error('No readable Markdown content was provided.');
  }

  const sorted = naturalSortFiles(nonEmpty);
  const glossaryFiles = sorted.filter((f) => GLOSSARY_FILE_RE.test(f.name));
  const contentFiles = sorted.filter((f) => !GLOSSARY_FILE_RE.test(f.name));

  if (contentFiles.length === 0) {
    throw new Error(
      'Only glossary Markdown files were found; please include at least one chapter file.',
    );
  }

  const glossaryFromFiles: RawGlossaryDraft[] = [];
  for (const gf of glossaryFiles) {
    const fm = extractFrontmatter(gf.content);
    const { preamble, blocks } = scanHeadings(fm.body);
    const combined = [preamble, ...blocks.map((b) => b.body)].filter(Boolean).join('\n\n');
    glossaryFromFiles.push(...extractGlossaryEntries(combined));
  }

  // Single content file (plus optional glossary file(s))
  if (contentFiles.length === 1) {
    const draft = parseSingleMarkdownFile(contentFiles[0]!, overrides);
    if (glossaryFromFiles.length > 0) {
      return buildBookDraft({
        ...draft,
        chapters: draft.chapters.map((ch) => ({
          title: ch.title,
          intro: ch.intro,
          summary: ch.summary,
          sections: ch.sections.map((s) => ({
            title: s.title,
            intro: s.intro,
            summary: s.summary,
            subsections: s.subsections.map((sub) => ({ title: sub.title, markdown: sub.markdown })),
          })),
        })),
        glossary: [...draft.glossary, ...glossaryFromFiles],
        warnings: draft.warnings,
      });
    }
    return draft;
  }

  // Multi-file Markdown textbook
  const warnings: string[] = [];
  const chapters: RawChapterDraft[] = [];
  const glossary: RawGlossaryDraft[] = [...glossaryFromFiles];

  let inferredTitle = overrides.title?.trim() || '';
  let inferredAuthor = overrides.author?.trim() || '';
  let inferredSubtitle = overrides.subtitle?.trim() || '';
  let inferredDescription = overrides.description?.trim() || '';

  // Check if files are grouped into chapter subdirectories (e.g. 01-intro/1.1-welcome.md)
  const dirs = new Set(contentFiles.map((f) => fileDir(f.name)));
  const useDirChapters = dirs.size > 1 && [...dirs].every((d) => d.length > 0);

  if (useDirChapters) {
    const byDir = new Map<string, MarkdownFileInput[]>();
    for (const file of contentFiles) {
      const dir = fileDir(file.name);
      const list = byDir.get(dir) ?? [];
      list.push(file);
      byDir.set(dir, list);
    }

    const sortedDirs = [...byDir.keys()].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
    );

    for (const dir of sortedDirs) {
      const chapterFiles = naturalSortFiles(byDir.get(dir)!);
      const chapterTitle = deriveTitleFromFileName(dir);
      const sections: RawSectionDraft[] = [];

      for (const file of chapterFiles) {
        const fm = extractFrontmatter(file.content);
        if (!inferredAuthor && fm.author) inferredAuthor = fm.author;
        const { preamble, blocks } = scanHeadings(fm.body);

        let secTitle = fm.title || deriveTitleFromFileName(file.name);
        let secPreamble = preamble;
        let secBlocks = blocks;
        if (blocks[0]?.level === 1) {
          secTitle = blocks[0].title;
          secPreamble = [preamble, blocks[0].body].filter(Boolean).join('\n\n');
          secBlocks = blocks.slice(1);
        }

        const parsed = parseChapterBlocks(secPreamble, secBlocks, 2);
        glossary.push(...parsed.glossary);
        if (parsed.sections.length > 0) {
          sections.push({
            title: secTitle,
            intro: parsed.intro,
            subsections: parsed.sections.map((s) => ({
              title: s.title,
              markdown: [
                s.intro,
                ...(s.subsections ?? []).map((sub) => `#### ${sub.title}\n\n${sub.markdown}`),
              ]
                .filter(Boolean)
                .join('\n\n'),
            })),
          });
        } else {
          sections.push({ title: secTitle, intro: parsed.intro });
        }
      }

      chapters.push({ title: chapterTitle, sections });
    }
  } else {
    // Each file is a chapter (natural-sorted).
    for (const file of contentFiles) {
      const fm = extractFrontmatter(file.content);
      if (!inferredAuthor && fm.author) inferredAuthor = fm.author;
      if (!inferredSubtitle && fm.subtitle) inferredSubtitle = fm.subtitle;
      if (!inferredDescription && fm.description) inferredDescription = fm.description;

      const { preamble, blocks } = scanHeadings(fm.body);
      let chapterTitle = fm.title || deriveTitleFromFileName(file.name);
      let rawTitle = chapterTitle;
      let chapterPreamble = preamble;
      let chapterBlocks = blocks;

      if (blocks[0]?.level === 1) {
        rawTitle = blocks[0].rawTitle;
        chapterTitle = blocks[0].title;
        chapterPreamble = [preamble, blocks[0].body].filter(Boolean).join('\n\n');
        chapterBlocks = blocks.slice(1);
      }

      if (GLOSSARY_TITLE_RE.test(rawTitle) || GLOSSARY_TITLE_RE.test(chapterTitle)) {
        const raw = [chapterPreamble, ...chapterBlocks.map((b) => b.body)]
          .filter(Boolean)
          .join('\n\n');
        const entries = extractGlossaryEntries(raw);
        if (entries.length > 0) {
          glossary.push(...entries);
          continue;
        }
      }

      const parsed = parseChapterBlocks(chapterPreamble, chapterBlocks, 2);
      glossary.push(...parsed.glossary);
      const sections: RawSectionDraft[] =
        parsed.sections.length > 0
          ? parsed.sections
          : splitIntoReadableSections(parsed.intro, { titlePrefix: 'Section' }).map((chunk) => ({
              title: chunk.title,
              intro: chunk.markdown,
            }));

      chapters.push({
        title: chapterTitle,
        intro: parsed.sections.length > 0 ? parsed.intro : '',
        sections,
      });
    }
  }

  if (!inferredTitle) {
    const firstFile = contentFiles[0]!;
    inferredTitle = deriveTitleFromFileName(firstFile.name);
  }

  return buildBookDraft({
    title: inferredTitle,
    author: inferredAuthor,
    subtitle: inferredSubtitle,
    description: inferredDescription,
    sourceKind: 'markdown',
    accent: overrides.accent,
    chapters,
    glossary,
    warnings,
  });
}

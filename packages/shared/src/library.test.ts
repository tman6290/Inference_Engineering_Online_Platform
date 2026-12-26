import { describe, expect, it } from 'vitest';
import {
  BOOK_ACCENTS,
  BOOK_SOURCE_KINDS,
  DEFAULT_BOOK_ID,
  DEFAULT_BOOK_SLUG,
  TEXTBOOK_UPLOAD_MAX_BYTES,
  bookAccentSchema,
  bookMetaSchema,
  bookResponseSchema,
  bookSourceKindSchema,
  createBookRequestSchema,
  generateRequestSchema,
  generationJobSchema,
  homeResponseSchema,
  lessonResponseSchema,
  libraryBookSchema,
  libraryResponseSchema,
  parseMarkdownRequestSchema,
  parsedBookDraftSchema,
  progressPageSchema,
  updateBookRequestSchema,
} from './index';

const sampleJob = {
  id: 'job-1',
  bookId: 'systems-book',
  scope: 'section' as const,
  targetId: '1.1',
  status: 'running' as const,
  completedCount: 1,
  totalCount: 3,
  message: 'Generating digest',
  error: null,
  costUsd: 0.04,
  createdAt: '2026-12-26T12:00:00Z',
  finishedAt: null,
};

const sampleDraft = {
  title: '  Systems Design  ',
  sourceKind: 'markdown' as const,
  chapters: [
    {
      number: 1,
      slug: '01-foundations',
      title: 'Foundations',
      sections: [
        {
          number: '1.1',
          slug: 'latency',
          title: 'Latency',
          subsections: [{ number: '1.1.1', title: 'Tail Latency', markdown: 'P99 matters.' }],
          wordCount: 420,
          readingMinutes: 2,
        },
      ],
    },
  ],
};

describe('library constants', () => {
  it('exposes default book identifiers, accents, source kinds, and upload limit', () => {
    expect(DEFAULT_BOOK_ID).toBe('inference-engineering');
    expect(DEFAULT_BOOK_SLUG).toBe('inference-engineering');
    expect(BOOK_ACCENTS).toEqual(['emerald', 'amber', 'cobalt', 'crimson', 'violet', 'teal']);
    expect(BOOK_SOURCE_KINDS).toEqual(['builtin', 'pdf', 'epub', 'markdown']);
    expect(TEXTBOOK_UPLOAD_MAX_BYTES).toBe(50 * 1024 * 1024);
    expect(bookAccentSchema.parse('cobalt')).toBe('cobalt');
    expect(bookSourceKindSchema.parse('builtin')).toBe('builtin');
    expect(bookSourceKindSchema.parse('epub')).toBe('epub');
    expect(bookAccentSchema.safeParse('neon').success).toBe(false);
    expect(bookSourceKindSchema.safeParse('mobi').success).toBe(false);
  });
});

describe('generation schemas', () => {
  it('parses a generation job and generate request', () => {
    expect(generationJobSchema.parse(sampleJob)).toEqual(sampleJob);
    expect(generateRequestSchema.parse({ scope: 'chapter', targetId: ' 2 ' })).toEqual({
      scope: 'chapter',
      targetId: '2',
    });
    expect(generateRequestSchema.safeParse({ scope: 'book', targetId: 'all' }).success).toBe(false);
    expect(generateRequestSchema.safeParse({ scope: 'glossary', targetId: '   ' }).success).toBe(
      false,
    );
  });
});

describe('draft and upload request schemas', () => {
  it('applies defaults and trims text in parsedBookDraftSchema', () => {
    const parsed = parsedBookDraftSchema.parse(sampleDraft);
    expect(parsed.title).toBe('Systems Design');
    expect(parsed.author).toBe('');
    expect(parsed.subtitle).toBe('');
    expect(parsed.description).toBe('');
    expect(parsed.accent).toBe('emerald');
    expect(parsed.glossary).toEqual([]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.chapters[0]?.summary).toBe('');
    expect(parsed.chapters[0]?.intro).toBe('');
    expect(parsed.chapters[0]?.sections[0]?.boldTerms).toEqual([]);
  });

  it('accepts epub sourceKind and optional coverDataUrl', () => {
    const cover = 'data:image/png;base64,iVBORw0KGgo=';
    const parsed = parsedBookDraftSchema.parse({
      ...sampleDraft,
      sourceKind: 'epub',
      coverDataUrl: cover,
    });
    expect(parsed.sourceKind).toBe('epub');
    expect(parsed.coverDataUrl).toBe(cover);
    expect(
      createBookRequestSchema.parse({
        ...sampleDraft,
        sourceKind: 'epub',
        coverDataUrl: null,
      }).coverDataUrl,
    ).toBeNull();
  });

  it('rejects invalid draft sourceKind and empty chapters', () => {
    expect(parsedBookDraftSchema.safeParse({ ...sampleDraft, sourceKind: 'builtin' }).success).toBe(
      false,
    );
    expect(parsedBookDraftSchema.safeParse({ ...sampleDraft, chapters: [] }).success).toBe(false);
  });

  it('validates parseMarkdownRequestSchema, createBookRequestSchema, and updateBookRequestSchema', () => {
    expect(
      parseMarkdownRequestSchema.parse({
        files: [{ name: 'ch1.md', content: '# Chapter 1' }],
        title: '  My Book ',
      }),
    ).toEqual({
      files: [{ name: 'ch1.md', content: '# Chapter 1' }],
      title: 'My Book',
    });
    expect(parseMarkdownRequestSchema.safeParse({ files: [] }).success).toBe(false);

    expect(createBookRequestSchema.safeParse({ ...sampleDraft, slug: 'my-book-1' }).success).toBe(
      true,
    );
    expect(createBookRequestSchema.safeParse({ ...sampleDraft, slug: 'My Book!' }).success).toBe(
      false,
    );

    expect(
      updateBookRequestSchema.parse({
        title: '  Updated ',
        accent: 'amber',
        touchOpened: true,
      }),
    ).toEqual({
      title: 'Updated',
      accent: 'amber',
      touchOpened: true,
    });
  });
});

describe('library response schemas', () => {
  const sampleBook = {
    id: DEFAULT_BOOK_ID,
    slug: DEFAULT_BOOK_SLUG,
    title: 'Inference Engineering',
    author: 'Author',
    subtitle: 'Subtitle',
    description: 'Description',
    sourceKind: 'builtin' as const,
    accent: 'emerald' as const,
    hasCover: true,
    isDefault: true,
    lastOpenedAt: '2026-12-26T12:00:00Z',
    createdAt: '2026-12-01T00:00:00Z',
    chapterCount: 8,
    sectionCount: 36,
    gamifiedSectionCount: 36,
    decodedCount: 12,
    progressPct: 33,
    acceptanceRate: 0.85,
    recallDueCount: 2,
    projectCount: 7,
    projectsShipped: 1,
    continueLesson: {
      lessonId: '1.1',
      title: 'Introduction',
      number: '1.1',
      chapterNumber: 1,
      chapterTitle: 'Prerequisites',
      maxScrollPct: 45,
      minutesLeft: 8,
      hasDigest: true,
      hasCheckpoint: true,
    },
    activeJob: sampleJob,
  };

  it('validates libraryBookSchema and libraryResponseSchema', () => {
    expect(libraryBookSchema.parse(sampleBook)).toEqual(sampleBook);
    expect(libraryBookSchema.safeParse({ ...sampleBook, progressPct: 101 }).success).toBe(false);

    const response = {
      today: '2026-12-26',
      books: [sampleBook],
      stats: {
        uptime: 5,
        longestUptime: 10,
        totalBooks: 1,
        totalSectionsRead: 12,
        weekMinutes: 120,
        weekGoalMinutes: 300,
        weekDays: [20, 30, 0, 40, 30, 0, 0],
      },
      llmConfigured: true,
    };
    expect(libraryResponseSchema.parse(response)).toEqual(response);
    expect(
      libraryResponseSchema.safeParse({
        ...response,
        stats: { ...response.stats, weekDays: [1, 2, 3] },
      }).success,
    ).toBe(false);
  });
});

describe('backwards compatibility of extended schemas', () => {
  const bookMeta = {
    id: DEFAULT_BOOK_ID,
    slug: DEFAULT_BOOK_SLUG,
    title: 'Inference Engineering',
    author: 'Author',
    subtitle: 'Subtitle',
    accent: 'teal' as const,
    sourceKind: 'builtin' as const,
    isDefault: true,
    sectionCount: 36,
    gamifiedSectionCount: 36,
  };

  it('keeps bookResponseSchema compatible with legacy and extended payloads', () => {
    expect(bookMetaSchema.parse(bookMeta)).toEqual(bookMeta);

    const legacy = {
      frontMatter: [{ slug: 'preface', title: 'Preface', summary: 'Intro', readState: 'read' }],
      chapters: [
        {
          number: 1,
          slug: '01-intro',
          title: 'Intro',
          summary: 'Chapter summary',
          status: 'reading',
          progressPct: 50,
          readState: 'reading',
          sections: [
            {
              number: '1.1',
              slug: 'overview',
              title: 'Overview',
              summary: 'Summary',
              readingMinutes: 10,
              readState: 'read',
              confidence: 'solid',
              checkpointScore: 0.9,
            },
          ],
        },
      ],
      decoded: 1,
    };
    expect(bookResponseSchema.safeParse(legacy).success).toBe(true);

    const extended = {
      ...legacy,
      book: bookMeta,
      sectionCount: 36,
      llmConfigured: false,
      chapters: [
        {
          ...legacy.chapters[0]!,
          sections: [
            {
              ...legacy.chapters[0]!.sections[0]!,
              hasDigest: true,
              hasCheckpoint: true,
            },
          ],
        },
      ],
    };
    expect(bookResponseSchema.safeParse(extended).success).toBe(true);
  });

  it('keeps lessonResponseSchema compatible with legacy and extended payloads', () => {
    const legacy = {
      id: '1.1',
      kind: 'section',
      number: '1.1',
      title: 'Overview',
      summary: 'Summary',
      readingMinutes: 10,
      hasCheckpoint: true,
      chapter: null,
      intro: 'Hello',
      subsections: [],
      figures: [],
      digest: null,
      terms: [],
      exercises: [],
      teachBacks: [],
      progress: { readState: 'unread', maxScrollPct: 0, confidence: null },
      check: null,
      note: null,
      partner: null,
      previous: null,
      next: null,
    };
    expect(lessonResponseSchema.safeParse(legacy).success).toBe(true);

    const extended = {
      ...legacy,
      book: {
        id: DEFAULT_BOOK_ID,
        slug: DEFAULT_BOOK_SLUG,
        title: 'Inference Engineering',
        accent: 'emerald',
        sourceKind: 'builtin',
      },
      canGenerate: true,
      activeJob: sampleJob,
    };
    expect(lessonResponseSchema.safeParse(extended).success).toBe(true);
  });

  it('keeps homeResponseSchema and progressPageSchema compatible with legacy and extended payloads', () => {
    const legacyHome = {
      today: '2026-12-26',
      continue: null,
      tiles: {
        decoded: 4,
        acceptanceRate: 0.8,
        projectsShipped: 0,
        projectsTotal: 7,
        weekMinutes: 45,
        weekDays: [15, 0, 30, 0, 0, 0, 0],
        weekGoalMinutes: 300,
      },
      standings: [],
      challenge: null,
      duels: { incoming: [], active: [], owed: [] },
      nextProject: null,
      shaky: [],
    };
    expect(homeResponseSchema.safeParse(legacyHome).success).toBe(true);
    expect(
      homeResponseSchema.safeParse({
        ...legacyHome,
        tiles: { ...legacyHome.tiles, sectionCount: 36 },
      }).success,
    ).toBe(true);

    const legacyProgress = {
      today: '2026-12-26',
      days: [],
      uptime: { current: 1, longest: 3 },
      stats: {
        readingHours: 2.5,
        decoded: 4,
        sectionsPerWeek: 2,
        projectedFinish: null,
        acceptanceRate: 0.8,
      },
      patterns: { bestWeekday: null, typicalSessionMinutes: null, lastGapDays: null },
      partner: null,
      mastery: [],
      recall: [],
    };
    expect(progressPageSchema.safeParse(legacyProgress).success).toBe(true);
    expect(
      progressPageSchema.safeParse({
        ...legacyProgress,
        stats: { ...legacyProgress.stats, sectionCount: 36 },
      }).success,
    ).toBe(true);
  });
});

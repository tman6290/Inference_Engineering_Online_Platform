import {
  DEFAULT_BOOK_ID,
  type BookResponse,
  type GenerationJob,
  type HomeResponse,
  type LibraryBook,
  type LibraryResponse,
  type ParsedBookDraft,
} from '@forward-pass/shared';
import { home } from './fake-progress';
import { book } from './lesson-fixtures';

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export const initialLibraryBooks: LibraryBook[] = [
  {
    id: DEFAULT_BOOK_ID,
    slug: DEFAULT_BOOK_ID,
    title: 'Inference Engineering',
    author: 'Philip Kiely',
    subtitle: 'From matmuls to production serving',
    description: 'Build intuition across hardware, kernels, scheduling, and speculative decoding.',
    sourceKind: 'builtin',
    accent: 'emerald',
    hasCover: false,
    isDefault: true,
    lastOpenedAt: '2026-11-03T08:00:00.000Z',
    createdAt: '2026-09-01T08:00:00.000Z',
    chapterCount: 8,
    sectionCount: 36,
    gamifiedSectionCount: 20,
    decodedCount: 15,
    progressPct: 42,
    acceptanceRate: 0.83,
    recallDueCount: 1,
    projectCount: 7,
    projectsShipped: 0,
    continueLesson: {
      lessonId: '5.2',
      title: 'Speculative Decoding',
      number: '5.2',
      chapterNumber: 5,
      chapterTitle: 'Techniques',
      maxScrollPct: 38,
      minutesLeft: 12,
      hasDigest: true,
      hasCheckpoint: true,
    },
    activeJob: null,
  },
  {
    id: 'systems-notes',
    slug: 'systems-notes',
    title: 'Systems Performance Notes',
    author: 'A. Patel',
    subtitle: 'Latency, queues, and profiling',
    description: 'A compact guide to measuring tail latency and spotting bottlenecks.',
    sourceKind: 'markdown',
    accent: 'cobalt',
    hasCover: false,
    isDefault: false,
    lastOpenedAt: '2026-11-02T18:00:00.000Z',
    createdAt: '2026-10-20T12:00:00.000Z',
    chapterCount: 2,
    sectionCount: 4,
    gamifiedSectionCount: 1,
    decodedCount: 1,
    progressPct: 25,
    acceptanceRate: 0.75,
    recallDueCount: 0,
    projectCount: 0,
    projectsShipped: 0,
    continueLesson: {
      lessonId: '1.2',
      title: 'Tail Latency',
      number: '1.2',
      chapterNumber: 1,
      chapterTitle: 'Queues',
      maxScrollPct: 20,
      minutesLeft: 8,
      hasDigest: false,
      hasCheckpoint: false,
    },
    activeJob: null,
  },
];

export const systemsBookResponse: BookResponse = {
  book: {
    id: 'systems-notes',
    slug: 'systems-notes',
    title: 'Systems Performance Notes',
    author: 'A. Patel',
    subtitle: 'Latency, queues, and profiling',
    accent: 'cobalt',
    sourceKind: 'markdown',
    isDefault: false,
    sectionCount: 4,
    gamifiedSectionCount: 1,
  },
  frontMatter: [],
  chapters: [
    {
      number: 1,
      slug: 'queues',
      title: 'Queues',
      summary: 'Arrival rates and tail behavior.',
      status: 'reading',
      progressPct: 50,
      readState: 'reading',
      sections: [
        {
          number: '1.1',
          slug: 'littles-law',
          title: 'Little Law',
          summary: 'Concurrency equals rate times latency.',
          readingMinutes: 5,
          readState: 'read',
          confidence: 'solid',
          checkpointScore: 0.75,
          hasDigest: true,
          hasCheckpoint: true,
        },
        {
          number: '1.2',
          slug: 'tail-latency',
          title: 'Tail Latency',
          summary: 'Why p99 dominates user experience.',
          readingMinutes: 8,
          readState: 'reading',
          confidence: null,
          checkpointScore: null,
          hasDigest: false,
          hasCheckpoint: false,
        },
      ],
    },
    {
      number: 2,
      slug: 'profiling',
      title: 'Profiling',
      summary: 'CPU, memory, and I/O visibility.',
      status: 'upNext',
      progressPct: 0,
      readState: 'unread',
      sections: [
        {
          number: '2.1',
          slug: 'flame-graphs',
          title: 'Flame Graphs',
          summary: 'Reading sampled stack traces.',
          readingMinutes: 6,
          readState: 'unread',
          confidence: null,
          checkpointScore: null,
          hasDigest: false,
          hasCheckpoint: false,
        },
        {
          number: '2.2',
          slug: 'off-cpu',
          title: 'Off-CPU Analysis',
          summary: 'Finding lock contention and sleeps.',
          readingMinutes: 7,
          readState: 'unread',
          confidence: null,
          checkpointScore: null,
          hasDigest: false,
          hasCheckpoint: false,
        },
      ],
    },
  ],
  decoded: 1,
  sectionCount: 4,
  llmConfigured: true,
};

export const systemsHomeResponse: HomeResponse = {
  ...home,
  continue: {
    lessonId: '1.2',
    title: 'Tail Latency',
    number: '1.2',
    chapter: { number: 1, title: 'Queues' },
    position: { index: 2, of: 2 },
    maxScrollPct: 20,
    minutesLeft: 8,
    hasCheckpoint: false,
  },
  tiles: {
    ...home.tiles,
    decoded: 1,
    sectionCount: 4,
    acceptanceRate: 0.75,
    projectsShipped: 0,
    projectsTotal: 0,
  },
  nextProject: null,
  shaky: [],
};

export function createFakeLibrary() {
  let books: LibraryBook[] = structuredClone(initialLibraryBooks);
  const jobsByBook = new Map<string, GenerationJob[]>();
  let llmConfigured = true;
  let jobCounter = 1;

  const libraryResponse = (): LibraryResponse => ({
    today: '2026-11-03',
    books,
    stats: {
      uptime: 4,
      longestUptime: 11,
      totalBooks: books.length,
      totalSectionsRead: books.reduce((sum, item) => sum + item.decodedCount, 0),
      weekMinutes: 220,
      weekGoalMinutes: 300,
      weekDays: [100, 120, 0, 0, 0, 0, 0],
    },
    llmConfigured,
  });

  const bookResponseFor = (bookId: string): BookResponse => {
    if (bookId === 'systems-notes') return { ...systemsBookResponse, llmConfigured };
    const found = books.find((item) => item.id === bookId);
    if (found && !found.isDefault) {
      return {
        book: {
          id: found.id,
          slug: found.slug,
          title: found.title,
          author: found.author,
          subtitle: found.subtitle,
          accent: found.accent,
          sourceKind: found.sourceKind,
          isDefault: false,
          sectionCount: found.sectionCount,
          gamifiedSectionCount: found.gamifiedSectionCount,
        },
        frontMatter: [],
        chapters: [],
        decoded: found.decodedCount,
        sectionCount: found.sectionCount,
        llmConfigured,
      };
    }
    return {
      ...book,
      sectionCount: 36,
      llmConfigured,
    };
  };

  const homeResponseFor = (bookId: string): HomeResponse => {
    if (bookId === 'systems-notes') return systemsHomeResponse;
    return home;
  };

  const handle = (
    path: string,
    method: string,
    body: unknown,
    headers?: Record<string, string>,
  ): Response | null => {
    if (path === '/api/library' && method === 'GET') {
      return json(200, libraryResponse());
    }

    if (path === '/api/books/parse' && method === 'POST') {
      const contentType = headers?.['content-type'] ?? '';
      const isPdf = contentType.includes('application/pdf');
      const parsedPayload = (body ?? {}) as {
        title?: string;
        author?: string;
        files?: { name: string; content: string }[];
      };
      const draft: ParsedBookDraft = {
        title: parsedPayload.title?.trim() || (isPdf ? 'Uploaded PDF Book' : 'Compiler Notes'),
        author: parsedPayload.author?.trim() || 'Ada Lovelace',
        subtitle: 'Extracted outline preview',
        description: 'Parsed automatically from your source.',
        sourceKind: isPdf ? 'pdf' : 'markdown',
        accent: 'emerald',
        chapters: [
          {
            number: 1,
            slug: 'foundations',
            title: 'Foundations',
            summary: 'Core ideas.',
            intro: 'Intro text.',
            sections: [
              {
                number: '1.1',
                slug: 'overview',
                title: 'Overview',
                summary: 'Quick overview.',
                intro: 'Overview body.',
                subsections: [],
                wordCount: 420,
                readingMinutes: 3,
                boldTerms: ['Lexer'],
              },
            ],
          },
          {
            number: 2,
            slug: 'appendix',
            title: 'Copyright and Index',
            summary: 'Back matter.',
            intro: '',
            sections: [
              {
                number: '2.1',
                slug: 'index',
                title: 'Index',
                summary: '',
                intro: '',
                subsections: [],
                wordCount: 180,
                readingMinutes: 1,
                boldTerms: [],
              },
            ],
          },
        ],
        glossary: [
          {
            term: 'Lexer',
            slug: 'lexer',
            definition: 'Splits source text into tokens.',
            sectionNumber: '1.1',
          },
        ],
        warnings: ['Chapter 2 looks like front or back matter. Remove it if unneeded.'],
      };
      return json(200, draft);
    }

    if (path === '/api/books' && method === 'POST') {
      const payload = (body ?? {}) as ParsedBookDraft & { slug?: string };
      const slug =
        payload.slug ??
        payload.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
      const sectionCount = payload.chapters.reduce((sum, ch) => sum + ch.sections.length, 0);
      const created: LibraryBook = {
        id: slug || `book-${books.length + 1}`,
        slug: slug || `book-${books.length + 1}`,
        title: payload.title,
        author: payload.author ?? '',
        subtitle: payload.subtitle ?? '',
        description: payload.description ?? '',
        sourceKind: payload.sourceKind,
        accent: payload.accent ?? 'emerald',
        hasCover: false,
        isDefault: false,
        lastOpenedAt: '2026-11-03T10:00:00.000Z',
        createdAt: '2026-11-03T10:00:00.000Z',
        chapterCount: payload.chapters.length,
        sectionCount,
        gamifiedSectionCount: 0,
        decodedCount: 0,
        progressPct: 0,
        acceptanceRate: null,
        recallDueCount: 0,
        projectCount: 0,
        projectsShipped: 0,
        continueLesson: null,
        activeJob: null,
      };
      books = [created, ...books];
      return json(201, created);
    }

    const bookMatch = /^\/api\/books\/([^/]+)(?:\/(\w+))?$/.exec(path);
    if (!bookMatch) return null;
    const bookId = decodeURIComponent(bookMatch[1]!);
    const action = bookMatch[2];

    if (!action && method === 'PATCH') {
      const target = books.find((item) => item.id === bookId);
      if (!target) return json(404, { error: 'not_found' });
      const patch = (body ?? {}) as Partial<LibraryBook> & { touchOpened?: boolean };
      Object.assign(target, {
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.accent !== undefined ? { accent: patch.accent } : {}),
        ...(patch.touchOpened ? { lastOpenedAt: new Date().toISOString() } : {}),
      });
      return json(200, target);
    }

    if (!action && method === 'DELETE') {
      const before = books.length;
      books = books.filter((item) => item.id !== bookId || item.isDefault);
      return books.length < before
        ? new Response(null, { status: 204 })
        : json(404, { error: 'not_found' });
    }

    if (action === 'generate' && method === 'POST') {
      const payload = (body ?? {}) as { scope: GenerationJob['scope']; targetId: string };
      const job: GenerationJob = {
        id: `job-${jobCounter++}`,
        bookId,
        scope: payload.scope,
        targetId: payload.targetId,
        status: 'running',
        completedCount: 1,
        totalCount: payload.scope === 'section' ? 1 : 3,
        message: 'Drafting study notes',
        error: null,
        costUsd: null,
        createdAt: new Date().toISOString(),
        finishedAt: null,
      };
      const existing = jobsByBook.get(bookId) ?? [];
      jobsByBook.set(bookId, [job, ...existing]);
      const target = books.find((item) => item.id === bookId);
      if (target) target.activeJob = job;
      return json(202, job);
    }

    if (action === 'jobs' && method === 'GET') {
      return json(200, { jobs: jobsByBook.get(bookId) ?? [] });
    }

    return null;
  };

  return {
    handle,
    bookResponseFor,
    homeResponseFor,
    getBooks: () => books,
    setLlmConfigured: (value: boolean) => {
      llmConfigured = value;
    },
  };
}

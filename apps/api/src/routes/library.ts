import {
  createBookRequestSchema,
  DEFAULT_BOOK_ID,
  generateRequestSchema,
  parseMarkdownRequestSchema,
  TEXTBOOK_UPLOAD_MAX_BYTES,
  updateBookRequestSchema,
  WEEK_GOAL_MINUTES,
  type LibraryBook,
  type LibraryContinue,
  type LibraryResponse,
} from '@forward-pass/shared';
import express, { Router } from 'express';
import { authLocals, requireAuth } from '../auth/middleware';
import type { CourseCompiler } from '../books/compiler';
import {
  bookAccentOf,
  bookSourceKindOf,
  ensureDefaultBook,
  toGenerationJob,
  type BookRecord,
} from '../books/default';
import { parseEpubTextbook, parseMarkdownTextbook, parsePdfTextbook } from '../books/parsers';
import { createBookFromDraft } from '../books/store-draft';
import type { LoadedContent } from '../content/load';
import type { Db } from '../db';
import { sendError, sendValidationError } from '../http';
import { shippedProjects } from '../portfolio/views';
import { addDays, studyDate, uptime, weekdayOf } from '../progress/days';
import { freshStudyDays } from '../progress/store';

interface LibraryRouterDeps {
  db: Db;
  content: LoadedContent;
  compiler?: CourseCompiler;
}

const COVER_MAX_BYTES = 5 * 1024 * 1024;
const COVER_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const RECENT_JOB_MS = 2 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RECALL_AFTER_DAYS = { solid: 21, okay: 10 } as const;

function safeDecodeFileName(raw: string): string {
  try {
    return decodeURIComponent(raw).slice(0, 240);
  } catch {
    return raw.slice(0, 240);
  }
}

function hasZipSignature(buf: Buffer): boolean {
  return (
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
  );
}

export function libraryRouter({ db, content, compiler }: LibraryRouterDeps): Router {
  const router = Router();
  const largeJson = express.json({ limit: '20mb' });
  const rawBinary = express.raw({
    type: ['application/pdf', 'application/epub+zip', 'application/octet-stream'],
    limit: TEXTBOOK_UPLOAD_MAX_BYTES,
  });

  router.use(['/library', '/books'], requireAuth);

  async function buildLibraryBook(
    book: BookRecord,
    userId: string,
    now: Date,
  ): Promise<LibraryBook> {
    const [
      chapters,
      sections,
      digestRows,
      bankRows,
      progress,
      answers,
      ratings,
      jobs,
      projectCount,
      shipped,
    ] = await Promise.all([
      db.chapter.count({ where: { bookId: book.id, number: { gt: 0 } } }),
      db.section.findMany({
        where: { bookId: book.id },
        orderBy: { orderIndex: 'asc' },
        include: { chapter: { select: { number: true, title: true } } },
      }),
      db.sectionDigest.findMany({ where: { bookId: book.id }, select: { lessonId: true } }),
      db.sectionBank.findMany({ where: { bookId: book.id }, select: { sectionNumber: true } }),
      db.lessonProgress.findMany({
        where: { userId, bookId: book.id },
        orderBy: { updatedAt: 'desc' },
      }),
      db.answer.findMany({
        where: { userId, bookId: book.id, firstTry: true },
        select: { accepted: true },
      }),
      db.confidenceRating.findMany({
        where: { userId, bookId: book.id },
        orderBy: { createdAt: 'desc' },
      }),
      db.generationJob.findMany({
        where: { bookId: book.id },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
      book.id === DEFAULT_BOOK_ID
        ? Promise.resolve(content.projects.size)
        : db.project.count({ where: { bookId: book.id } }),
      book.id === DEFAULT_BOOK_ID
        ? shippedProjects(db, content, userId).then((list) => list.length)
        : Promise.resolve(0),
    ]);

    const digestIds = new Set(digestRows.map((d) => d.lessonId));
    const bankIds = new Set(bankRows.map((b) => b.sectionNumber));
    if (book.id === DEFAULT_BOOK_ID) {
      for (const id of content.digests.keys()) digestIds.add(id);
      for (const id of content.banks.keys()) bankIds.add(id);
    }

    const sectionNumbers = new Set(sections.map((s) => s.number));
    const gamifiedSectionCount = sections.filter(
      (s) => digestIds.has(s.number) || bankIds.has(s.number),
    ).length;

    const readSet = new Set(progress.filter((p) => p.readAt).map((p) => p.lessonId));
    const decodedCount = sections.filter((s) => readSet.has(s.number)).length;
    const progressPct =
      sections.length > 0 ? Math.min(100, Math.round((decodedCount / sections.length) * 100)) : 0;

    const acceptanceRate =
      answers.length > 0 ? answers.filter((a) => a.accepted).length / answers.length : null;

    // Recall due count scoped to this book's sections.
    const latestRating = new Map<string, (typeof ratings)[number]>();
    for (const r of ratings) {
      if (!latestRating.has(r.lessonId)) latestRating.set(r.lessonId, r);
    }
    const recallDueCount = [...latestRating.values()].filter(
      (r) =>
        sectionNumbers.has(r.lessonId) &&
        r.level !== 'shaky' &&
        now.getTime() - r.createdAt.getTime() >= RECALL_AFTER_DAYS[r.level] * DAY_MS,
    ).length;

    // Continue lesson: latest started & unread, else first unread section.
    let continueLesson: LibraryContinue | null = null;
    const started = progress.find(
      (p) => !p.readAt && p.maxScrollPct > 0 && sectionNumbers.has(p.lessonId),
    );
    const targetSection = started
      ? sections.find((s) => s.number === started.lessonId)
      : sections.find((s) => !readSet.has(s.number));
    if (targetSection) {
      const pct = progress.find((p) => p.lessonId === targetSection.number)?.maxScrollPct ?? 0;
      continueLesson = {
        lessonId: targetSection.number,
        title: targetSection.title,
        number: targetSection.number,
        chapterNumber: targetSection.chapter.number,
        chapterTitle: targetSection.chapter.title,
        maxScrollPct: pct,
        minutesLeft: Math.max(1, Math.round(targetSection.readingMinutes * (1 - pct / 100))),
        hasDigest: digestIds.has(targetSection.number),
        hasCheckpoint: bankIds.has(targetSection.number),
      };
    }

    const recentCutoff = now.getTime() - RECENT_JOB_MS;
    const activeJobRow =
      jobs.find((j) => j.status === 'queued' || j.status === 'running') ??
      jobs.find(
        (j) =>
          (j.status === 'done' || j.status === 'failed') &&
          (j.finishedAt?.getTime() ?? j.updatedAt.getTime()) >= recentCutoff,
      ) ??
      null;

    return {
      id: book.id,
      slug: book.slug,
      title: book.title,
      author: book.author,
      subtitle: book.subtitle,
      description: book.description,
      sourceKind: bookSourceKindOf(book.sourceKind),
      accent: bookAccentOf(book.accent),
      hasCover: Boolean(book.coverImage && book.coverImage.length > 0),
      isDefault: book.isDefault,
      lastOpenedAt: book.lastOpenedAt.toISOString(),
      createdAt: book.createdAt.toISOString(),
      chapterCount: chapters,
      sectionCount: sections.length,
      gamifiedSectionCount,
      decodedCount,
      progressPct,
      acceptanceRate,
      recallDueCount,
      projectCount,
      projectsShipped: shipped,
      continueLesson,
      activeJob: activeJobRow ? toGenerationJob(activeJobRow) : null,
    };
  }

  router.get('/library', async (_req, res) => {
    const userId = authLocals(res).userId!;
    const now = new Date();
    const today = studyDate(now);
    await ensureDefaultBook(db);

    const [bookRows, days, user, totalSectionsRead] = await Promise.all([
      db.book.findMany({ orderBy: { lastOpenedAt: 'desc' } }),
      freshStudyDays(db, userId, now),
      db.user.findUniqueOrThrow({ where: { id: userId } }),
      db.lessonProgress.count({ where: { userId, readAt: { not: null } } }),
    ]);

    const books = await Promise.all(bookRows.map((book) => buildLibraryBook(book, userId, now)));
    const monday = addDays(today, -weekdayOf(today));
    const byDate = new Map(days.map((day) => [day.date, day.readingMinutes]));
    const weekDays = Array.from({ length: 7 }, (_, i) => byDate.get(addDays(monday, i)) ?? 0);
    const current = uptime(days, today);

    const body: LibraryResponse = {
      today,
      books,
      stats: {
        uptime: current,
        longestUptime: Math.max(user.longestUptime, current),
        totalBooks: books.length,
        totalSectionsRead,
        weekMinutes: weekDays.reduce((sum, minutes) => sum + minutes, 0),
        weekGoalMinutes: WEEK_GOAL_MINUTES,
        weekDays,
      },
      llmConfigured: Boolean(compiler),
    };
    res.json(body);
  });

  router.post(
    '/books/parse',
    (req, res, next) => {
      const contentType = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (
        contentType === 'application/pdf' ||
        contentType === 'application/epub+zip' ||
        contentType === 'application/octet-stream'
      ) {
        return rawBinary(req, res, next);
      }
      return largeJson(req, res, next);
    },
    async (req, res) => {
      const contentType = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      const rawName = req.header('x-file-name');
      const fileName = rawName ? safeDecodeFileName(rawName) : undefined;
      const isEpub =
        contentType === 'application/epub+zip' ||
        (contentType === 'application/octet-stream' &&
          ((fileName?.toLowerCase().endsWith('.epub') ?? false) ||
            (Buffer.isBuffer(req.body) && hasZipSignature(req.body))));

      if (isEpub) {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return sendError(res, 400, 'empty_file', 'Upload a non-empty EPUB file.');
        }
        try {
          const draft = parseEpubTextbook(req.body, { fileName });
          if (draft.chapters.length === 0) {
            return sendError(
              res,
              422,
              'empty_textbook',
              'Could not extract readable chapters from that EPUB.',
            );
          }
          return res.json(draft);
        } catch (error) {
          return sendError(
            res,
            422,
            'parse_failed',
            `Could not parse EPUB: ${(error as Error).message}`,
          );
        }
      }

      if (contentType === 'application/pdf' || contentType === 'application/octet-stream') {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return sendError(res, 400, 'empty_file', 'Upload a non-empty PDF file.');
        }
        try {
          const draft = await parsePdfTextbook(req.body, { fileName });
          if (draft.chapters.length === 0) {
            return sendError(
              res,
              422,
              'empty_textbook',
              'Could not extract readable chapters from that PDF.',
            );
          }
          return res.json(draft);
        } catch (error) {
          return sendError(
            res,
            422,
            'parse_failed',
            `Could not parse PDF: ${(error as Error).message}`,
          );
        }
      }

      const parsed = parseMarkdownRequestSchema.safeParse(req.body);
      if (!parsed.success) return sendValidationError(res, parsed.error);
      let draft;
      try {
        draft = parseMarkdownTextbook(parsed.data.files, {
          title: parsed.data.title,
          author: parsed.data.author,
        });
      } catch (error) {
        return sendError(
          res,
          422,
          'parse_failed',
          `Could not parse Markdown: ${(error as Error).message}`,
        );
      }
      if (draft.chapters.length === 0) {
        return sendError(
          res,
          422,
          'empty_textbook',
          'Could not extract readable chapters from those Markdown files.',
        );
      }
      res.json(draft);
    },
  );

  router.post('/books', largeJson, async (req, res) => {
    const parsed = createBookRequestSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);
    const book = await createBookFromDraft(db, parsed.data);
    const view = await buildLibraryBook(book, authLocals(res).userId!, new Date());
    res.status(201).json(view);
  });

  router.get('/books/:id', async (req, res) => {
    const book = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
    });
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    res.json(await buildLibraryBook(book, authLocals(res).userId!, new Date()));
  });

  router.patch('/books/:id', largeJson, async (req, res) => {
    const parsed = updateBookRequestSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);
    const existing = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
    });
    if (!existing) return sendError(res, 404, 'not_found', 'No such book.');

    const updated = await db.book.update({
      where: { id: existing.id },
      data: {
        ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
        ...(parsed.data.author !== undefined ? { author: parsed.data.author } : {}),
        ...(parsed.data.subtitle !== undefined ? { subtitle: parsed.data.subtitle } : {}),
        ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
        ...(parsed.data.accent !== undefined ? { accent: parsed.data.accent } : {}),
        ...(parsed.data.touchOpened ? { lastOpenedAt: new Date() } : {}),
      },
    });
    res.json(await buildLibraryBook(updated, authLocals(res).userId!, new Date()));
  });

  router.delete('/books/:id', async (req, res) => {
    const existing = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
    });
    if (!existing) return sendError(res, 404, 'not_found', 'No such book.');
    if (existing.isDefault) {
      return sendError(res, 400, 'cannot_delete_default', 'The built-in book cannot be deleted.');
    }
    await db.book.delete({ where: { id: existing.id } });
    res.status(204).end();
  });

  router.put(
    '/books/:id/cover',
    express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: COVER_MAX_BYTES }),
    async (req, res) => {
      const existing = await db.book.findFirst({
        where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
      });
      if (!existing) return sendError(res, 404, 'not_found', 'No such book.');
      const mime = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (!COVER_MIME_TYPES.has(mime)) {
        return sendError(res, 415, 'unsupported_image', 'Upload a PNG, JPEG, or WebP cover image.');
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return sendError(res, 400, 'empty_file', 'The cover image is empty.');
      }
      await db.book.update({
        where: { id: existing.id },
        data: { coverImage: new Uint8Array(req.body), coverMime: mime },
      });
      res.status(204).end();
    },
  );

  router.get('/books/:id/cover', async (req, res) => {
    const book = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
      select: { coverImage: true, coverMime: true },
    });
    if (!book || !book.coverImage || book.coverImage.length === 0) {
      return sendError(res, 404, 'not_found', 'No cover image.');
    }
    res.type(book.coverMime || 'image/png');
    res.setHeader('cache-control', 'public, max-age=86400');
    res.setHeader('x-content-type-options', 'nosniff');
    res.send(Buffer.from(book.coverImage));
  });

  router.post('/books/:id/generate', largeJson, async (req, res) => {
    const parsed = generateRequestSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);
    if (!compiler) {
      return sendError(
        res,
        503,
        'llm_not_configured',
        'Set LLM_API_KEY in .env to generate study notes and checkpoints.',
      );
    }
    const book = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
    });
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');

    const { scope, targetId } = parsed.data;
    let normalizedTargetId = targetId;
    if (scope === 'section') {
      const section = await db.section.findUnique({
        where: { bookId_number: { bookId: book.id, number: targetId } },
        select: { number: true },
      });
      if (!section) {
        return sendError(res, 404, 'not_found', `No numbered section ${targetId} in this book.`);
      }
      normalizedTargetId = section.number;
    } else if (scope === 'chapter') {
      const chapter = await db.chapter.findFirst({
        where: {
          bookId: book.id,
          OR: [
            ...(/^\d+$/.test(targetId) ? [{ number: Number(targetId) }] : []),
            { slug: targetId },
          ],
        },
        include: { _count: { select: { sections: true } } },
      });
      if (!chapter) {
        return sendError(res, 404, 'not_found', `No chapter "${targetId}" in this book.`);
      }
      if (chapter._count.sections === 0) {
        return sendError(
          res,
          422,
          'empty_chapter',
          `Chapter ${chapter.number} has no numbered sections to generate.`,
        );
      }
      normalizedTargetId = String(chapter.number);
    }

    const existingActive = await db.generationJob.findFirst({
      where: {
        bookId: book.id,
        scope,
        targetId: normalizedTargetId,
        status: { in: ['queued', 'running'] },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (existingActive) {
      return res.status(202).json(toGenerationJob(existingActive));
    }

    const job = await db.generationJob.create({
      data: {
        bookId: book.id,
        scope,
        targetId: normalizedTargetId,
        status: 'queued',
        completedCount: 0,
        totalCount: 1,
        message: 'Queued for generation…',
      },
    });
    void compiler(db, job.id).catch((error: unknown) =>
      console.error('course compiler failed', error),
    );
    res.status(202).json(toGenerationJob(job));
  });

  router.get('/books/:id/jobs', async (req, res) => {
    const book = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
      select: { id: true },
    });
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const jobs = await db.generationJob.findMany({
      where: { bookId: book.id },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    res.json({ jobs: jobs.map(toGenerationJob) });
  });

  router.get('/books/:id/jobs/:jobId', async (req, res) => {
    const book = await db.book.findFirst({
      where: { OR: [{ id: req.params.id }, { slug: req.params.id }] },
      select: { id: true },
    });
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const job = await db.generationJob.findFirst({
      where: { id: req.params.jobId, bookId: book.id },
    });
    if (!job) return sendError(res, 404, 'not_found', 'No such job.');
    res.json(toGenerationJob(job));
  });

  return router;
}

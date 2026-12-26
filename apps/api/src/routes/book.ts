import path from 'node:path';
import {
  figureNumberSchema,
  sectionNumberSchema,
  type BookResponse,
  type ChapterStatus,
  type GlossaryPage,
  type SectionResponse,
} from '@forward-pass/shared';
import { Router } from 'express';
import { authLocals, requireAuth } from '../auth/middleware';
import { bookAccentOf, bookSourceKindOf, requestBookId, resolveBook } from '../books/default';
import { emptyContent, type LoadedContent } from '../content/load';
import { ContentResolver } from '../content/resolver';
import type { Db } from '../db';
import { sendError } from '../http';
import { confidenceByLesson, progressByLesson, readStateOf } from '../lessons/progress';
import { glossaryEntries } from '../search/docs';

interface BookRouterDeps {
  db: Db;
  /** content/figures */
  figuresDir: string;
  /** Authored digests, for which lessons list each glossary term. */
  content?: LoadedContent;
  /** Whether on-demand AI course compilation is configured. */
  llmConfigured?: boolean;
}

const figureUrl = (number: string) => `/api/figures/${number}`;

/** Book text is for the signed-in learners only; every route here requires a session. */
export function bookRouter({
  db,
  figuresDir,
  content = emptyContent(),
  llmConfigured = false,
}: BookRouterDeps): Router {
  const router = Router();
  const resolver = new ContentResolver(db, content);
  router.use(['/book', '/glossary', '/figures'], requireAuth);

  router.get('/book', async (req, res) => {
    const book = await resolveBook(db, requestBookId(req));
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const userId = authLocals(res).userId!;
    const [pages, chapters, progress, confidence, finished, digestIds, bankNumbers] =
      await Promise.all([
        db.bookPage.findMany({
          where: { bookId: book.id, placement: 'front' },
          orderBy: { orderIndex: 'asc' },
        }),
        db.chapter.findMany({
          where: { bookId: book.id },
          orderBy: { number: 'asc' },
          include: { sections: { orderBy: { orderIndex: 'asc' } } },
        }),
        progressByLesson(db, userId, book.id),
        confidenceByLesson(db, userId, book.id),
        db.attempt.findMany({
          where: { userId, bookId: book.id, kind: 'solo', completedAt: { not: null } },
          orderBy: { completedAt: 'asc' },
        }),
        resolver.getDigestLessonIds(book.id),
        resolver.getBankSectionNumbers(book.id),
      ]);
    // The latest finished checkpoint per section wins.
    const score = new Map(
      finished.map((attempt) => [
        attempt.sectionNumber,
        (attempt.firstTryAccepted ?? 0) / Math.max(1, attempt.questionIds.length),
      ]),
    );

    const allSections = chapters.flatMap((chapter) => chapter.sections);
    const gamifiedSectionCount = allSections.filter(
      (section) => digestIds.has(section.number) || bankNumbers.has(section.number),
    ).length;

    // Per chapter: how much is read, then a pipeline status. The first chapter that isn't done or
    // in progress, after the furthest one in progress, is "up next"; everything after is queued.
    const shaped = chapters.map((chapter) => {
      const lessonIds =
        chapter.number === 0 ? ['0'] : chapter.sections.map((section) => section.number);
      const states = lessonIds.map((id) => readStateOf(progress.get(id)));
      const read = states.filter((state) => state === 'read').length;
      const started = states.some((state) => state !== 'unread');
      const status: ChapterStatus =
        read === lessonIds.length && lessonIds.length > 0 ? 'done' : started ? 'reading' : 'queued';
      return {
        chapter,
        read,
        total: lessonIds.length,
        status: status as ChapterStatus,
        chapterState: states[0] ?? ('unread' as const),
      };
    });
    const lastActive = shaped.reduce(
      (last, entry, index) => (entry.status !== 'queued' ? index : last),
      -1,
    );
    const upNext = shaped.findIndex(
      (entry, index) => index > lastActive && entry.status === 'queued',
    );
    if (upNext >= 0) shaped[upNext]!.status = 'upNext';

    const body: BookResponse = {
      book: {
        id: book.id,
        slug: book.slug,
        title: book.title,
        author: book.author,
        subtitle: book.subtitle,
        accent: bookAccentOf(book.accent),
        sourceKind: bookSourceKindOf(book.sourceKind),
        isDefault: book.isDefault,
        sectionCount: allSections.length,
        gamifiedSectionCount,
      },
      frontMatter: pages.map(({ slug, title, summary }) => ({
        slug,
        title,
        summary,
        readState: readStateOf(progress.get(slug)),
      })),
      chapters: shaped.map(({ chapter, read, total, status, chapterState }) => ({
        number: chapter.number,
        slug: chapter.slug,
        title: chapter.title,
        summary: chapter.summary,
        status,
        progressPct: total ? Math.round((read / total) * 100) : 0,
        readState:
          chapter.number === 0
            ? chapterState
            : status === 'done'
              ? 'read'
              : status === 'reading'
                ? 'reading'
                : 'unread',
        sections: chapter.sections.map((section) => ({
          number: section.number,
          slug: section.slug,
          title: section.title,
          summary: section.summary,
          readingMinutes: section.readingMinutes,
          readState: readStateOf(progress.get(section.number)),
          confidence: confidence.get(section.number) ?? null,
          checkpointScore: score.get(section.number) ?? null,
          hasDigest: digestIds.has(section.number),
          hasCheckpoint: bankNumbers.has(section.number),
        })),
      })),
      decoded: allSections.filter((section) => readStateOf(progress.get(section.number)) === 'read')
        .length,
      sectionCount: allSections.length,
      llmConfigured,
    };
    res.json(body);
  });

  router.get('/book/sections/:number', async (req, res) => {
    const book = await resolveBook(db, requestBookId(req));
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const parsed = sectionNumberSchema.safeParse(req.params.number);
    if (!parsed.success)
      return sendError(res, 400, 'invalid_section', 'Use a section number like 5.2.');

    const section = await db.section.findUnique({
      where: { bookId_number: { bookId: book.id, number: parsed.data } },
      include: {
        chapter: true,
        subsections: { orderBy: { orderIndex: 'asc' } },
        figures: { orderBy: { number: 'asc' } },
      },
    });
    if (!section) return sendError(res, 404, 'not_found', `No section ${parsed.data}.`);

    const [previous, next] = await Promise.all([
      db.section.findFirst({
        where: { bookId: book.id, orderIndex: { lt: section.orderIndex } },
        orderBy: { orderIndex: 'desc' },
        select: { number: true, title: true },
      }),
      db.section.findFirst({
        where: { bookId: book.id, orderIndex: { gt: section.orderIndex } },
        orderBy: { orderIndex: 'asc' },
        select: { number: true, title: true },
      }),
    ]);

    const body: SectionResponse = {
      number: section.number,
      slug: section.slug,
      title: section.title,
      summary: section.summary,
      readingMinutes: section.readingMinutes,
      readState: 'unread',
      chapter: {
        number: section.chapter.number,
        slug: section.chapter.slug,
        title: section.chapter.title,
      },
      intro: section.intro,
      subsections: section.subsections.map(({ number, title, markdown }) => ({
        number,
        title,
        markdown,
      })),
      figures: section.figures
        // Figure numbers sort as text ("5.10" < "5.3"); order them numerically.
        .sort((a, b) => Number(a.number.split('.')[1]) - Number(b.number.split('.')[1]))
        .map((figure) => ({
          number: figure.number,
          caption: figure.caption,
          url: figureUrl(figure.number),
          subsectionNumber: figure.subsectionNumber,
        })),
      wordCount: section.wordCount,
      previous,
      next,
    };
    res.json(body);
  });

  router.get('/glossary', async (req, res) => {
    const book = await resolveBook(db, requestBookId(req));
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const terms = await glossaryEntries(db, content, { q }, book.id);
    // Matches on the term itself first, then matches in the definition.
    const needle = q.toLowerCase();
    const ranked = q
      ? [...terms].sort(
          (a, b) =>
            Number(!a.term.toLowerCase().includes(needle)) -
            Number(!b.term.toLowerCase().includes(needle)),
        )
      : terms;
    const body: GlossaryPage = { terms: ranked };
    res.json(body);
  });

  router.get('/figures/:number', async (req, res) => {
    const book = await resolveBook(db, requestBookId(req));
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const parsed = figureNumberSchema.safeParse(req.params.number);
    if (!parsed.success)
      return sendError(res, 400, 'invalid_figure', 'Use a figure number like 5.3.');

    const figure = await db.figure.findUnique({
      where: { bookId_number: { bookId: book.id, number: parsed.data } },
      include: { image: true },
    });
    if (!figure) return sendError(res, 404, 'not_found', `No figure ${parsed.data}.`);

    // The ingest stores the bytes in the database, so a host without content/figures serves them.
    if (figure.image) {
      res.type(path.extname(figure.fileName) || 'png');
      res.setHeader('cache-control', 'public, max-age=86400');
      res.setHeader('x-content-type-options', 'nosniff');
      return res.send(Buffer.from(figure.image.data));
    }

    // fileName comes from the ingest, never from the request; `root` keeps it inside figuresDir.
    res.sendFile(
      figure.fileName,
      { root: figuresDir, maxAge: '1d', headers: { 'X-Content-Type-Options': 'nosniff' } },
      (error) => {
        if (error && !res.headersSent) {
          sendError(
            res,
            404,
            'not_found',
            `Figure ${parsed.data} has not been downloaded. Run pnpm content:ingest.`,
          );
        }
      },
    );
  });

  return router;
}

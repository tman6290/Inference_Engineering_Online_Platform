import { DEFAULT_BOOK_ID } from '@forward-pass/shared';
import { ensureDefaultBook } from '../books/default';
import type { Db } from '../db';
import type { ParsedBook } from './ingest';

export interface TableReport {
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

export type StoreReport = Record<
  'pages' | 'chapters' | 'sections' | 'subsections' | 'figures' | 'glossaryTerms',
  TableReport
>;

interface TableOps<Row> {
  key: (row: Row) => string | number;
  existing: () => Promise<Row[]>;
  create: (row: Row) => Promise<unknown>;
  update: (row: Row) => Promise<unknown>;
  remove: (keys: (string | number)[]) => Promise<unknown>;
}

/** Field-by-field equality on the columns we write; ignores key order. */
function same(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  return keys.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));
}

/** Creates, updates or skips each desired row; returns which keys to delete afterwards. */
async function upsertRows<Row extends Record<string, unknown>>(
  desired: Row[],
  ops: TableOps<Row>,
): Promise<{ report: TableReport; stale: (string | number)[] }> {
  const report: TableReport = { created: 0, updated: 0, unchanged: 0, deleted: 0 };
  const current = new Map((await ops.existing()).map((row) => [ops.key(row), row]));
  for (const row of desired) {
    const existing = current.get(ops.key(row));
    if (!existing) {
      await ops.create(row);
      report.created++;
    } else if (!same(row, existing)) {
      await ops.update(row);
      report.updated++;
    } else {
      report.unchanged++;
    }
    current.delete(ops.key(row));
  }
  return { report, stale: [...current.keys()] };
}

/**
 * Writes the parsed book to Postgres. Unchanged rows are left alone, so a second run with the same
 * input reports zero created, updated and deleted. Rows that disappeared from the book are removed.
 */
export async function storeBook(
  db: Db,
  book: ParsedBook,
  figureFileNames: Map<string, string>,
  bookId: string = DEFAULT_BOOK_ID,
): Promise<StoreReport> {
  if (bookId === DEFAULT_BOOK_ID) {
    await ensureDefaultBook(db);
  }

  const pages = [...book.front, ...book.back].map((page, index) => ({
    bookId,
    slug: page.slug,
    title: page.title,
    summary: page.summary,
    url: page.url,
    markdown: page.markdown,
    placement: page.kind as string,
    orderIndex: index,
  }));

  const chapters = book.chapters.map((chapter) => ({
    bookId,
    number: chapter.number,
    slug: chapter.slug,
    title: chapter.title,
    summary: chapter.summary,
    url: chapter.url,
    intro: chapter.intro,
  }));

  const rawSections = book.chapters
    .flatMap((chapter) => chapter.sections)
    .map((section, index) => ({
      bookId,
      number: section.number,
      chapterNumber: section.chapterNumber,
      slug: section.slug,
      title: section.title,
      summary: section.summary,
      url: section.url,
      intro: section.intro,
      wordCount: section.wordCount,
      readingMinutes: section.readingMinutes,
      orderIndex: index,
      boldTerms: section.boldTerms,
    }));

  const rawSubsections = book.chapters
    .flatMap((chapter) => chapter.sections)
    .flatMap((section) =>
      section.subsections.map((sub, index) => ({
        bookId,
        number: sub.number,
        sectionNumber: section.number,
        title: sub.title,
        markdown: sub.markdown,
        orderIndex: index,
      })),
    );

  const rawFigures = book.figures.map((figure) => ({
    bookId,
    number: figure.number,
    caption: figure.caption,
    sourceUrl: figure.sourceUrl,
    fileName: figureFileNames.get(figure.number) ?? `${figure.number}.png`,
    chapterNumber: figure.chapterNumber,
    pageSlug: figure.pageSlug,
    sectionNumber: figure.sectionNumber,
    subsectionNumber: figure.subsectionNumber,
  }));

  const glossary = book.glossary.map((term) => ({
    bookId,
    slug: term.slug,
    term: term.term,
    definition: term.definition,
    sectionNumber: term.sectionNumber,
  }));

  type PageRow = (typeof pages)[number];
  type ChapterRow = (typeof chapters)[number];
  type TermRow = (typeof glossary)[number];

  const pageOps: TableOps<PageRow> = {
    key: (row) => row.slug,
    existing: () => db.bookPage.findMany({ where: { bookId } }),
    create: (row) => db.bookPage.create({ data: row }),
    update: (row) =>
      db.bookPage.update({ where: { bookId_slug: { bookId, slug: row.slug } }, data: row }),
    remove: (keys) => db.bookPage.deleteMany({ where: { bookId, slug: { in: keys as string[] } } }),
  };
  const chapterOps: TableOps<ChapterRow> = {
    key: (row) => row.number,
    existing: () => db.chapter.findMany({ where: { bookId } }),
    create: (row) => db.chapter.create({ data: row }),
    update: (row) =>
      db.chapter.update({ where: { bookId_number: { bookId, number: row.number } }, data: row }),
    remove: (keys) =>
      db.chapter.deleteMany({ where: { bookId, number: { in: keys as number[] } } }),
  };
  const termOps: TableOps<TermRow> = {
    key: (row) => row.slug,
    existing: () => db.glossaryTerm.findMany({ where: { bookId } }),
    create: (row) => db.glossaryTerm.create({ data: row }),
    update: (row) =>
      db.glossaryTerm.update({ where: { bookId_slug: { bookId, slug: row.slug } }, data: row }),
    remove: (keys) =>
      db.glossaryTerm.deleteMany({ where: { bookId, slug: { in: keys as string[] } } }),
  };

  // Section.orderIndex is unique per book. If the order changed, park every row on a negative
  // index first so re-numbering can't collide with a row that hasn't moved yet.
  const currentOrder = await db.section.findMany({
    where: { bookId },
    select: { number: true, orderIndex: true },
  });
  const reordered = currentOrder.some(
    (row) =>
      rawSections.find((section) => section.number === row.number)?.orderIndex !== row.orderIndex,
  );
  if (reordered) {
    await db.$executeRawUnsafe(
      'UPDATE "Section" SET "orderIndex" = -"orderIndex" - 1 WHERE "bookId" = $1',
      bookId,
    );
  }

  // Parents before children on the way in; children before parents when deleting.
  const pageResult = await upsertRows(pages, pageOps);
  const chapterResult = await upsertRows(chapters, chapterOps);

  const chapterRows = await db.chapter.findMany({
    where: { bookId },
    select: { id: true, number: true },
  });
  const chapterIdByNumber = new Map(chapterRows.map((c) => [c.number, c.id]));

  const sections = rawSections.map((section) => ({
    ...section,
    chapterId: chapterIdByNumber.get(section.chapterNumber)!,
  }));
  type SectionRow = (typeof sections)[number];
  const sectionOps: TableOps<SectionRow> = {
    key: (row) => row.number,
    existing: () => db.section.findMany({ where: { bookId } }),
    create: (row) => db.section.create({ data: row }),
    update: (row) =>
      db.section.update({ where: { bookId_number: { bookId, number: row.number } }, data: row }),
    remove: (keys) =>
      db.section.deleteMany({ where: { bookId, number: { in: keys as string[] } } }),
  };
  const sectionResult = await upsertRows(sections, sectionOps);

  const sectionRows = await db.section.findMany({
    where: { bookId },
    select: { id: true, number: true },
  });
  const sectionIdByNumber = new Map(sectionRows.map((s) => [s.number, s.id]));

  const subsections = rawSubsections.map((sub) => ({
    ...sub,
    sectionId: sectionIdByNumber.get(sub.sectionNumber)!,
  }));
  type SubsectionRow = (typeof subsections)[number];
  const subsectionOps: TableOps<SubsectionRow> = {
    key: (row) => row.number,
    existing: () => db.subsection.findMany({ where: { bookId } }),
    create: (row) => db.subsection.create({ data: row }),
    update: (row) =>
      db.subsection.update({
        where: { bookId_number: { bookId, number: row.number } },
        data: row,
      }),
    remove: (keys) =>
      db.subsection.deleteMany({ where: { bookId, number: { in: keys as string[] } } }),
  };
  const subsectionResult = await upsertRows(subsections, subsectionOps);

  const subsectionRows = await db.subsection.findMany({
    where: { bookId },
    select: { id: true, number: true },
  });
  const subsectionIdByNumber = new Map(subsectionRows.map((s) => [s.number, s.id]));

  const figures = rawFigures.map((figure) => ({
    ...figure,
    chapterId:
      figure.chapterNumber !== null ? (chapterIdByNumber.get(figure.chapterNumber) ?? null) : null,
    sectionId:
      figure.sectionNumber !== null ? (sectionIdByNumber.get(figure.sectionNumber) ?? null) : null,
    subsectionId:
      figure.subsectionNumber !== null
        ? (subsectionIdByNumber.get(figure.subsectionNumber) ?? null)
        : null,
  }));
  type FigureRow = (typeof figures)[number];
  const figureOps: TableOps<FigureRow> = {
    key: (row) => row.number,
    existing: () => db.figure.findMany({ where: { bookId } }),
    create: (row) => db.figure.create({ data: row }),
    update: (row) =>
      db.figure.update({ where: { bookId_number: { bookId, number: row.number } }, data: row }),
    remove: (keys) => db.figure.deleteMany({ where: { bookId, number: { in: keys as string[] } } }),
  };
  const figureResult = await upsertRows(figures, figureOps);
  const termResult = await upsertRows(glossary, termOps);

  const deletionOrder = [
    [termResult, termOps.remove],
    [figureResult, figureOps.remove],
    [subsectionResult, subsectionOps.remove],
    [sectionResult, sectionOps.remove],
    [chapterResult, chapterOps.remove],
    [pageResult, pageOps.remove],
  ] as const;
  for (const [result, remove] of deletionOrder) {
    if (result.stale.length === 0) continue;
    await remove(result.stale);
    result.report.deleted = result.stale.length;
  }

  return {
    pages: pageResult.report,
    chapters: chapterResult.report,
    sections: sectionResult.report,
    subsections: subsectionResult.report,
    figures: figureResult.report,
    glossaryTerms: termResult.report,
  };
}

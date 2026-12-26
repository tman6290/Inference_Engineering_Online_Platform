import type { CreateBookRequest } from '@forward-pass/shared';
import type { Db } from '../db';
import type { BookRecord } from './default';
import { cleanSlug } from './parsers/types';

async function uniqueBookSlug(db: Db, desired: string): Promise<string> {
  const base = cleanSlug(desired, 'book').slice(0, 72) || 'book';
  const existing = await db.book.findMany({
    where: {
      OR: [{ slug: base }, { slug: { startsWith: `${base}-` } }],
    },
    select: { slug: true },
  });
  const used = new Set(existing.map((row) => row.slug));
  if (!used.has(base)) return base;
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

const COVER_MAX_BYTES = 5 * 1024 * 1024;
const COVER_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

function decodeCoverDataUrl(
  dataUrl: string | null | undefined,
): { bytes: Uint8Array<ArrayBuffer>; mime: string } | null {
  if (!dataUrl) return null;
  const match = COVER_DATA_URL_RE.exec(dataUrl.trim());
  if (!match) return null;
  const mime = match[1]!.toLowerCase();
  const b64 = match[2]!.replace(/\s+/g, '');
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.byteLength === 0 || buf.byteLength > COVER_MAX_BYTES) return null;
  const bytes = new Uint8Array(buf.byteLength);
  bytes.set(buf);
  return { bytes, mime };
}

/**
 * Persists a parsed textbook draft as a new `Book` with all chapters, sections, subsections, and
 * glossary terms inside a single database transaction.
 */
export async function createBookFromDraft(db: Db, draft: CreateBookRequest): Promise<BookRecord> {
  const slug = await uniqueBookSlug(db, draft.slug || draft.title);
  const cover = decodeCoverDataUrl(draft.coverDataUrl);

  return db.$transaction(async (tx) => {
    const book = await tx.book.create({
      data: {
        slug,
        title: draft.title,
        author: draft.author,
        subtitle: draft.subtitle,
        description: draft.description,
        sourceKind: draft.sourceKind,
        accent: draft.accent,
        isDefault: false,
        lastOpenedAt: new Date(),
        ...(cover ? { coverImage: cover.bytes, coverMime: cover.mime } : {}),
      },
    });

    let globalSectionOrder = 0;
    const seenChapterNumbers = new Set<number>();
    const seenChapterSlugs = new Set<string>();
    const seenSectionNumbers = new Set<string>();
    const seenSubsectionNumbers = new Set<string>();

    for (const rawChapter of draft.chapters) {
      let chapterNumber = rawChapter.number;
      while (seenChapterNumbers.has(chapterNumber)) chapterNumber += 1;
      seenChapterNumbers.add(chapterNumber);

      let chapterSlug = rawChapter.slug;
      let chSuffix = 2;
      while (seenChapterSlugs.has(chapterSlug)) {
        chapterSlug = `${rawChapter.slug}-${chSuffix++}`;
      }
      seenChapterSlugs.add(chapterSlug);

      const chapter = await tx.chapter.create({
        data: {
          bookId: book.id,
          number: chapterNumber,
          slug: chapterSlug,
          title: rawChapter.title,
          summary: rawChapter.summary,
          url: '',
          intro: rawChapter.intro,
        },
      });

      for (const rawSection of rawChapter.sections) {
        if (seenSectionNumbers.has(rawSection.number)) continue;
        seenSectionNumbers.add(rawSection.number);

        const section = await tx.section.create({
          data: {
            bookId: book.id,
            number: rawSection.number,
            chapterNumber: chapter.number,
            chapterId: chapter.id,
            slug: rawSection.slug,
            title: rawSection.title,
            summary: rawSection.summary,
            url: '',
            intro: rawSection.intro,
            wordCount: rawSection.wordCount,
            readingMinutes: rawSection.readingMinutes,
            orderIndex: globalSectionOrder++,
            boldTerms: rawSection.boldTerms,
          },
        });

        for (let subIndex = 0; subIndex < rawSection.subsections.length; subIndex++) {
          const sub = rawSection.subsections[subIndex]!;
          if (seenSubsectionNumbers.has(sub.number)) continue;
          seenSubsectionNumbers.add(sub.number);
          await tx.subsection.create({
            data: {
              bookId: book.id,
              number: sub.number,
              sectionNumber: section.number,
              sectionId: section.id,
              title: sub.title,
              markdown: sub.markdown,
              orderIndex: subIndex,
            },
          });
        }
      }
    }

    const seenTermSlugs = new Set<string>();
    for (const rawTerm of draft.glossary) {
      const termSlug = cleanSlug(rawTerm.slug || rawTerm.term, 'term');
      if (seenTermSlugs.has(termSlug)) continue;
      seenTermSlugs.add(termSlug);
      await tx.glossaryTerm.create({
        data: {
          bookId: book.id,
          slug: termSlug,
          term: rawTerm.term,
          definition: rawTerm.definition,
          sectionNumber: rawTerm.sectionNumber,
        },
      });
    }

    return book;
  });
}

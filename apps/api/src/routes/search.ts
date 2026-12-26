import { DEFAULT_BOOK_ID, SEARCH_MAX_QUERY } from '@forward-pass/shared';
import { Router } from 'express';
import { requireAuth } from '../auth/middleware';
import { requestBookId, resolveBook } from '../books/default';
import type { LoadedContent } from '../content/load';
import type { Db } from '../db';
import { sendError } from '../http';
import { searchDocs } from '../search/docs';
import { buildIndex, search, type SearchIndex } from '../search/index';

interface SearchRouterDeps {
  db: Db;
  content: LoadedContent;
}

/**
 * GET /api/search?q= across lessons, glossary terms and exercises for the requested book.
 * Caches per bookId and rebuilds when `content.revision` changes or dynamic content updates.
 */
export function searchRouter({ db, content }: SearchRouterDeps): Router {
  const router = Router();
  router.use('/search', requireAuth);

  const cache = new Map<
    string,
    { revision: number; dynamicKey: string; index: Promise<SearchIndex> }
  >();

  async function dynamicKeyFor(bookId: string): Promise<string> {
    const [d, b, e, g] = await Promise.all([
      db.sectionDigest.aggregate({ where: { bookId }, _count: true, _max: { updatedAt: true } }),
      db.sectionBank.aggregate({ where: { bookId }, _count: true, _max: { updatedAt: true } }),
      db.sectionExercise.aggregate({ where: { bookId }, _count: true, _max: { updatedAt: true } }),
      db.glossaryTerm.count({ where: { bookId } }),
    ]);
    return `${d._count}:${d._max.updatedAt?.getTime() ?? 0}|${b._count}:${b._max.updatedAt?.getTime() ?? 0}|${e._count}:${e._max.updatedAt?.getTime() ?? 0}|${g}`;
  }

  const load = async (bookId: string) => {
    const dynamicKey = await dynamicKeyFor(bookId);
    const entry = cache.get(bookId);
    if (entry && entry.revision === content.revision && entry.dynamicKey === dynamicKey) {
      return entry.index;
    }
    const index = searchDocs(db, content, bookId)
      .then(buildIndex)
      .catch((error: unknown) => {
        cache.delete(bookId);
        throw error;
      });
    cache.set(bookId, { revision: content.revision, dynamicKey, index });
    return index;
  };
  void load(DEFAULT_BOOK_ID).catch(() => undefined);

  router.get('/search', async (req, res) => {
    const book = await resolveBook(db, requestBookId(req));
    if (!book) return sendError(res, 404, 'not_found', 'No such book.');
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, SEARCH_MAX_QUERY) : '';
    res.json(search(await load(book.id), q));
  });

  return router;
}

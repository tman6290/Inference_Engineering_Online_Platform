import {
  checkpointBankSchema,
  DEFAULT_BOOK_ID,
  digestSchema,
  exerciseSchema,
  type CheckpointBank,
  type Digest,
} from '@forward-pass/shared';
import type { Db } from '../db';
import type { LoadedContent, LoadedExercise, LoadedProject } from './load';

function toLoadedExercise(json: unknown): LoadedExercise | null {
  const parsed = exerciseSchema.safeParse(json);
  if (!parsed.success) return null;
  return {
    exercise: parsed.data,
    // DB-stored generated exercises have no local folder on disk.
    dir: '',
    solutionFiles: [],
  };
}

/**
 * Unifies static file-based `LoadedContent` (for the built-in default book) with DB-stored
 * `SectionDigest`, `SectionBank`, and `SectionExercise` rows for any book (including on-demand
 * compiled sections of the default book).
 */
export class ContentResolver {
  constructor(
    private readonly db: Db,
    private readonly content: LoadedContent,
  ) {}

  async getDigest(bookId: string, lessonId: string): Promise<Digest | null> {
    if (bookId === DEFAULT_BOOK_ID) {
      const staticDigest = this.content.digests.get(lessonId);
      if (staticDigest) return staticDigest;
    }
    const row = await this.db.sectionDigest.findUnique({
      where: { bookId_lessonId: { bookId, lessonId } },
    });
    if (!row) return null;
    const parsed = digestSchema.safeParse(row.json);
    return parsed.success ? parsed.data : null;
  }

  async getBank(bookId: string, sectionNumber: string): Promise<CheckpointBank | null> {
    if (bookId === DEFAULT_BOOK_ID) {
      const staticBank = this.content.banks.get(sectionNumber);
      if (staticBank) return staticBank;
    }
    const row = await this.db.sectionBank.findUnique({
      where: { bookId_sectionNumber: { bookId, sectionNumber } },
    });
    if (!row) return null;
    const parsed = checkpointBankSchema.safeParse(row.json);
    return parsed.success ? parsed.data : null;
  }

  async getDigestLessonIds(bookId: string): Promise<Set<string>> {
    const ids = new Set<string>();
    if (bookId === DEFAULT_BOOK_ID) {
      for (const id of this.content.digests.keys()) ids.add(id);
    }
    const rows = await this.db.sectionDigest.findMany({
      where: { bookId },
      select: { lessonId: true },
    });
    for (const row of rows) ids.add(row.lessonId);
    return ids;
  }

  async getBankSectionNumbers(bookId: string): Promise<Set<string>> {
    const numbers = new Set<string>();
    if (bookId === DEFAULT_BOOK_ID) {
      for (const num of this.content.banks.keys()) numbers.add(num);
    }
    const rows = await this.db.sectionBank.findMany({
      where: { bookId },
      select: { sectionNumber: true },
    });
    for (const row of rows) numbers.add(row.sectionNumber);
    return numbers;
  }

  async getExercisesForSection(bookId: string, lessonId: string): Promise<LoadedExercise[]> {
    const byId = new Map<string, LoadedExercise>();
    if (bookId === DEFAULT_BOOK_ID) {
      for (const entry of this.content.exercises.values()) {
        if (entry.exercise.sectionNumber === lessonId) {
          byId.set(entry.exercise.id, entry);
        }
      }
    }
    const rows = await this.db.sectionExercise.findMany({
      where: { bookId, sectionNumber: lessonId },
      orderBy: { createdAt: 'asc' },
    });
    for (const row of rows) {
      if (byId.has(row.exerciseId)) continue;
      const loaded = toLoadedExercise(row.json);
      if (loaded) byId.set(loaded.exercise.id, loaded);
    }
    return [...byId.values()];
  }

  async getExercise(bookId: string, exerciseId: string): Promise<LoadedExercise | null> {
    if (bookId === DEFAULT_BOOK_ID) {
      const staticExercise = this.content.exercises.get(exerciseId);
      if (staticExercise) return staticExercise;
    }
    const row = await this.db.sectionExercise.findUnique({
      where: { bookId_exerciseId: { bookId, exerciseId } },
    });
    return row ? toLoadedExercise(row.json) : null;
  }

  async getAllExercises(bookId: string): Promise<LoadedExercise[]> {
    const byId = new Map<string, LoadedExercise>();
    if (bookId === DEFAULT_BOOK_ID) {
      for (const [id, entry] of this.content.exercises) {
        byId.set(id, entry);
      }
    }
    const rows = await this.db.sectionExercise.findMany({
      where: { bookId },
      orderBy: [{ sectionNumber: 'asc' }, { createdAt: 'asc' }],
    });
    for (const row of rows) {
      if (byId.has(row.exerciseId)) continue;
      const loaded = toLoadedExercise(row.json);
      if (loaded) byId.set(loaded.exercise.id, loaded);
    }
    return [...byId.values()];
  }

  async getAllDigests(bookId: string): Promise<Map<string, Digest>> {
    const map = new Map<string, Digest>();
    if (bookId === DEFAULT_BOOK_ID) {
      for (const [lessonId, digest] of this.content.digests) {
        map.set(lessonId, digest);
      }
    }
    const rows = await this.db.sectionDigest.findMany({
      where: { bookId },
    });
    for (const row of rows) {
      if (map.has(row.lessonId)) continue;
      const parsed = digestSchema.safeParse(row.json);
      if (parsed.success) map.set(row.lessonId, parsed.data);
    }
    return map;
  }

  getProjects(bookId: string): LoadedProject[] {
    if (bookId !== DEFAULT_BOOK_ID) return [];
    return [...this.content.projects.values()];
  }
}

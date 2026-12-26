import type { CompleteResult, LlmClient } from '@forward-pass/llm';
import {
  checkpointBankSchema,
  DEFAULT_BOOK_ID,
  digestSchema,
  exerciseSchema,
  gradeExercise,
  type CheckpointBank,
  type Digest,
  type Exercise,
} from '@forward-pass/shared';
import { strToU8, zipSync } from 'fflate';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { balanceQuestionOptions, createCourseCompiler } from '../src/books/compiler';
import { emptyContent, type LoadedContent } from '../src/content/load';
import { ContentResolver } from '../src/content/resolver';
import type { Db } from '../src/db';
import { createApp } from '../src/app';
import { sessionId } from '../src/auth/sessions';
import { digest11 } from './fixtures/content';
import {
  noTestDatabase,
  registeredAgent,
  resetDatabase,
  SESSION_SECRET,
  testApp,
  testDb,
} from './helpers';

function buildMinimalPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = lines
    .map(
      (text, idx) =>
        `BT /F1 ${idx === 0 ? 20 : 11} Tf 54 ${720 - idx * 24} Td (${esc(text)}) Tj ET`,
    )
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((obj, idx) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function makeMc(n: number) {
  return {
    kind: 'scenario_mc' as const,
    subsectionNumber: '1.1.1',
    difficulty: 2 as const,
    prompt: `Scenario question ${n}?`,
    answerFormat: 'Choose one option',
    explanation: `Because reason ${n}.`,
    reread: '1.1.1',
    sourceQuote: 'queue requests into shared batches',
    options: [`Right ${n}`, `Wrong A ${n}`, `Wrong B ${n}`, `Wrong C ${n}`],
    correctIndex: 0,
    acceptedCopy: 'Correct.',
    rejectedCopy: 'Try again.',
    hint: 'Think about throughput.',
  };
}

function makeCalc(n: number) {
  return {
    kind: 'calculation' as const,
    subsectionNumber: '1.1.1',
    difficulty: 2 as const,
    prompt: `Compute ${n} * 10 tokens/sec.`,
    answerFormat: 'number, in tokens/s',
    explanation: `Multiply ${n} by 10.`,
    reread: '1.1',
    sourceQuote: 'ten tokens per step',
    answer: n * 10,
    tolerance: { kind: 'absolute' as const, value: 0.1 },
    unit: 'tokens/s',
    acceptedUnits: [],
    methodHint: 'Multiply batch size by rate.',
    workedSolution: `${n} * 10 = ${n * 10} tokens/s.`,
  };
}

function makeText(n: number) {
  return {
    kind: 'text' as const,
    subsectionNumber: '1.1.1',
    difficulty: 1 as const,
    prompt: `What term describes grouping requests #${n}?`,
    answerFormat: 'one word',
    explanation: 'Grouping requests together is batching.',
    reread: '1.1',
    sourceQuote: 'batching groups requests together',
    acceptedAnswers: ['batching', 'batch'],
    hint: 'Starts with b.',
  };
}

interface FakeCompilerStore {
  digests: Map<
    string,
    {
      bookId: string;
      lessonId: string;
      json: unknown;
      model: string | null;
      costUsd: number | null;
    }
  >;
  banks: Map<
    string,
    {
      bookId: string;
      sectionNumber: string;
      json: unknown;
      model: string | null;
      costUsd: number | null;
    }
  >;
  exercises: Map<
    string,
    { bookId: string; exerciseId: string; sectionNumber: string; json: unknown }
  >;
  glossary: Map<
    string,
    { bookId: string; slug: string; term: string; definition: string; sectionNumber: string | null }
  >;
  jobs: Map<string, Record<string, unknown>>;
}

function createFakeDb(store: FakeCompilerStore): Db {
  const book = { id: 'book-1', slug: 'systems-book', title: 'Systems Book', author: 'A. Author' };
  const section11 = {
    id: 'sec-1-1',
    bookId: book.id,
    chapterNumber: 1,
    chapter: { number: 1, title: 'Batching' },
    number: '1.1',
    title: 'Dynamic Batching',
    intro: 'We queue requests into shared batches for ten tokens per step.',
    orderIndex: 0,
    subsections: [
      { number: '1.1.1', title: 'Queue Mechanics', markdown: 'Batching groups requests together.' },
    ],
  };

  return {
    book: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === book.id ? book : null,
      ),
    },
    section: {
      findUnique: vi.fn(
        async ({ where }: { where: { bookId_number: { bookId: string; number: string } } }) =>
          where.bookId_number.bookId === book.id && where.bookId_number.number === '1.1'
            ? section11
            : null,
      ),
      findMany: vi.fn(async () => [section11]),
    },
    sectionDigest: {
      findUnique: vi.fn(
        async ({ where }: { where: { bookId_lessonId: { bookId: string; lessonId: string } } }) => {
          const key = `${where.bookId_lessonId.bookId}:${where.bookId_lessonId.lessonId}`;
          return store.digests.get(key) ?? null;
        },
      ),
      findMany: vi.fn(async ({ where }: { where: { bookId: string } }) =>
        [...store.digests.values()].filter((row) => row.bookId === where.bookId),
      ),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = `${where.bookId_lessonId.bookId}:${where.bookId_lessonId.lessonId}`;
        const next = store.digests.has(key) ? { ...store.digests.get(key)!, ...update } : create;
        store.digests.set(key, next);
        return next;
      }),
    },
    sectionBank: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { bookId_sectionNumber: { bookId: string; sectionNumber: string } };
        }) => {
          const key = `${where.bookId_sectionNumber.bookId}:${where.bookId_sectionNumber.sectionNumber}`;
          return store.banks.get(key) ?? null;
        },
      ),
      findMany: vi.fn(async ({ where }: { where: { bookId: string } }) =>
        [...store.banks.values()].filter((row) => row.bookId === where.bookId),
      ),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = `${where.bookId_sectionNumber.bookId}:${where.bookId_sectionNumber.sectionNumber}`;
        const next = store.banks.has(key) ? { ...store.banks.get(key)!, ...update } : create;
        store.banks.set(key, next);
        return next;
      }),
    },
    sectionExercise: {
      findUnique: vi.fn(
        async ({
          where,
        }: {
          where: { bookId_exerciseId: { bookId: string; exerciseId: string } };
        }) => {
          const key = `${where.bookId_exerciseId.bookId}:${where.bookId_exerciseId.exerciseId}`;
          return store.exercises.get(key) ?? null;
        },
      ),
      findMany: vi.fn(async ({ where }: { where: { bookId: string; sectionNumber?: string } }) =>
        [...store.exercises.values()].filter(
          (row) =>
            row.bookId === where.bookId &&
            (!where.sectionNumber || row.sectionNumber === where.sectionNumber),
        ),
      ),
      upsert: vi.fn(async ({ where, create, update }) => {
        const key = `${where.bookId_exerciseId.bookId}:${where.bookId_exerciseId.exerciseId}`;
        const next = store.exercises.has(key)
          ? { ...store.exercises.get(key)!, ...update }
          : create;
        store.exercises.set(key, next);
        return next;
      }),
    },
    glossaryTerm: {
      upsert: vi.fn(async ({ where, create }) => {
        const key = `${where.bookId_slug.bookId}:${where.bookId_slug.slug}`;
        if (!store.glossary.has(key)) store.glossary.set(key, create);
        return store.glossary.get(key)!;
      }),
    },
    generationJob: {
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => store.jobs.get(where.id) ?? null,
      ),
      update: vi.fn(async ({ where, data }) => {
        const next = { ...(store.jobs.get(where.id) ?? {}), ...data };
        store.jobs.set(where.id, next);
        return next;
      }),
    },
  } as unknown as Db;
}

describe('ContentResolver', () => {
  it('merges static default-book content with DB-stored content cleanly', async () => {
    const content: LoadedContent = emptyContent();
    const staticDigest = digestSchema.parse(digest11);
    content.digests.set('1.1', staticDigest);
    content.projects.set('proj-1', {
      spec: { number: 1, slug: 'proj-1', title: 'Proj 1' } as never,
      brief: 'Brief',
    });

    const dbDigest12 = digestSchema.parse({
      ...digest11,
      lesson: '1.2',
      checkQuestion: {
        ...digest11.checkQuestion,
        id: '1.2-check',
        sectionNumber: '1.2',
      },
    });
    const dbBank12: CheckpointBank = checkpointBankSchema.parse({
      sectionNumber: '1.2',
      questions: [
        ...Array.from({ length: 12 }, (_, i) => ({
          ...makeMc(i + 1),
          id: `1.2-mc-${String(i + 1).padStart(2, '0')}`,
          sectionNumber: '1.2',
        })),
        ...Array.from({ length: 5 }, (_, i) => ({
          ...makeCalc(i + 1),
          id: `1.2-calc-${String(i + 1).padStart(2, '0')}`,
          sectionNumber: '1.2',
        })),
        ...Array.from({ length: 7 }, (_, i) => ({
          ...makeText(i + 1),
          id: `1.2-text-${String(i + 1).padStart(2, '0')}`,
          sectionNumber: '1.2',
          normalisation: {},
        })),
      ],
    });
    const dbEx: Exercise = exerciseSchema.parse({
      id: '1.2-ex-01',
      sectionNumber: '1.2',
      title: 'Batch size math',
      brief: 'Compute throughput.',
      steps: ['Multiply batch size by rate.'],
      answerFormat: 'tokens/s',
      answer: {
        kind: 'calculation',
        answer: 40,
        tolerance: { kind: 'absolute', value: 0.1 },
        unit: 'tokens/s',
        acceptedUnits: [],
      },
      solution: {
        walkthrough: '4 * 10 = 40.',
        finalAnswer: { kind: 'calculation', value: 40, unit: 'tokens/s' },
      },
      starterFiles: [],
      estimatedMinutes: 10,
    });

    const store: FakeCompilerStore = {
      digests: new Map([
        [
          `${DEFAULT_BOOK_ID}:1.2`,
          {
            bookId: DEFAULT_BOOK_ID,
            lessonId: '1.2',
            json: dbDigest12,
            model: 'test',
            costUsd: 0.01,
          },
        ],
        [
          'book-1:1.1',
          { bookId: 'book-1', lessonId: '1.1', json: digest11, model: 'test', costUsd: 0.01 },
        ],
      ]),
      banks: new Map([
        [
          `${DEFAULT_BOOK_ID}:1.2`,
          {
            bookId: DEFAULT_BOOK_ID,
            sectionNumber: '1.2',
            json: dbBank12,
            model: 'test',
            costUsd: 0.02,
          },
        ],
      ]),
      exercises: new Map([
        [
          `${DEFAULT_BOOK_ID}:1.2-ex-01`,
          { bookId: DEFAULT_BOOK_ID, exerciseId: '1.2-ex-01', sectionNumber: '1.2', json: dbEx },
        ],
      ]),
      glossary: new Map(),
      jobs: new Map(),
    };

    const resolver = new ContentResolver(createFakeDb(store), content);

    // Static digest on default book
    expect((await resolver.getDigest(DEFAULT_BOOK_ID, '1.1'))?.lesson).toBe('1.1');
    // DB digest on default book (on-demand compiled chapter!)
    expect((await resolver.getDigest(DEFAULT_BOOK_ID, '1.2'))?.lesson).toBe('1.2');
    // DB digest on imported book
    expect((await resolver.getDigest('book-1', '1.1'))?.lesson).toBe('1.1');
    expect(await resolver.getDigest('book-1', '1.2')).toBeNull();

    expect([...(await resolver.getDigestLessonIds(DEFAULT_BOOK_ID))].sort()).toEqual([
      '1.1',
      '1.2',
    ]);
    expect([...(await resolver.getBankSectionNumbers(DEFAULT_BOOK_ID))]).toEqual(['1.2']);
    expect((await resolver.getBank(DEFAULT_BOOK_ID, '1.2'))?.questions).toHaveLength(24);

    const exs = await resolver.getExercisesForSection(DEFAULT_BOOK_ID, '1.2');
    expect(exs).toHaveLength(1);
    expect(exs[0]!.dir).toBe('');
    expect(await resolver.getExercise(DEFAULT_BOOK_ID, '1.2-ex-01')).not.toBeNull();
    expect(await resolver.getAllExercises(DEFAULT_BOOK_ID)).toHaveLength(1);
    expect((await resolver.getAllDigests(DEFAULT_BOOK_ID)).size).toBe(2);

    expect(resolver.getProjects(DEFAULT_BOOK_ID)).toHaveLength(1);
    expect(resolver.getProjects('book-1')).toHaveLength(0);
  });
});

describe('createCourseCompiler', () => {
  it('balances MC options evenly across A-D deterministically', () => {
    const questions = Array.from({ length: 12 }, (_, i) => ({
      ...makeMc(i + 1),
      id: `1.1-mc-${String(i + 1).padStart(2, '0')}`,
      sectionNumber: '1.1',
    }));
    const first = balanceQuestionOptions(questions, 'seed-abc');
    const second = balanceQuestionOptions(questions, 'seed-abc');
    expect(first).toEqual(second);
    const counts = [0, 0, 0, 0];
    for (const q of first) {
      if (q.kind === 'scenario_mc') counts[q.correctIndex]!++;
    }
    expect(counts).toEqual([3, 3, 3, 3]);
  });

  it('compiles digest, balanced 24-question bank, self-verified exercises, and glossary', async () => {
    const store: FakeCompilerStore = {
      digests: new Map(),
      banks: new Map(),
      exercises: new Map(),
      glossary: new Map(),
      jobs: new Map([
        [
          'job-1',
          {
            id: 'job-1',
            bookId: 'book-1',
            scope: 'section',
            targetId: '1.1',
            status: 'queued',
            completedCount: 0,
            totalCount: 1,
            message: null,
            error: null,
            costUsd: null,
          },
        ],
      ]),
    };

    const fakeLlm: LlmClient = {
      provider: 'anthropic',
      model: 'fake-model',
      async complete(params) {
        const label = params.label ?? '';
        let data: unknown;
        if (label.startsWith('compile:digest:')) {
          data = {
            oneLine: 'Batching groups requests to share one forward pass.',
            summary: 'Batching amortizes weight reads across requests queued together.',
            mechanism: [
              { title: 'Queue arrivals', body: 'Incoming requests wait briefly.' },
              { title: 'Run together', body: 'One forward pass processes all requests.' },
              { title: 'Return outputs', body: 'Each caller receives its own token.' },
            ],
            keyCards: [
              { label: 'Throughput', title: 'Scales with batch', body: 'More work per read.' },
              { label: 'Latency', title: 'Adds queue wait', body: 'Requests pause slightly.' },
            ],
            checkQuestion: makeMc(99),
            terms: ['Batching', 'Queue', 'Forward pass'],
            subsectionCards: [
              { number: '1.1.1', title: 'Queue Mechanics', hook: 'How requests group.' },
            ],
          };
        } else if (label.startsWith('compile:bank1:')) {
          data = {
            questions: [
              ...Array.from({ length: 7 }, (_, i) => makeMc(i + 1)),
              ...Array.from({ length: 5 }, (_, i) => makeCalc(i + 1)),
            ],
          };
        } else if (label.startsWith('compile:bank2:')) {
          data = {
            questions: [
              ...Array.from({ length: 5 }, (_, i) => makeMc(i + 8)),
              ...Array.from({ length: 7 }, (_, i) => makeText(i + 1)),
            ],
          };
        } else if (label.startsWith('compile:exercises:')) {
          data = {
            exercises: [
              // Valid exercise (passes gradeExercise)
              {
                title: 'Calculate batch rate',
                brief: 'Compute throughput for batch 4 at 10 tokens/s each.',
                steps: ['Multiply 4 by 10.'],
                answerFormat: 'number in tokens/s',
                answer: {
                  kind: 'calculation',
                  answer: 40,
                  tolerance: { kind: 'absolute', value: 0.1 },
                  unit: 'tokens/s',
                  acceptedUnits: [],
                },
                solution: {
                  walkthrough: '4 * 10 = 40 tokens/s.',
                  finalAnswer: { kind: 'calculation', value: 40, unit: 'tokens/s' },
                },
                estimatedMinutes: 5,
              },
              // Invalid exercise (finalAnswer does NOT pass answer key — must be discarded!)
              {
                title: 'Broken exercise',
                brief: 'Bad math.',
                steps: ['Oops.'],
                answerFormat: 'number',
                answer: {
                  kind: 'calculation',
                  answer: 40,
                  tolerance: { kind: 'absolute', value: 0.1 },
                  unit: 'tokens/s',
                  acceptedUnits: [],
                },
                solution: {
                  walkthrough: 'Wrong.',
                  finalAnswer: { kind: 'calculation', value: 999, unit: 'tokens/s' },
                },
                estimatedMinutes: 5,
              },
            ],
          };
        } else {
          data = {
            terms: [
              { term: 'Batching', definition: 'Grouping requests to execute together.' },
              { term: 'Queue', definition: 'A waiting line of pending requests.' },
              { term: 'Forward pass', definition: 'One execution of the model weights.' },
            ],
          };
        }

        const parsed = params.schema.parse(data);
        return {
          data: parsed,
          model: 'fake-model',
          attempts: 1,
          usage: { inputTokens: 100, outputTokens: 100, costUsd: 0.01 },
        } as CompleteResult<ReturnType<typeof params.schema.parse>>;
      },
    };

    const db = createFakeDb(store);
    const compiler = createCourseCompiler(fakeLlm);
    await compiler(db, 'job-1');

    const job = store.jobs.get('job-1')!;
    expect(job.status).toBe('done');
    expect(job.completedCount).toBe(1);
    expect(job.totalCount).toBe(1);
    expect(job.costUsd).toBeCloseTo(0.05, 5);
    expect(job.finishedAt).toBeInstanceOf(Date);

    // Digest saved and strictly valid
    const savedDigest = store.digests.get('book-1:1.1');
    expect(savedDigest).toBeDefined();
    const parsedDigest = digestSchema.parse(savedDigest!.json) as Digest;
    expect(parsedDigest.lesson).toBe('1.1');
    expect(parsedDigest.checkQuestion.sectionNumber).toBe('1.1');

    // Bank saved, 24 questions, strictly valid, balanced MC indices
    const savedBank = store.banks.get('book-1:1.1');
    expect(savedBank).toBeDefined();
    const parsedBank = checkpointBankSchema.parse(savedBank!.json);
    expect(parsedBank.questions).toHaveLength(24);
    const mcCounts = [0, 0, 0, 0];
    for (const q of parsedBank.questions) {
      if (q.kind === 'scenario_mc') mcCounts[q.correctIndex]!++;
    }
    expect(mcCounts).toEqual([3, 3, 3, 3]);

    // Only the self-verified exercise was saved
    expect(store.exercises.size).toBe(1);
    const savedEx = exerciseSchema.parse(store.exercises.get('book-1:1.1-ex-01')!.json);
    expect(gradeExercise(savedEx, savedEx.solution.finalAnswer).accepted).toBe(true);

    // Glossary terms extracted
    expect(store.glossary.size).toBe(3);
  });

  it('handles 0 subsections, invalid subsection/reread refs, non-quantitative banks, and chapter slug scope', async () => {
    const store: FakeCompilerStore = {
      digests: new Map(),
      banks: new Map(),
      exercises: new Map(),
      glossary: new Map(),
      jobs: new Map([
        [
          'job-ch-slug',
          {
            id: 'job-ch-slug',
            bookId: 'book-1',
            scope: 'chapter',
            targetId: 'batching',
            status: 'queued',
            completedCount: 0,
            totalCount: 1,
            message: null,
            error: null,
            costUsd: null,
          },
        ],
      ]),
    };

    const book = { id: 'book-1', slug: 'systems-book', title: 'Systems Book', author: 'A. Author' };
    const noSubSection = {
      id: 'sec-1-1',
      bookId: book.id,
      chapterNumber: 1,
      chapter: { number: 1, title: 'Batching' },
      number: '1.1',
      title: 'Qualitative Intro',
      intro: 'Good systems communicate trade-offs clearly without heavy equations.',
      orderIndex: 0,
      subsections: [],
    };
    const db = {
      ...createFakeDb(store),
      chapter: {
        findFirst: vi.fn(async ({ where }: { where: { OR: Array<Record<string, unknown>> } }) =>
          where.OR.some((clause) => clause.slug === 'batching' || clause.number === 1)
            ? { number: 1 }
            : null,
        ),
      },
      section: {
        findUnique: vi.fn(async () => noSubSection),
        findMany: vi.fn(async () => [noSubSection]),
      },
    } as unknown as Db;

    const fakeLlm: LlmClient = {
      provider: 'anthropic',
      model: 'fake-model',
      async complete(params) {
        const label = params.label ?? '';
        let data: unknown;
        if (label.startsWith('compile:digest:')) {
          data = {
            oneLine: 'Qualitative systems design balances reliability and clarity.',
            summary: 'This section discusses engineering trade-offs in prose.',
            mechanism: [
              { title: 'Clarify goals', body: 'Align teams on constraints early.' },
              { title: 'Measure reality', body: 'Collect production signals first.' },
              { title: 'Iterate safely', body: 'Roll out changes incrementally.' },
            ],
            keyCards: [
              { label: 'Clarity', title: 'Explicit trade-offs', body: 'Document what you skip.' },
              { label: 'Safety', title: 'Small changes', body: 'Reduce blast radius.' },
            ],
            checkQuestion: {
              ...makeMc(1),
              subsectionNumber: '1.1.9',
              reread: ' 1.1.9 ',
              sourceQuote:
                'this quote intentionally contains many extra words beyond the twenty five word soft limit so we verify that normalization trims it cleanly without failing validation',
            },
            terms: ['Trade-off', 'Signal', 'Rollout'],
            subsectionCards: [{ number: '1.1.9', title: 'Ghost Sub', hook: 'Should be dropped.' }],
          };
        } else if (label.startsWith('compile:bank1:')) {
          data = {
            questions: Array.from({ length: 12 }, (_, i) => ({
              ...makeMc(i + 1),
              subsectionNumber: '1.1.9',
              reread: '9.9.9',
            })),
          };
        } else if (label.startsWith('compile:bank2:')) {
          data = {
            questions: [
              ...Array.from({ length: 5 }, (_, i) => ({
                ...makeMc(i + 13),
                subsectionNumber: '1.1.9',
                reread: '9.9.9',
              })),
              ...Array.from({ length: 7 }, (_, i) => ({
                ...makeText(i + 1),
                subsectionNumber: '1.1.9',
                reread: '9.9.9',
              })),
            ],
          };
        } else if (label.startsWith('compile:exercises:')) {
          data = {
            exercises: [
              {
                title: 'Name the practice',
                brief: 'Identify the term for grouping requests together.',
                steps: ['Read the section summary.'],
                answerFormat: 'one word',
                answer: { kind: 'text', acceptedAnswers: ['batching'] },
                solution: {
                  walkthrough: 'Grouping requests is called batching.',
                  finalAnswer: { kind: 'text', text: 'batching' },
                },
                estimatedMinutes: 5,
              },
            ],
          };
        } else {
          data = {
            terms: [{ term: 'Trade-off', definition: 'Balancing competing engineering goals.' }],
          };
        }
        return {
          data: params.schema.parse(data),
          model: 'fake-model',
          attempts: 1,
          usage: { inputTokens: 50, outputTokens: 50, costUsd: 0.005 },
        } as CompleteResult<ReturnType<typeof params.schema.parse>>;
      },
    };

    const compiler = createCourseCompiler(fakeLlm);
    await compiler(db, 'job-ch-slug');

    const job = store.jobs.get('job-ch-slug')!;
    expect(job.status).toBe('done');
    const savedDigest = digestSchema.parse(store.digests.get('book-1:1.1')!.json);
    expect(savedDigest.subsectionCards).toEqual([]);
    expect(savedDigest.checkQuestion.subsectionNumber).toBeNull();
    expect(savedDigest.checkQuestion.reread).toBe('1.1');

    const savedBank = checkpointBankSchema.parse(store.banks.get('book-1:1.1')!.json);
    expect(savedBank.questions).toHaveLength(24);
    expect(savedBank.questions.every((q) => q.subsectionNumber === null)).toBe(true);
    expect(savedBank.questions.every((q) => q.reread === '1.1')).toBe(true);
  });

  it('marks job as failed when the LLM throws', async () => {
    const store: FakeCompilerStore = {
      digests: new Map(),
      banks: new Map(),
      exercises: new Map(),
      glossary: new Map(),
      jobs: new Map([
        [
          'job-fail',
          {
            id: 'job-fail',
            bookId: 'book-1',
            scope: 'section',
            targetId: '1.1',
            status: 'queued',
            completedCount: 0,
            totalCount: 1,
            message: null,
            error: null,
            costUsd: null,
          },
        ],
      ]),
    };

    const failingLlm: LlmClient = {
      provider: 'anthropic',
      model: 'fake-model',
      complete: async () => {
        throw new Error('rate limit hit');
      },
    };

    const compiler = createCourseCompiler(failingLlm);
    await compiler(createFakeDb(store), 'job-fail');

    const job = store.jobs.get('job-fail')!;
    expect(job.status).toBe('failed');
    expect(job.error).toContain('rate limit hit');
    expect(job.finishedAt).toBeInstanceOf(Date);
  });
});

describe('POST /api/books/parse (unit with mocked auth session)', () => {
  const token = 'unit-test-token-123';
  const mockedDb = {
    session: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === sessionId(token, SESSION_SECRET)
          ? {
              id: where.id,
              userId: 'u1',
              expiresAt: new Date(Date.now() + 60_000),
              lastSeenAt: new Date(),
              user: { id: 'u1', mustChangePassword: false },
            }
          : null,
      ),
      update: vi.fn(async () => ({})),
    },
  } as unknown as Db;

  it('parses Markdown files into a ParsedBookDraft', async () => {
    const app = createApp({
      db: mockedDb,
      sessions: { secret: SESSION_SECRET, secureCookies: false },
      inviteCodes: ['invite-1', 'invite-2'],
      authRateLimit: 1000,
    });
    const res = await request(app)
      .post('/api/books/parse')
      .set('Cookie', `fp_session=${token}`)
      .send({
        title: 'Mini Guide',
        author: 'Ada',
        files: [
          {
            name: '01-intro.md',
            content: '# Chapter 1: Intro\n\n## Overview\n\n**Batching** improves throughput.\n',
          },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Mini Guide');
    expect(res.body.sourceKind).toBe('markdown');
    expect(res.body.chapters).toHaveLength(1);
    expect(res.body.chapters[0].sections[0].number).toBe('1.1');
  });

  it('parses raw PDF uploads into a ParsedBookDraft', async () => {
    const app = createApp({
      db: mockedDb,
      sessions: { secret: SESSION_SECRET, secureCookies: false },
      inviteCodes: ['invite-1', 'invite-2'],
      authRateLimit: 1000,
    });
    const pdfBytes = buildMinimalPdf([
      'Chapter 1: Foundations',
      'This chapter covers latency and throughput fundamentals.',
      'We measure time to first token carefully in production systems.',
    ]);
    const res = await request(app)
      .post('/api/books/parse')
      .set('Cookie', `fp_session=${token}`)
      .set('Content-Type', 'application/pdf')
      .set('X-File-Name', 'foundations.pdf')
      .send(pdfBytes);
    expect(res.status).toBe(200);
    expect(res.body.sourceKind).toBe('pdf');
    expect(res.body.chapters.length).toBeGreaterThanOrEqual(1);
  });

  it('parses raw EPUB uploads into a ParsedBookDraft with coverDataUrl', async () => {
    const app = createApp({
      db: mockedDb,
      sessions: { secret: SESSION_SECRET, secureCookies: false },
      inviteCodes: ['invite-1', 'invite-2'],
      authRateLimit: 1000,
    });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    );
    const epub = Buffer.from(
      zipSync({
        mimetype: strToU8('application/epub+zip'),
        'META-INF/container.xml': strToU8(
          '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        ),
        'OEBPS/content.opf': strToU8(
          '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB Upload Test</dc:title><dc:creator>Grace Hopper</dc:creator></metadata><manifest><item id="cov" href="cover.png" media-type="image/png" properties="cover-image"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>',
        ),
        'OEBPS/cover.png': new Uint8Array(png),
        'OEBPS/ch1.xhtml': strToU8(
          '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter 1: Intro</h1><h2>1.1 Overview</h2><p>Batching improves <strong>throughput</strong> significantly.</p></body></html>',
        ),
      }),
    );

    const res = await request(app)
      .post('/api/books/parse')
      .set('Cookie', `fp_session=${token}`)
      .set('Content-Type', 'application/epub+zip')
      .set('X-File-Name', 'upload-test.epub')
      .send(epub);
    expect(res.status).toBe(200);
    expect(res.body.sourceKind).toBe('epub');
    expect(res.body.title).toBe('EPUB Upload Test');
    expect(res.body.author).toBe('Grace Hopper');
    expect(res.body.coverDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(res.body.chapters).toHaveLength(1);
    expect(res.body.chapters[0].sections[0].number).toBe('1.1');
  });

  it('handles malformed x-file-name header safely and returns 422 for glossary-only markdown', async () => {
    const app = createApp({
      db: mockedDb,
      sessions: { secret: SESSION_SECRET, secureCookies: false },
      inviteCodes: ['invite-1', 'invite-2'],
      authRateLimit: 1000,
    });
    const pdfBytes = buildMinimalPdf([
      'Chapter 1: Foundations',
      'This chapter covers latency and throughput fundamentals.',
      'We measure time to first token carefully in production systems.',
    ]);
    const pdfRes = await request(app)
      .post('/api/books/parse')
      .set('Cookie', `fp_session=${token}`)
      .set('Content-Type', 'application/pdf')
      .set('X-File-Name', '100%ZZ-notes.pdf')
      .send(pdfBytes);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.body.sourceKind).toBe('pdf');

    const mdRes = await request(app)
      .post('/api/books/parse')
      .set('Cookie', `fp_session=${token}`)
      .send({
        files: [{ name: 'glossary.md', content: '# Glossary\n\n**Batching:** Grouping work.' }],
      });
    expect(mdRes.status).toBe(422);
    expect(mdRes.body.error).toBe('parse_failed');
  });
});

describe.skipIf(noTestDatabase)('library routes (integration)', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it('lists default book, creates and deletes imported books, and guards default delete', async () => {
    const app = testApp();
    const agent = await registeredAgent(app);

    const lib = await agent.get('/api/library');
    expect(lib.status).toBe(200);
    expect(lib.body.llmConfigured).toBe(false);
    expect(lib.body.books.some((b: { id: string }) => b.id === DEFAULT_BOOK_ID)).toBe(true);

    // Cannot delete default book
    const delDefault = await agent.delete(`/api/books/${DEFAULT_BOOK_ID}`);
    expect(delDefault.status).toBe(400);
    expect(delDefault.body.error).toBe('cannot_delete_default');

    // Parse & create imported book
    const parsed = await agent.post('/api/books/parse').send({
      title: 'GPU Field Manual',
      author: 'Pat',
      files: [
        {
          name: 'ch1.md',
          content: '# Memory Hierarchy\n\nSRAM is much faster than HBM on modern GPUs.\n',
        },
      ],
    });
    expect(parsed.status).toBe(200);

    const created = await agent.post('/api/books').send(parsed.body);
    expect(created.status).toBe(201);
    const bookId = created.body.id as string;
    expect(created.body.sectionCount).toBeGreaterThanOrEqual(1);

    // Generate without compiler returns 503 llm_not_configured
    const gen = await agent
      .post(`/api/books/${bookId}/generate`)
      .send({ scope: 'section', targetId: '1.1' });
    expect(gen.status).toBe(503);
    expect(gen.body.error).toBe('llm_not_configured');

    // Cover upload + download
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const putCover = await agent
      .put(`/api/books/${bookId}/cover`)
      .set('Content-Type', 'image/png')
      .send(png);
    expect(putCover.status).toBe(204);
    const getCover = await agent.get(`/api/books/${bookId}/cover`);
    expect(getCover.status).toBe(200);
    expect(getCover.headers['content-type']).toContain('image/png');

    // Book reading route resolves custom bookId
    const bookRes = await agent.get(`/api/book?bookId=${bookId}`);
    expect(bookRes.status).toBe(200);
    expect(bookRes.body.book.title).toBe('GPU Field Manual');

    // Patch & Delete
    const patched = await agent
      .patch(`/api/books/${bookId}`)
      .send({ accent: 'amber', touchOpened: true });
    expect(patched.status).toBe(200);
    expect(patched.body.accent).toBe('amber');

    const deleted = await agent.delete(`/api/books/${bookId}`);
    expect(deleted.status).toBe(204);
    expect(await testDb().book.findUnique({ where: { id: bookId } })).toBeNull();
  });
});

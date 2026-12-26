import type { LlmClient } from '@forward-pass/llm';
import {
  checkpointBankSchema,
  digestSchema,
  exerciseSchema,
  gradeExercise,
  questionIdSchema,
  subsectionNumberSchema,
  wordCount,
  type CheckpointBank,
  type Digest,
  type Exercise,
  type Question,
} from '@forward-pass/shared';
import { z } from 'zod';
import { countWords, readingMinutes, slugify } from '../book/parse';
import { seededRandom } from '../checkpoints/sample';
import type { Db } from '../db';
import { cleanSlug } from './parsers/types';

export type CourseCompiler = (db: Db, jobId: string) => Promise<void>;

const MAX_SECTION_CHARS = 30_000;
const DIGEST_MAX_TOKENS = 4000;
const BANK_BATCH_MAX_TOKENS = 6000;
const EXERCISE_MAX_TOKENS = 4000;
const GLOSSARY_MAX_TOKENS = 3000;

// ---------------------------------------------------------------------------
// Flexible LLM-facing schemas (post-processed and strictly validated afterwards)

const nonEmpty = z.string().trim().min(1);

const llmMcQuestionSchema = z.object({
  kind: z.literal('scenario_mc'),
  subsectionNumber: z.string().nullable().optional(),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  prompt: nonEmpty,
  answerFormat: z.string().default('Choose one option (A-D)'),
  explanation: nonEmpty,
  reread: z.string().optional(),
  sourceQuote: nonEmpty,
  options: z.array(nonEmpty).length(4),
  correctIndex: z.number().int().min(0).max(3),
  acceptedCopy: nonEmpty,
  rejectedCopy: nonEmpty,
  hint: nonEmpty,
});

const llmCalculationQuestionSchema = z.object({
  kind: z.literal('calculation'),
  subsectionNumber: z.string().nullable().optional(),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  prompt: nonEmpty,
  answerFormat: z.string().default('number'),
  explanation: nonEmpty,
  reread: z.string().optional(),
  sourceQuote: nonEmpty,
  answer: z.number().finite(),
  tolerance: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('absolute'), value: z.number().nonnegative() }),
    z.object({ kind: z.literal('relative'), value: z.number().nonnegative().max(1) }),
  ]),
  unit: nonEmpty,
  acceptedUnits: z.array(z.object({ unit: nonEmpty, factor: z.number().positive() })).default([]),
  methodHint: nonEmpty,
  workedSolution: nonEmpty,
});

const llmTextQuestionSchema = z.object({
  kind: z.literal('text'),
  subsectionNumber: z.string().nullable().optional(),
  difficulty: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  prompt: nonEmpty,
  answerFormat: z.string().default('short phrase'),
  explanation: nonEmpty,
  reread: z.string().optional(),
  sourceQuote: nonEmpty,
  acceptedAnswers: z.array(nonEmpty).min(1),
  hint: nonEmpty,
});

const llmQuestionSchema = z.discriminatedUnion('kind', [
  llmMcQuestionSchema,
  llmCalculationQuestionSchema,
  llmTextQuestionSchema,
]);

const llmDigestSchema = z.object({
  oneLine: nonEmpty,
  summary: nonEmpty,
  mechanism: z
    .array(z.object({ title: nonEmpty, body: nonEmpty }))
    .min(3)
    .max(5),
  callout: z.object({ name: nonEmpty, body: nonEmpty }).optional(),
  keyCards: z
    .array(z.object({ label: nonEmpty, title: nonEmpty, body: nonEmpty }))
    .min(2)
    .max(4),
  workedExample: z
    .object({
      title: nonEmpty,
      setup: nonEmpty,
      table: z.object({
        columns: z.array(nonEmpty).min(2).max(6),
        rows: z
          .array(z.array(z.union([z.string(), z.number()])))
          .min(1)
          .max(12),
      }),
      conclusion: z.object({ text: nonEmpty, keyNumber: nonEmpty }),
    })
    .optional(),
  checkQuestion: llmQuestionSchema,
  reflect: z
    .object({
      prompt: nonEmpty,
      modelAnswer: nonEmpty,
      points: z.array(nonEmpty).min(3).max(5),
    })
    .optional(),
  terms: z.array(nonEmpty).min(3).max(6),
  subsectionCards: z
    .array(
      z.object({
        number: z.string(),
        title: nonEmpty,
        hook: nonEmpty,
      }),
    )
    .default([]),
});

const llmBankBatchSchema = z.object({
  questions: z.array(llmQuestionSchema).min(10).max(16),
});

const llmExercisesSchema = z.object({
  exercises: z
    .array(
      z.object({
        title: nonEmpty,
        brief: nonEmpty,
        steps: z.array(nonEmpty).min(1),
        answerFormat: nonEmpty,
        answer: z.discriminatedUnion('kind', [
          z.object({
            kind: z.literal('calculation'),
            answer: z.number().finite(),
            tolerance: z.discriminatedUnion('kind', [
              z.object({ kind: z.literal('absolute'), value: z.number().nonnegative() }),
              z.object({ kind: z.literal('relative'), value: z.number().nonnegative().max(1) }),
            ]),
            unit: nonEmpty,
            acceptedUnits: z
              .array(z.object({ unit: nonEmpty, factor: z.number().positive() }))
              .default([]),
          }),
          z.object({
            kind: z.literal('text'),
            acceptedAnswers: z.array(nonEmpty).min(1),
          }),
        ]),
        solution: z.object({
          walkthrough: nonEmpty,
          finalAnswer: z.discriminatedUnion('kind', [
            z.object({
              kind: z.literal('calculation'),
              value: z.number().finite(),
              unit: z.string().optional(),
            }),
            z.object({ kind: z.literal('text'), text: nonEmpty }),
          ]),
        }),
        estimatedMinutes: z.number().int().min(1).max(240).default(15),
      }),
    )
    .min(1)
    .max(2),
});

const llmGlossarySchema = z.object({
  terms: z
    .array(
      z.object({
        term: nonEmpty,
        definition: nonEmpty,
      }),
    )
    .default([]),
});

// ---------------------------------------------------------------------------
// Normalization helpers

function trimWords(value: string, max: number): string {
  const cleaned = value.trim().replace(/\s+/g, ' ');
  if (wordCount(cleaned) <= max) return cleaned;
  return cleaned.split(/\s+/).slice(0, max).join(' ');
}

function trimChars(value: string, max: number): string {
  const cleaned = value.trim();
  return cleaned.length <= max ? cleaned : cleaned.slice(0, max).trimEnd();
}

function safeQuestionId(raw: string, fallback: string): string {
  const lower = raw
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return questionIdSchema.safeParse(lower).success ? lower : fallback;
}

function moveCorrectOption(
  question: Extract<Question, { kind: 'scenario_mc' }>,
  targetIndex: number,
): Extract<Question, { kind: 'scenario_mc' }> {
  const correct = question.options[question.correctIndex]!;
  const others = question.options.filter((_, idx) => idx !== question.correctIndex);
  others.splice(targetIndex, 0, correct);
  return { ...question, options: others, correctIndex: targetIndex };
}

/**
 * Balances scenario_mc correct answer indices evenly across 0..3 using a deterministic seeded
 * Fisher-Yates shuffle.
 */
export function balanceQuestionOptions(questions: Question[], seed: string): Question[] {
  const mcIndices: number[] = [];
  questions.forEach((q, idx) => {
    if (q.kind === 'scenario_mc') mcIndices.push(idx);
  });
  if (mcIndices.length === 0) return questions;

  const targets = mcIndices.map((_, i) => i % 4);
  const random = seededRandom(seed);
  for (let i = targets.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [targets[i], targets[j]] = [targets[j]!, targets[i]!];
  }

  const out = [...questions];
  mcIndices.forEach((qIdx, pos) => {
    const q = out[qIdx]!;
    if (q.kind === 'scenario_mc') {
      out[qIdx] = moveCorrectOption(q, targets[pos]!);
    }
  });
  return out;
}

function normalizeQuestion(
  raw: z.infer<typeof llmQuestionSchema>,
  id: string,
  sectionNumber: string,
  validSubsections: Set<string>,
): Question | null {
  const safeId = safeQuestionId(id, `${sectionNumber}-q`);
  const rawSub = raw.subsectionNumber?.trim() || null;
  const sub = rawSub && validSubsections.has(rawSub) ? rawSub : null;
  const rawReread = raw.reread?.trim() || '';
  const reread =
    rawReread && (rawReread === sectionNumber || validSubsections.has(rawReread))
      ? rawReread
      : sectionNumber;
  const base = {
    id: safeId,
    sectionNumber,
    subsectionNumber: sub,
    difficulty: raw.difficulty,
    prompt: raw.prompt.trim(),
    answerFormat: trimChars(raw.answerFormat, 60) || 'short answer',
    explanation: raw.explanation.trim(),
    reread,
    sourceQuote: trimWords(raw.sourceQuote, 25) || sectionNumber,
  };

  if (raw.kind === 'scenario_mc') {
    const seen = new Set<string>();
    const options = raw.options.map((opt) => opt.trim());
    for (const opt of options) {
      const key = opt.toLowerCase();
      if (!opt || seen.has(key)) return null;
      seen.add(key);
    }
    return {
      kind: 'scenario_mc',
      ...base,
      options,
      correctIndex: Math.min(3, Math.max(0, raw.correctIndex)),
      acceptedCopy: raw.acceptedCopy.trim(),
      rejectedCopy: raw.rejectedCopy.trim(),
      hint: raw.hint.trim(),
    };
  }

  if (raw.kind === 'calculation') {
    const unit = trimChars(raw.unit, 24) || 'unit';
    const seenUnits = new Set<string>([unit]);
    const acceptedUnits = raw.acceptedUnits
      .map((entry) => ({ unit: trimChars(entry.unit, 24), factor: entry.factor }))
      .filter((entry) => {
        if (!entry.unit || seenUnits.has(entry.unit)) return false;
        seenUnits.add(entry.unit);
        return true;
      });
    return {
      kind: 'calculation',
      ...base,
      answer: raw.answer,
      tolerance: raw.tolerance,
      unit,
      acceptedUnits,
      methodHint: raw.methodHint.trim(),
      workedSolution: raw.workedSolution.trim(),
    };
  }

  const acceptedAnswers = raw.acceptedAnswers.map((a) => a.trim()).filter(Boolean);
  if (acceptedAnswers.length === 0) return null;
  return {
    kind: 'text',
    ...base,
    acceptedAnswers,
    normalisation: {
      foldCase: true,
      collapseWhitespace: true,
      stripPunctuation: true,
      foldHyphens: false,
    },
    hint: raw.hint.trim(),
  };
}

interface SectionPayload {
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  chapterNumber: number;
  chapterTitle: string;
  number: string;
  title: string;
  intro: string;
  subsections: { number: string; title: string; markdown: string }[];
  text: string;
}

function buildSectionText(section: {
  number: string;
  title: string;
  intro: string;
  subsections: { number: string; title: string; markdown: string }[];
}): string {
  const parts = [`# ${section.number} ${section.title}`];
  if (section.intro.trim()) parts.push(section.intro.trim());
  for (const sub of section.subsections) {
    parts.push(`## ${sub.number} ${sub.title}\n\n${sub.markdown.trim()}`);
  }
  const combined = parts.join('\n\n');
  return combined.length > MAX_SECTION_CHARS
    ? `${combined.slice(0, MAX_SECTION_CHARS)}\n\n[Section truncated for length]`
    : combined;
}

function sectionHeaderContext(sec: SectionPayload): string {
  const subList = sec.subsections.length
    ? sec.subsections.map((s) => `- ${s.number} ${s.title}`).join('\n')
    : '(none)';
  return [
    `Book: ${sec.bookTitle}${sec.bookAuthor ? ` by ${sec.bookAuthor}` : ''}`,
    `Chapter ${sec.chapterNumber}: ${sec.chapterTitle}`,
    `Section ${sec.number}: ${sec.title}`,
    `Subsections:\n${subList}`,
  ].join('\n');
}

function addCost(total: number | null, next: number | null): number | null {
  if (next === null || !Number.isFinite(next)) return total;
  return (total ?? 0) + next;
}

function normalizeDigest(raw: z.infer<typeof llmDigestSchema>, sec: SectionPayload): Digest {
  const validSubs = new Set(sec.subsections.map((s) => s.number));
  const checkId = `${sec.number}-check`;
  const checkFallback: Question = {
    kind: 'text',
    id: checkId,
    sectionNumber: sec.number,
    subsectionNumber: null,
    difficulty: 1,
    prompt: `In one short phrase, what is the main concept covered in section ${sec.number} (${sec.title})?`,
    answerFormat: 'short phrase',
    explanation: trimWords(raw.oneLine, 60),
    reread: sec.number,
    sourceQuote: trimWords(sec.intro.trim() || sec.title.trim(), 25) || sec.number,
    acceptedAnswers: [sec.title],
    normalisation: {
      foldCase: true,
      collapseWhitespace: true,
      stripPunctuation: true,
      foldHyphens: true,
    },
    hint: `Look at the title of section ${sec.number}.`,
  };
  let checkQuestion =
    normalizeQuestion(raw.checkQuestion, checkId, sec.number, validSubs) ?? checkFallback;
  if (checkQuestion.kind === 'scenario_mc') {
    const hash = checkId.split('').reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
    checkQuestion = moveCorrectOption(checkQuestion, hash % 4);
  }

  const cardBySub = new Map(raw.subsectionCards.map((c) => [c.number.trim(), c]));
  const subsectionCards = sec.subsections
    .filter((sub) => subsectionNumberSchema.safeParse(sub.number).success)
    .map((sub) => {
      const generated = cardBySub.get(sub.number);
      const mins = Math.min(120, Math.max(1, readingMinutes(countWords(sub.markdown))));
      return {
        number: sub.number,
        title: sub.title,
        hook: trimWords(generated?.hook || `Read ${sub.title}.`, 15),
        readingMinutes: mins,
      };
    });

  const workedExample =
    raw.workedExample &&
    raw.workedExample.table.columns.every((col) => col.trim().length > 0) &&
    raw.workedExample.table.rows.every(
      (row) => row.length === raw.workedExample!.table.columns.length,
    )
      ? {
          title: trimChars(raw.workedExample.title, 80),
          setup: trimWords(raw.workedExample.setup, 120),
          table: {
            columns: raw.workedExample.table.columns.map((col) => col.trim()),
            rows: raw.workedExample.table.rows,
          },
          conclusion: {
            text: trimWords(raw.workedExample.conclusion.text, 50),
            keyNumber: trimChars(raw.workedExample.conclusion.keyNumber, 40),
          },
        }
      : undefined;

  const uniqueTerms = [...new Set(raw.terms.map((t) => t.trim()).filter(Boolean))].slice(0, 5);
  while (uniqueTerms.length < 3) {
    uniqueTerms.push(`${sec.title} concept ${uniqueTerms.length + 1}`);
  }

  const candidate: Digest = {
    lesson: sec.number,
    oneLine: trimWords(raw.oneLine, 40),
    summary: trimWords(raw.summary, 200),
    mechanism: raw.mechanism.slice(0, 5).map((m) => ({
      title: trimWords(m.title, 4),
      body: trimWords(m.body, 20),
    })),
    ...(raw.callout
      ? {
          callout: {
            name: trimChars(raw.callout.name, 60),
            body: trimWords(raw.callout.body, 60),
          },
        }
      : {}),
    figureRefs: [],
    keyCards: raw.keyCards.slice(0, 4).map((c) => ({
      label: trimChars(c.label, 24),
      title: trimWords(c.title, 8),
      body: trimWords(c.body, 20),
    })),
    ...(workedExample ? { workedExample } : {}),
    checkQuestion,
    ...(raw.reflect
      ? {
          reflect: {
            prompt: trimWords(raw.reflect.prompt, 60),
            modelAnswer: trimWords(raw.reflect.modelAnswer, 250),
            points: raw.reflect.points.slice(0, 5).map((p) => trimWords(p, 25)),
          },
        }
      : {}),
    terms: uniqueTerms,
    subsectionCards,
  };

  return digestSchema.parse(candidate);
}

function normalizeBank(
  rawQuestions: z.infer<typeof llmQuestionSchema>[],
  sec: SectionPayload,
): CheckpointBank {
  const validSubs = new Set(sec.subsections.map((s) => s.number));
  const counts = { mc: 0, calc: 0, text: 0 };
  const usedIds = new Set<string>();
  const normalized: Question[] = [];

  for (const raw of rawQuestions) {
    const prefix = raw.kind === 'scenario_mc' ? 'mc' : raw.kind === 'calculation' ? 'calc' : 'text';
    counts[prefix] += 1;
    let id = `${sec.number}-${prefix}-${String(counts[prefix]).padStart(2, '0')}`;
    while (usedIds.has(id)) {
      counts[prefix] += 1;
      id = `${sec.number}-${prefix}-${String(counts[prefix]).padStart(2, '0')}`;
    }
    const q = normalizeQuestion(raw, id, sec.number, validSubs);
    if (!q) continue;
    usedIds.add(q.id);
    normalized.push(q);
  }

  const balanced = balanceQuestionOptions(normalized, `${sec.bookId}:${sec.number}:bank`);
  return checkpointBankSchema.parse({
    sectionNumber: sec.number,
    questions: balanced,
  });
}

function normalizeExercises(
  rawExercises: z.infer<typeof llmExercisesSchema>['exercises'],
  sec: SectionPayload,
): Exercise[] {
  const valid: Exercise[] = [];
  rawExercises.slice(0, 2).forEach((raw, idx) => {
    const id = safeQuestionId(
      `${sec.number}-ex-${String(idx + 1).padStart(2, '0')}`,
      `${sec.number}-ex-${idx + 1}`,
    );
    if (raw.answer.kind !== raw.solution.finalAnswer.kind) return;

    const answer =
      raw.answer.kind === 'calculation'
        ? (() => {
            const unit = trimChars(raw.answer.unit, 24) || 'unit';
            const seen = new Set<string>([unit]);
            return {
              kind: 'calculation' as const,
              answer: raw.answer.answer,
              tolerance: raw.answer.tolerance,
              unit,
              acceptedUnits: raw.answer.acceptedUnits
                .map((u) => ({ unit: trimChars(u.unit, 24), factor: u.factor }))
                .filter((u) => {
                  if (!u.unit || seen.has(u.unit)) return false;
                  seen.add(u.unit);
                  return true;
                }),
            };
          })()
        : {
            kind: 'text' as const,
            acceptedAnswers: raw.answer.acceptedAnswers.map((a) => a.trim()).filter(Boolean),
            normalisation: {
              foldCase: true,
              collapseWhitespace: true,
              stripPunctuation: true,
              foldHyphens: false,
            },
          };

    const parsed = exerciseSchema.safeParse({
      id,
      sectionNumber: sec.number,
      title: trimChars(raw.title, 80),
      brief: raw.brief.trim(),
      steps: raw.steps.map((s) => s.trim()).filter(Boolean),
      answerFormat: trimChars(raw.answerFormat, 60) || 'short answer',
      answer,
      solution: {
        walkthrough: raw.solution.walkthrough.trim(),
        finalAnswer: raw.solution.finalAnswer,
      },
      starterFiles: [],
      estimatedMinutes: raw.estimatedMinutes,
    });
    if (!parsed.success) return;
    if (!gradeExercise(parsed.data, parsed.data.solution.finalAnswer).accepted) return;
    valid.push(parsed.data);
  });
  return valid;
}

/**
 * Creates an on-demand AI course compiler backed by an `LlmClient`. Generates grounded digests,
 * balanced 24-question checkpoint banks, self-verified exercises, and glossary definitions for
 * any section, chapter, or book glossary.
 */
export function createCourseCompiler(llm: LlmClient): CourseCompiler {
  const systemBase =
    'You are an expert technical curriculum author building study materials grounded ONLY in the supplied textbook section. Never invent facts, numbers, or claims not supported by the text. Write original, clear, direct explanations. Reply with JSON only matching the requested schema.';

  async function upsertGlossaryTerms(
    db: Db,
    bookId: string,
    sectionNumber: string,
    terms: { term: string; definition: string }[],
  ): Promise<void> {
    for (const entry of terms) {
      const term = trimChars(entry.term, 120);
      const definition = entry.definition.trim();
      if (!term || !definition) continue;
      const slug = cleanSlug(slugify(term) || term, 'term');
      await db.glossaryTerm.upsert({
        where: { bookId_slug: { bookId, slug } },
        create: { bookId, slug, term, definition, sectionNumber },
        update: {},
      });
    }
  }

  async function loadSectionPayload(
    db: Db,
    book: { id: string; title: string; author: string },
    sectionNumber: string,
  ): Promise<SectionPayload | null> {
    const row = await db.section.findUnique({
      where: { bookId_number: { bookId: book.id, number: sectionNumber } },
      include: {
        chapter: true,
        subsections: { orderBy: { orderIndex: 'asc' } },
      },
    });
    if (!row) return null;
    const subsections = row.subsections.map((s) => ({
      number: s.number,
      title: s.title,
      markdown: s.markdown,
    }));
    return {
      bookId: book.id,
      bookTitle: book.title,
      bookAuthor: book.author,
      chapterNumber: row.chapterNumber,
      chapterTitle: row.chapter.title,
      number: row.number,
      title: row.title,
      intro: row.intro,
      subsections,
      text: buildSectionText({
        number: row.number,
        title: row.title,
        intro: row.intro,
        subsections,
      }),
    };
  }

  async function compileSection(
    db: Db,
    jobId: string,
    sec: SectionPayload,
    baseCost: number | null,
    labelPrefix: string,
  ): Promise<number | null> {
    let costUsd = baseCost;
    const header = sectionHeaderContext(sec);

    // 1. Digest
    await db.generationJob.update({
      where: { id: jobId },
      data: { message: `${labelPrefix}Writing study notes for ${sec.number}…` },
    });
    const digestRes = await llm.complete({
      system: systemBase,
      messages: [
        {
          role: 'user',
          content: [
            header,
            '',
            'Produce a study digest for this section strictly grounded in the text below.',
            'Word limits: oneLine <= 40 words, summary <= 200 words, mechanism has 3-5 items (title <= 4 words, body <= 20 words), keyCards has 2-4 items (label <= 24 chars, title <= 8 words, body <= 20 words), optional callout (name <= 60 chars, body <= 60 words), optional workedExample (only if section has concrete numbers), checkQuestion (1 question testing core concept, sourceQuote <= 25 words), optional reflect (prompt <= 60 words, modelAnswer <= 250 words, 3-5 points <= 25 words each), terms (3-5 key terms from the section), subsectionCards (one per subsection using exact subsection numbers, hook <= 15 words).',
            '',
            `<section_text>\n${sec.text}\n</section_text>`,
          ].join('\n'),
        },
      ],
      schema: llmDigestSchema,
      temperature: 0.2,
      maxTokens: DIGEST_MAX_TOKENS,
      label: `compile:digest:${sec.number}`,
    });
    costUsd = addCost(costUsd, digestRes.usage.costUsd);
    const digest = normalizeDigest(digestRes.data, sec);
    await db.sectionDigest.upsert({
      where: { bookId_lessonId: { bookId: sec.bookId, lessonId: sec.number } },
      create: {
        bookId: sec.bookId,
        lessonId: sec.number,
        json: digest as object,
        model: digestRes.model,
        costUsd: digestRes.usage.costUsd,
      },
      update: {
        json: digest as object,
        model: digestRes.model,
        costUsd: digestRes.usage.costUsd,
      },
    });

    // 2. Checkpoint Bank (2 batches of 12 questions)
    await db.generationJob.update({
      where: { id: jobId },
      data: { message: `${labelPrefix}Writing checkpoint bank (1/2) for ${sec.number}…` },
    });
    const batch1Res = await llm.complete({
      system: systemBase,
      messages: [
        {
          role: 'user',
          content: [
            header,
            '',
            'Generate EXACTLY 12 checkpoint questions for this section (batch 1 of 2):',
            '- 7 "scenario_mc" questions (4 distinct options, correctIndex 0-3, acceptedCopy, rejectedCopy, hint)',
            '- 5 "calculation" questions if the section contains quantitative formulas/numbers; otherwise 5 extra "scenario_mc" questions (12 scenario_mc total in batch 1).',
            'Every question must include a short sourceQuote (<= 25 words) copied from the section text, a clear explanation, and a valid reread (section number or subsection number).',
            '',
            `<section_text>\n${sec.text}\n</section_text>`,
          ].join('\n'),
        },
      ],
      schema: llmBankBatchSchema,
      temperature: 0.2,
      maxTokens: BANK_BATCH_MAX_TOKENS,
      label: `compile:bank1:${sec.number}`,
    });
    costUsd = addCost(costUsd, batch1Res.usage.costUsd);

    await db.generationJob.update({
      where: { id: jobId },
      data: { message: `${labelPrefix}Writing checkpoint bank (2/2) for ${sec.number}…` },
    });
    const batch2Res = await llm.complete({
      system: systemBase,
      messages: [
        {
          role: 'user',
          content: [
            header,
            '',
            'Generate EXACTLY 12 MORE distinct checkpoint questions for this section (batch 2 of 2):',
            '- 5 "scenario_mc" questions (4 distinct options, correctIndex 0-3, acceptedCopy, rejectedCopy, hint)',
            '- 7 "text" questions (short precise phrase acceptedAnswers array, hint)',
            'Do not duplicate concepts already heavily tested in typical intro questions. Every question must include a short sourceQuote (<= 25 words) from the text, a clear explanation, and a valid reread.',
            '',
            `<section_text>\n${sec.text}\n</section_text>`,
          ].join('\n'),
        },
      ],
      schema: llmBankBatchSchema,
      temperature: 0.2,
      maxTokens: BANK_BATCH_MAX_TOKENS,
      label: `compile:bank2:${sec.number}`,
    });
    costUsd = addCost(costUsd, batch2Res.usage.costUsd);

    const bank = normalizeBank([...batch1Res.data.questions, ...batch2Res.data.questions], sec);
    const bankCost = addCost(batch1Res.usage.costUsd, batch2Res.usage.costUsd);
    await db.sectionBank.upsert({
      where: { bookId_sectionNumber: { bookId: sec.bookId, sectionNumber: sec.number } },
      create: {
        bookId: sec.bookId,
        sectionNumber: sec.number,
        json: bank as object,
        model: batch2Res.model,
        costUsd: bankCost,
      },
      update: {
        json: bank as object,
        model: batch2Res.model,
        costUsd: bankCost,
      },
    });

    // 3. Exercises (1-2 self-verified exercises)
    await db.generationJob.update({
      where: { id: jobId },
      data: { message: `${labelPrefix}Creating practice exercises for ${sec.number}…` },
    });
    const exRes = await llm.complete({
      system: systemBase,
      messages: [
        {
          role: 'user',
          content: [
            header,
            '',
            'Generate 1 or 2 concise, hands-on practice exercises grounded ONLY in this section.',
            'Each exercise must have a deterministic "calculation" or "text" answer key AND a solution.finalAnswer of the exact same kind that passes the answer key.',
            'Keep title <= 80 chars, answerFormat <= 60 chars, steps clear and actionable.',
            '',
            `<section_text>\n${sec.text}\n</section_text>`,
          ].join('\n'),
        },
      ],
      schema: llmExercisesSchema,
      temperature: 0.2,
      maxTokens: EXERCISE_MAX_TOKENS,
      label: `compile:exercises:${sec.number}`,
    });
    costUsd = addCost(costUsd, exRes.usage.costUsd);
    const exercises = normalizeExercises(exRes.data.exercises, sec);
    for (const exercise of exercises) {
      await db.sectionExercise.upsert({
        where: { bookId_exerciseId: { bookId: sec.bookId, exerciseId: exercise.id } },
        create: {
          bookId: sec.bookId,
          exerciseId: exercise.id,
          sectionNumber: sec.number,
          json: exercise as object,
          model: exRes.model,
          costUsd: exRes.usage.costUsd,
        },
        update: {
          sectionNumber: sec.number,
          json: exercise as object,
          model: exRes.model,
          costUsd: exRes.usage.costUsd,
        },
      });
    }

    // 4. Glossary terms for digest's key terms
    if (digest.terms.length > 0) {
      await db.generationJob.update({
        where: { id: jobId },
        data: { message: `${labelPrefix}Updating glossary for ${sec.number}…` },
      });
      const glossRes = await llm.complete({
        system: systemBase,
        messages: [
          {
            role: 'user',
            content: [
              header,
              '',
              `Write concise 1-2 sentence definitions grounded in the section text for these terms: ${digest.terms.join(', ')}.`,
              '',
              `<section_text>\n${sec.text}\n</section_text>`,
            ].join('\n'),
          },
        ],
        schema: llmGlossarySchema,
        temperature: 0.2,
        maxTokens: GLOSSARY_MAX_TOKENS,
        label: `compile:glossary:${sec.number}`,
      });
      costUsd = addCost(costUsd, glossRes.usage.costUsd);
      await upsertGlossaryTerms(db, sec.bookId, sec.number, glossRes.data.terms);
    }

    return costUsd;
  }

  return async (db: Db, jobId: string): Promise<void> => {
    const job = await db.generationJob.findUnique({ where: { id: jobId } });
    if (!job) return;
    let costUsd: number | null = job.costUsd;

    try {
      await db.generationJob.update({
        where: { id: jobId },
        data: { status: 'running', message: 'Preparing content…', error: null },
      });

      const book = await db.book.findUnique({ where: { id: job.bookId } });
      if (!book) throw new Error('Book not found.');

      if (job.scope === 'glossary') {
        const sections = await db.section.findMany({
          where: { bookId: book.id },
          include: { subsections: { orderBy: { orderIndex: 'asc' } } },
          orderBy: { orderIndex: 'asc' },
        });
        if (sections.length === 0) {
          throw new Error('This book has no sections to extract a glossary from.');
        }
        await db.generationJob.update({
          where: { id: jobId },
          data: { totalCount: sections.length, completedCount: 0 },
        });
        let completed = 0;
        for (const secRow of sections) {
          const text = buildSectionText({
            number: secRow.number,
            title: secRow.title,
            intro: secRow.intro,
            subsections: secRow.subsections.map((s) => ({
              number: s.number,
              title: s.title,
              markdown: s.markdown,
            })),
          });
          await db.generationJob.update({
            where: { id: jobId },
            data: { message: `Extracting terms from ${secRow.number}…` },
          });
          const res = await llm.complete({
            system: systemBase,
            messages: [
              {
                role: 'user',
                content: [
                  `Book: ${book.title}`,
                  `Section ${secRow.number}: ${secRow.title}`,
                  'Extract 3 to 8 important domain terms defined or explained in this section, each with a concise 1-2 sentence definition grounded strictly in the text.',
                  '',
                  `<section_text>\n${text}\n</section_text>`,
                ].join('\n'),
              },
            ],
            schema: llmGlossarySchema,
            temperature: 0.2,
            maxTokens: GLOSSARY_MAX_TOKENS,
            label: `compile:glossary:${secRow.number}`,
          });
          costUsd = addCost(costUsd, res.usage.costUsd);
          await upsertGlossaryTerms(db, book.id, secRow.number, res.data.terms);
          completed += 1;
          await db.generationJob.update({
            where: { id: jobId },
            data: { completedCount: completed, costUsd },
          });
        }
        await db.generationJob.update({
          where: { id: jobId },
          data: {
            status: 'done',
            completedCount: sections.length,
            totalCount: sections.length,
            message: 'Glossary updated.',
            costUsd,
            finishedAt: new Date(),
          },
        });
        return;
      }

      // Section or Chapter compilation
      let targetNumbers: string[];
      if (job.scope === 'section') {
        targetNumbers = [job.targetId];
      } else {
        const chapter = await db.chapter.findFirst({
          where: {
            bookId: book.id,
            OR: [
              ...(/^\d+$/.test(job.targetId) ? [{ number: Number(job.targetId) }] : []),
              { slug: job.targetId },
            ],
          },
          select: { number: true },
        });
        if (!chapter) {
          throw new Error(`Chapter "${job.targetId}" not found.`);
        }
        const chapterNum = chapter.number;
        const chapterSections = await db.section.findMany({
          where: { bookId: book.id, chapterNumber: chapterNum },
          orderBy: { orderIndex: 'asc' },
          select: { number: true },
        });
        if (chapterSections.length === 0) {
          throw new Error(`Chapter ${chapterNum} has no sections.`);
        }
        const [digests, banks] = await Promise.all([
          db.sectionDigest.findMany({
            where: { bookId: book.id },
            select: { lessonId: true },
          }),
          db.sectionBank.findMany({
            where: { bookId: book.id },
            select: { sectionNumber: true },
          }),
        ]);
        const hasDigest = new Set(digests.map((d) => d.lessonId));
        const hasBank = new Set(banks.map((b) => b.sectionNumber));
        const missing = chapterSections
          .filter((s) => !hasDigest.has(s.number) || !hasBank.has(s.number))
          .map((s) => s.number);
        targetNumbers = missing.length > 0 ? missing : chapterSections.map((s) => s.number);
      }

      await db.generationJob.update({
        where: { id: jobId },
        data: {
          totalCount: targetNumbers.length,
          completedCount: 0,
          message: `Compiling ${targetNumbers.length} section(s)…`,
        },
      });

      let completed = 0;
      for (const number of targetNumbers) {
        const sec = await loadSectionPayload(db, book, number);
        if (!sec) throw new Error(`Section ${number} not found.`);
        const prefix =
          targetNumbers.length > 1 ? `(${completed + 1}/${targetNumbers.length}) ` : '';
        costUsd = await compileSection(db, jobId, sec, costUsd, prefix);
        completed += 1;
        await db.generationJob.update({
          where: { id: jobId },
          data: {
            completedCount: completed,
            costUsd,
            message: `Finished ${number}.`,
          },
        });
      }

      await db.generationJob.update({
        where: { id: jobId },
        data: {
          status: 'done',
          completedCount: targetNumbers.length,
          totalCount: targetNumbers.length,
          message:
            targetNumbers.length === 1
              ? `Generated study notes & checkpoint for ${targetNumbers[0]}.`
              : `Generated study notes & checkpoints for ${targetNumbers.length} sections.`,
          costUsd,
          finishedAt: new Date(),
        },
      });
    } catch (error) {
      await db.generationJob.update({
        where: { id: jobId },
        data: {
          status: 'failed',
          error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
          costUsd,
          finishedAt: new Date(),
        },
      });
    }
  };
}

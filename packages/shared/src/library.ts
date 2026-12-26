import { z } from 'zod';
import { sectionNumberSchema, subsectionNumberSchema } from './book';
import { bookAccentSchema, bookSourceKindSchema } from './constants';
import { lessonIdSchema } from './content';

export { bookAccentSchema, bookSourceKindSchema };

export const generationJobStatusSchema = z.enum(['queued', 'running', 'done', 'failed']);
export type GenerationJobStatus = z.infer<typeof generationJobStatusSchema>;

export const generationScopeSchema = z.enum(['section', 'chapter', 'glossary']);
export type GenerationScope = z.infer<typeof generationScopeSchema>;

export const generationJobSchema = z.object({
  id: z.string(),
  bookId: z.string(),
  scope: generationScopeSchema,
  targetId: z.string(),
  status: generationJobStatusSchema,
  completedCount: z.number().int(),
  totalCount: z.number().int(),
  message: z.string().nullable(),
  error: z.string().nullable(),
  costUsd: z.number().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type GenerationJob = z.infer<typeof generationJobSchema>;

export const parsedSubsectionDraftSchema = z.object({
  number: subsectionNumberSchema,
  title: z.string().trim().min(1).max(200),
  markdown: z.string(),
});
export type ParsedSubsectionDraft = z.infer<typeof parsedSubsectionDraftSchema>;

export const parsedSectionDraftSchema = z.object({
  number: sectionNumberSchema,
  slug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  summary: z.string().max(500).default(''),
  intro: z.string().default(''),
  subsections: z.array(parsedSubsectionDraftSchema).default([]),
  wordCount: z.number().int().nonnegative(),
  readingMinutes: z.number().int().min(1),
  boldTerms: z.array(z.string()).default([]),
});
export type ParsedSectionDraft = z.infer<typeof parsedSectionDraftSchema>;

export const parsedChapterDraftSchema = z.object({
  number: z.number().int().min(0),
  slug: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  summary: z.string().max(500).default(''),
  intro: z.string().default(''),
  sections: z.array(parsedSectionDraftSchema),
});
export type ParsedChapterDraft = z.infer<typeof parsedChapterDraftSchema>;

export const parsedGlossaryDraftSchema = z.object({
  term: z.string().trim().min(1).max(120),
  slug: z.string().trim().min(1).max(120),
  definition: z.string().trim().min(1),
  sectionNumber: z.string().nullable().default(null),
});
export type ParsedGlossaryDraft = z.infer<typeof parsedGlossaryDraftSchema>;

export const parsedBookDraftSchema = z.object({
  title: z.string().trim().min(1).max(180),
  author: z.string().trim().max(120).default(''),
  subtitle: z.string().trim().max(240).default(''),
  description: z.string().trim().max(800).default(''),
  sourceKind: z.enum(['pdf', 'epub', 'markdown']),
  accent: bookAccentSchema.default('emerald'),
  coverDataUrl: z.string().max(4_000_000).nullable().optional(),
  chapters: z.array(parsedChapterDraftSchema).min(1),
  glossary: z.array(parsedGlossaryDraftSchema).default([]),
  warnings: z.array(z.string()).default([]),
});
export type ParsedBookDraft = z.infer<typeof parsedBookDraftSchema>;

export const parseMarkdownRequestSchema = z.object({
  files: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(240),
        content: z.string().min(1),
      }),
    )
    .min(1)
    .max(200),
  title: z.string().trim().max(180).optional(),
  author: z.string().trim().max(120).optional(),
});
export type ParseMarkdownRequest = z.infer<typeof parseMarkdownRequestSchema>;

export const createBookRequestSchema = parsedBookDraftSchema.extend({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(80)
    .optional(),
});
export type CreateBookRequest = z.infer<typeof createBookRequestSchema>;

export const updateBookRequestSchema = z.object({
  title: z.string().trim().min(1).max(180).optional(),
  author: z.string().trim().max(120).optional(),
  subtitle: z.string().trim().max(240).optional(),
  description: z.string().trim().max(800).optional(),
  accent: bookAccentSchema.optional(),
  touchOpened: z.boolean().optional(),
});
export type UpdateBookRequest = z.infer<typeof updateBookRequestSchema>;

export const generateRequestSchema = z.object({
  scope: generationScopeSchema,
  targetId: z.string().trim().min(1).max(80),
});
export type GenerateRequest = z.infer<typeof generateRequestSchema>;

export const libraryContinueSchema = z.object({
  lessonId: lessonIdSchema,
  title: z.string(),
  number: z.string().nullable(),
  chapterNumber: z.number().int().nullable(),
  chapterTitle: z.string().nullable(),
  maxScrollPct: z.number().int(),
  minutesLeft: z.number().int(),
  hasDigest: z.boolean(),
  hasCheckpoint: z.boolean(),
});
export type LibraryContinue = z.infer<typeof libraryContinueSchema>;

export const libraryBookSchema = z.object({
  id: z.string(),
  slug: z.string(),
  title: z.string(),
  author: z.string(),
  subtitle: z.string(),
  description: z.string(),
  sourceKind: bookSourceKindSchema,
  accent: bookAccentSchema,
  hasCover: z.boolean(),
  isDefault: z.boolean(),
  lastOpenedAt: z.string(),
  createdAt: z.string(),
  chapterCount: z.number().int(),
  sectionCount: z.number().int(),
  gamifiedSectionCount: z.number().int(),
  decodedCount: z.number().int(),
  progressPct: z.number().int().min(0).max(100),
  acceptanceRate: z.number().nullable(),
  recallDueCount: z.number().int(),
  projectCount: z.number().int(),
  projectsShipped: z.number().int(),
  continueLesson: libraryContinueSchema.nullable(),
  activeJob: generationJobSchema.nullable(),
});
export type LibraryBook = z.infer<typeof libraryBookSchema>;

export const libraryResponseSchema = z.object({
  today: z.string(),
  books: z.array(libraryBookSchema),
  stats: z.object({
    uptime: z.number().int(),
    longestUptime: z.number().int(),
    totalBooks: z.number().int(),
    totalSectionsRead: z.number().int(),
    weekMinutes: z.number().int(),
    weekGoalMinutes: z.number().int(),
    weekDays: z.array(z.number().int()).length(7),
  }),
  llmConfigured: z.boolean(),
});
export type LibraryResponse = z.infer<typeof libraryResponseSchema>;

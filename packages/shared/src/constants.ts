import { z } from 'zod';

export const APP_NAME = 'Forward Pass';
/** Numbered sections in the published book (1.1 to 7.6). The Preface and Chapter 0 are read but not counted. */
export const SECTION_COUNT = 36;
export const STUDY_TIMEZONE = 'Africa/Lagos';
export const CONFIDENCE_LEVELS = ['shaky', 'okay', 'solid'] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];

export const DEFAULT_BOOK_ID = 'inference-engineering';
export const DEFAULT_BOOK_SLUG = 'inference-engineering';
export const BOOK_ACCENTS = ['emerald', 'amber', 'cobalt', 'crimson', 'violet', 'teal'] as const;
export type BookAccent = (typeof BOOK_ACCENTS)[number];
export const BOOK_SOURCE_KINDS = ['builtin', 'pdf', 'epub', 'markdown'] as const;
export type BookSourceKind = (typeof BOOK_SOURCE_KINDS)[number];
export const TEXTBOOK_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

export const bookAccentSchema = z.enum(BOOK_ACCENTS);
export const bookSourceKindSchema = z.enum(BOOK_SOURCE_KINDS);

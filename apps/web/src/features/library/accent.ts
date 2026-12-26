import type { BookAccent, BookSourceKind } from '@forward-pass/shared';

export interface AccentTheme {
  id: BookAccent;
  label: string;
  swatch: string;
  tileBg: string;
  tileBorder: string;
  glowA: string;
  glowB: string;
  inkText: string;
}

export const BOOK_ACCENT_THEMES: Record<BookAccent, AccentTheme> = {
  emerald: {
    id: 'emerald',
    label: 'Emerald',
    swatch: '#1f7a52',
    tileBg: 'linear-gradient(155deg, #1b5c3f 0%, #0d2a1d 100%)',
    tileBorder: 'rgba(201, 242, 94, 0.34)',
    glowA: 'rgba(38, 128, 83, 0.42)',
    glowB: 'rgba(201, 242, 94, 0.14)',
    inkText: '#ebeee6',
  },
  amber: {
    id: 'amber',
    label: 'Amber',
    swatch: '#c77b0f',
    tileBg: 'linear-gradient(155deg, #8b5409 0%, #241908 100%)',
    tileBorder: 'rgba(245, 200, 100, 0.42)',
    glowA: 'rgba(199, 123, 15, 0.36)',
    glowB: 'rgba(245, 200, 100, 0.12)',
    inkText: '#fff6e2',
  },
  cobalt: {
    id: 'cobalt',
    label: 'Cobalt',
    swatch: '#2e63b8',
    tileBg: 'linear-gradient(155deg, #1f4482 0%, #0d1d33 100%)',
    tileBorder: 'rgba(147, 197, 253, 0.36)',
    glowA: 'rgba(46, 99, 184, 0.38)',
    glowB: 'rgba(125, 211, 252, 0.12)',
    inkText: '#edf4ff',
  },
  crimson: {
    id: 'crimson',
    label: 'Crimson',
    swatch: '#a83644',
    tileBg: 'linear-gradient(155deg, #75232e 0%, #260d12 100%)',
    tileBorder: 'rgba(252, 165, 165, 0.36)',
    glowA: 'rgba(168, 54, 68, 0.36)',
    glowB: 'rgba(245, 158, 11, 0.1)',
    inkText: '#fff1f2',
  },
  violet: {
    id: 'violet',
    label: 'Violet',
    swatch: '#6946b8',
    tileBg: 'linear-gradient(155deg, #4b3186 0%, #19122b 100%)',
    tileBorder: 'rgba(196, 181, 253, 0.38)',
    glowA: 'rgba(105, 70, 184, 0.38)',
    glowB: 'rgba(167, 139, 250, 0.12)',
    inkText: '#f5f3ff',
  },
  teal: {
    id: 'teal',
    label: 'Teal',
    swatch: '#19787d',
    tileBg: 'linear-gradient(155deg, #13575b 0%, #0b2427 100%)',
    tileBorder: 'rgba(153, 246, 228, 0.36)',
    glowA: 'rgba(25, 120, 125, 0.38)',
    glowB: 'rgba(94, 234, 212, 0.12)',
    inkText: '#ecfeff',
  },
};

export const SOURCE_BADGE_LABELS: Record<BookSourceKind, string> = {
  builtin: 'CORE',
  pdf: 'PDF',
  epub: 'EPUB',
  markdown: 'MD',
};

export const SOURCE_READABLE_LABELS: Record<BookSourceKind, string> = {
  builtin: 'Core textbook',
  pdf: 'PDF textbook',
  epub: 'EPUB textbook',
  markdown: 'Markdown textbook',
};

/** Resolves the cover image URL for a book tile or backdrop, or null for typographic art. */
export function bookCoverUrl(book: {
  id: string;
  slug: string;
  isDefault: boolean;
  hasCover: boolean;
}): string | null {
  if (book.hasCover) return `/api/books/${encodeURIComponent(book.id)}/cover`;
  if (book.isDefault || book.slug === 'inference-engineering') {
    return '/covers/inference-engineering.jpg';
  }
  return null;
}

/** Derives a crisp 2-letter typographic monogram from a book title. */
export function bookMonogram(title: string): string {
  const words = title
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'BK';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
}

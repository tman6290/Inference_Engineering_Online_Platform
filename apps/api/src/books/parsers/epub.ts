import path from 'node:path';
import { unzipSync, type UnzipFileInfo } from 'fflate';
import { extractGlossaryEntries } from './markdown';
import {
  buildBookDraft,
  countWords,
  deriveTitleFromFileName,
  splitIntoReadableSections,
  stripHeadingNumber,
  type BookAccent,
  type ParsedBookDraft,
  type RawChapterDraft,
  type RawGlossaryDraft,
  type RawSectionDraft,
  type RawSubsectionDraft,
} from './types';

export interface EpubParseOptions {
  fileName?: string;
  title?: string;
  author?: string;
  subtitle?: string;
  description?: string;
  accent?: BookAccent;
}

interface ManifestItem {
  id: string;
  href: string;
  resolvedPath: string;
  mediaType: string;
  properties: string[];
}

interface SpineItem {
  idref: string;
  linear: boolean;
}

interface HeadingNode {
  level: number;
  rawTitle: string;
  title: string;
  body: string;
}

const MAX_ARCHIVE_ENTRIES = 2000;
const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_COVER_BYTES = 2.5 * 1024 * 1024;
const LONG_FLAT_CHAPTER_WORDS = 1800;
const BOILERPLATE_SHORT_WORDS = 120;

const ALLOWED_COVER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const XHTML_MEDIA_TYPES = new Set(['application/xhtml+xml', 'text/html', 'application/xml']);

const STRICT_SKIP_PATH_RE =
  /(?:^|[-_/])(?:cover|title[-_]?page|half[-_]?title|copyright|colophon|toc|table[-_]?of[-_]?contents|nav|navigation|book[-_]?index|subject[-_]?index|author[-_]?index|ix\d*)(?:[-_./]|$)/i;
const STRICT_SKIP_TITLE_RE =
  /^(?:cover|cover page|title page|half[- ]title|copyright|copyright page|colophon|contents|table of contents|navigation|index|book index|subject index|author index)$/i;
const SHORT_SKIP_RE =
  /(?:^|[-_/ ])(?:about[-_ ]?the[-_ ]?author|about[-_ ]?the[-_ ]?authors|dedication|praise|endorsements|acknowledg?e?ments|front[-_ ]?matter|back[-_ ]?matter|epigraph|also[-_ ]?by|newsletter|adcard|advertisement)(?:[-_./ ]|$)/i;
const CHAPTER_INDICATOR_RE = /\b(?:chapter|ch\d+)\b/i;
const GLOSSARY_RE = /(?:^|[-_/ ])glossary(?:[-_./ ]|$)/i;
const GLOSSARY_TITLE_RE = /^(?:appendix\s+[a-z0-9]+[:.–—-]\s*)?glossary\b/i;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  minus: '−',
  plusmn: '±',
  deg: '°',
  sect: '§',
  para: '¶',
  middot: '·',
  bull: '•',
  rarr: '→',
  larr: '←',
  harr: '↔',
  uarr: '↑',
  darr: '↓',
  le: '≤',
  ge: '≥',
  ne: '≠',
  approx: '≈',
  equiv: '≡',
  infin: '∞',
  thinsp: ' ',
  ensp: ' ',
  emsp: ' ',
};

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return String.fromCodePoint(code);
      }
      return full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function stripTagsAndDecode(input: string): string {
  return decodeEntities(input.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseXmlAttrs(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of rawAttrs.matchAll(re)) {
    const key = match[1]!.toLowerCase();
    const val = match[2] ?? match[3] ?? '';
    attrs[key] = decodeEntities(val);
  }
  return attrs;
}

function normalizeZipPath(raw: string): string {
  return path.posix
    .normalize(raw.replace(/\\/g, '/').replace(/^\/+/, ''))
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function safeDecodeUri(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function stripFragmentAndQuery(href: string): string {
  return href.split('#')[0]!.split('?')[0]!;
}

class ZipArchive {
  private readonly exact = new Map<string, Uint8Array>();
  private readonly lower = new Map<string, Uint8Array>();
  private readonly keys: string[] = [];

  constructor(files: Record<string, Uint8Array>) {
    for (const [rawPath, data] of Object.entries(files)) {
      const norm = normalizeZipPath(rawPath);
      if (!norm || norm.endsWith('/')) continue;
      this.exact.set(norm, data);
      this.lower.set(norm.toLowerCase(), data);
      this.keys.push(norm);
    }
  }

  get(rawPath: string): Uint8Array | undefined {
    const clean = normalizeZipPath(stripFragmentAndQuery(rawPath));
    const exactHit = this.exact.get(clean);
    if (exactHit) return exactHit;

    const decoded = normalizeZipPath(safeDecodeUri(clean));
    const decodedHit = this.exact.get(decoded);
    if (decodedHit) return decodedHit;

    return this.lower.get(clean.toLowerCase()) ?? this.lower.get(decoded.toLowerCase());
  }

  resolve(baseDir: string, href: string): { path: string; data: Uint8Array } | null {
    const noFrag = stripFragmentAndQuery(href).trim();
    if (!noFrag) return null;
    const decoded = safeDecodeUri(noFrag);
    const candidates = [
      normalizeZipPath(baseDir ? path.posix.join(baseDir, decoded) : decoded),
      normalizeZipPath(baseDir ? path.posix.join(baseDir, noFrag) : noFrag),
      normalizeZipPath(decoded),
    ];
    for (const candidate of candidates) {
      const hit = this.exact.get(candidate);
      if (hit) return { path: candidate, data: hit };
      const lowerHit = this.lower.get(candidate.toLowerCase());
      if (lowerHit) return { path: candidate, data: lowerHit };
    }
    return null;
  }

  resolvePath(baseDir: string, href: string): string {
    const noFrag = stripFragmentAndQuery(href).trim();
    const decoded = safeDecodeUri(noFrag);
    const resolved = this.resolve(baseDir, href);
    if (resolved) return resolved.path;
    return normalizeZipPath(baseDir ? path.posix.join(baseDir, decoded) : decoded);
  }

  findFirst(predicate: (key: string) => boolean): string | null {
    for (const key of this.keys) {
      if (predicate(key)) return key;
    }
    return null;
  }

  readText(rawPath: string): string | null {
    const bytes = this.get(rawPath);
    if (!bytes) return null;
    return utf8Decoder.decode(bytes);
  }
}

function unzipEpub(bytes: Uint8Array): ZipArchive {
  if (!bytes || bytes.byteLength === 0) {
    throw new Error('This file is not a valid EPUB archive.');
  }

  let entryCount = 0;
  let declaredBytes = 0;
  let safetyError: Error | null = null;

  const filter = (info: UnzipFileInfo): boolean => {
    entryCount += 1;
    if (entryCount > MAX_ARCHIVE_ENTRIES) {
      safetyError = new Error(
        `EPUB archive exceeds the ${MAX_ARCHIVE_ENTRIES}-entry safety limit.`,
      );
      throw safetyError;
    }
    if (typeof info.originalSize === 'number' && info.originalSize > 0) {
      declaredBytes += info.originalSize;
      if (declaredBytes > MAX_UNCOMPRESSED_BYTES) {
        safetyError = new Error('EPUB archive exceeds the 200 MB uncompressed safety limit.');
        throw safetyError;
      }
    }
    return true;
  };

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, { filter });
  } catch (err) {
    if (safetyError) throw safetyError;
    if (err instanceof Error && /safety limit/i.test(err.message)) throw err;
    throw new Error('This file is not a valid EPUB archive.', { cause: err });
  }

  const actualKeys = Object.keys(entries);
  if (actualKeys.length > MAX_ARCHIVE_ENTRIES) {
    throw new Error(`EPUB archive exceeds the ${MAX_ARCHIVE_ENTRIES}-entry safety limit.`);
  }
  let actualTotal = 0;
  for (const data of Object.values(entries)) {
    actualTotal += data.byteLength;
    if (actualTotal > MAX_UNCOMPRESSED_BYTES) {
      throw new Error('EPUB archive exceeds the 200 MB uncompressed safety limit.');
    }
  }

  return new ZipArchive(entries);
}

function findOpfPath(archive: ZipArchive): string {
  const containerXml = archive.readText('META-INF/container.xml');
  if (containerXml) {
    for (const match of containerXml.matchAll(/<rootfile\b([^>]*?)\/?\s*>/gi)) {
      const attrs = parseXmlAttrs(match[1]!);
      const fullPath = attrs['full-path'];
      if (fullPath && archive.get(fullPath)) {
        return normalizeZipPath(safeDecodeUri(fullPath));
      }
      if (fullPath) {
        return normalizeZipPath(fullPath);
      }
    }
  }
  const fallback = archive.findFirst((k) => k.toLowerCase().endsWith('.opf'));
  if (fallback) return fallback;
  throw new Error('This file is not a valid EPUB archive.');
}

function parseOpfMetadata(opfXml: string): {
  title: string;
  author: string;
  description: string;
  coverMetaId: string | null;
} {
  const metaMatch = /<metadata\b[^>]*>([\s\S]*?)<\/metadata>/i.exec(opfXml);
  const block = metaMatch ? metaMatch[1]! : opfXml;

  const titleMatch = /<(?:dc:)?title\b[^>]*>([\s\S]*?)<\/(?:dc:)?title>/i.exec(block);
  const title = titleMatch ? stripTagsAndDecode(titleMatch[1]!) : '';

  const creators: string[] = [];
  for (const match of block.matchAll(/<(?:dc:)?creator\b[^>]*>([\s\S]*?)<\/(?:dc:)?creator>/gi)) {
    const name = stripTagsAndDecode(match[1]!);
    if (name && !creators.includes(name)) creators.push(name);
  }

  const descMatch = /<(?:dc:)?description\b[^>]*>([\s\S]*?)<\/(?:dc:)?description>/i.exec(block);
  const description = descMatch ? stripTagsAndDecode(descMatch[1]!) : '';

  let coverMetaId: string | null = null;
  for (const match of block.matchAll(/<meta\b([^>]*?)\/?\s*>/gi)) {
    const attrs = parseXmlAttrs(match[1]!);
    if (attrs.name?.toLowerCase() === 'cover' && attrs.content) {
      coverMetaId = attrs.content.trim();
      break;
    }
  }

  return {
    title,
    author: creators.join(', '),
    description,
    coverMetaId,
  };
}

function normalizeImageMime(rawMime: string, bytes?: Uint8Array): string | null {
  const clean = rawMime.split(';')[0]!.trim().toLowerCase();
  if (clean === 'image/jpg') return 'image/jpeg';
  if (ALLOWED_COVER_MIMES.has(clean)) return clean;

  if (bytes && bytes.byteLength >= 12) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  return null;
}

function parseOpfManifest(
  opfXml: string,
  opfDir: string,
  archive: ZipArchive,
): { byId: Map<string, ManifestItem>; items: ManifestItem[] } {
  const manifestMatch = /<manifest\b[^>]*>([\s\S]*?)<\/manifest>/i.exec(opfXml);
  const block = manifestMatch ? manifestMatch[1]! : '';
  const byId = new Map<string, ManifestItem>();
  const items: ManifestItem[] = [];

  for (const match of block.matchAll(/<item\b([^>]*?)\/?\s*>/gi)) {
    const attrs = parseXmlAttrs(match[1]!);
    const id = attrs.id?.trim();
    const href = attrs.href?.trim();
    if (!id || !href) continue;
    const item: ManifestItem = {
      id,
      href,
      resolvedPath: archive.resolvePath(opfDir, href),
      mediaType: (attrs['media-type'] ?? '').split(';')[0]!.trim().toLowerCase(),
      properties: (attrs.properties ?? '').toLowerCase().split(/\s+/).filter(Boolean),
    };
    byId.set(id, item);
    items.push(item);
  }
  return { byId, items };
}

function parseOpfSpine(opfXml: string): { items: SpineItem[]; tocId: string | null } {
  const spineMatch = /<spine\b([^>]*)>([\s\S]*?)<\/spine>/i.exec(opfXml);
  if (!spineMatch) return { items: [], tocId: null };
  const spineAttrs = parseXmlAttrs(spineMatch[1]!);
  const tocId = spineAttrs.toc?.trim() || null;
  const items: SpineItem[] = [];

  for (const match of spineMatch[2]!.matchAll(/<itemref\b([^>]*?)\/?\s*>/gi)) {
    const attrs = parseXmlAttrs(match[1]!);
    const idref = attrs.idref?.trim();
    if (!idref) continue;
    const linear = (attrs.linear ?? 'yes').toLowerCase() !== 'no';
    items.push({ idref, linear });
  }
  return { items, tocId };
}

function extractCoverDataUrl(
  archive: ZipArchive,
  manifest: { byId: Map<string, ManifestItem>; items: ManifestItem[] },
  coverMetaId: string | null,
): string | null {
  const encodeItem = (item: ManifestItem | undefined): string | null => {
    if (!item) return null;
    const bytes = archive.get(item.resolvedPath);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_COVER_BYTES) return null;
    const mime = normalizeImageMime(item.mediaType, bytes);
    if (!mime) return null;
    return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
  };

  // 1. EPUB3 cover-image property
  const propCover = manifest.items.find(
    (item) =>
      item.properties.includes('cover-image') && normalizeImageMime(item.mediaType) !== null,
  );
  const fromProp = encodeItem(propCover);
  if (fromProp) return fromProp;

  // 2. EPUB2 <meta name="cover" content="..."/>
  if (coverMetaId) {
    const fromMeta = encodeItem(manifest.byId.get(coverMetaId));
    if (fromMeta) return fromMeta;
  }

  // 3. Manifest image item whose id or href contains "cover"
  const coverCandidates = manifest.items.filter(
    (item) =>
      normalizeImageMime(item.mediaType) !== null &&
      (item.id.toLowerCase().includes('cover') || item.href.toLowerCase().includes('cover')),
  );
  // Prefer clean cover names like cover.jpg / cover.png over e.g. backcover.jpg
  coverCandidates.sort((a, b) => {
    const aBase = path.posix.basename(a.href).toLowerCase();
    const bBase = path.posix.basename(b.href).toLowerCase();
    const aExact = /^cover\.(jpe?g|png|webp)$/.test(aBase) ? 0 : 1;
    const bExact = /^cover\.(jpe?g|png|webp)$/.test(bBase) ? 0 : 1;
    return aExact - bExact;
  });
  for (const candidate of coverCandidates) {
    const encoded = encodeItem(candidate);
    if (encoded) return encoded;
  }

  return null;
}

function recordTocTitle(
  map: Map<string, string>,
  resolvedPath: string,
  hasFragment: boolean,
  rawTitle: string,
): void {
  const title = rawTitle.replace(/\s+/g, ' ').trim();
  if (!title) return;
  const key = resolvedPath.toLowerCase();
  if (!map.has(key) || !hasFragment) {
    map.set(key, title);
  }
}

function parseNavToc(navXml: string, navDir: string, archive: ZipArchive): Map<string, string> {
  const titles = new Map<string, string>();
  let tocBlock: string | null = null;
  for (const match of navXml.matchAll(/<nav\b([^>]*)>([\s\S]*?)<\/nav>/gi)) {
    const attrs = parseXmlAttrs(match[1]!);
    const epubType = (attrs['epub:type'] ?? attrs.type ?? '').toLowerCase();
    if (epubType.split(/\s+/).includes('toc')) {
      tocBlock = match[2]!;
      break;
    }
    if (!tocBlock) tocBlock = match[2]!;
  }
  const source = tocBlock ?? navXml;
  for (const match of source.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = parseXmlAttrs(match[1]!);
    const href = attrs.href?.trim();
    if (!href) continue;
    const title = stripTagsAndDecode(match[2]!);
    const resolved = archive.resolvePath(navDir, href);
    recordTocTitle(titles, resolved, href.includes('#'), title);
  }
  return titles;
}

function parseNcxToc(ncxXml: string, ncxDir: string, archive: ZipArchive): Map<string, string> {
  const titles = new Map<string, string>();
  // Match <navLabel>...<text>...</text>...</navLabel> paired with the following <content src="..."/>
  // so arbitrarily nested <navPoint> hierarchies are handled accurately.
  const pairRe =
    /<navLabel\b[^>]*>[\s\S]*?<text\b[^>]*>([\s\S]*?)<\/text>[\s\S]*?<\/navLabel>\s*<content\b([^>]*?)\/?\s*>/gi;
  for (const match of ncxXml.matchAll(pairRe)) {
    const title = stripTagsAndDecode(match[1]!);
    const attrs = parseXmlAttrs(match[2]!);
    const src = attrs.src?.trim();
    if (!src) continue;
    const resolved = archive.resolvePath(ncxDir, src);
    recordTocTitle(titles, resolved, src.includes('#'), title);
  }
  return titles;
}

function extractTocTitles(
  archive: ZipArchive,
  manifest: { byId: Map<string, ManifestItem>; items: ManifestItem[] },
  spineTocId: string | null,
): Map<string, string> {
  const titles = new Map<string, string>();

  // EPUB3 nav
  const navItem = manifest.items.find((item) => item.properties.includes('nav'));
  if (navItem) {
    const navXml = archive.readText(navItem.resolvedPath);
    if (navXml) {
      const navDir = path.posix.dirname(navItem.resolvedPath);
      for (const [k, v] of parseNavToc(navXml, navDir === '.' ? '' : navDir, archive)) {
        titles.set(k, v);
      }
    }
  }

  // EPUB2 ncx (fill any missing paths or when no nav exists)
  const ncxItem =
    (spineTocId ? manifest.byId.get(spineTocId) : undefined) ??
    manifest.items.find(
      (item) =>
        item.mediaType === 'application/x-dtbncx+xml' || item.href.toLowerCase().endsWith('.ncx'),
    );
  if (ncxItem) {
    const ncxXml = archive.readText(ncxItem.resolvedPath);
    if (ncxXml) {
      const ncxDir = path.posix.dirname(ncxItem.resolvedPath);
      for (const [k, v] of parseNcxToc(ncxXml, ncxDir === '.' ? '' : ncxDir, archive)) {
        if (!titles.has(k)) titles.set(k, v);
      }
    }
  }

  return titles;
}

function extractCodeLang(rawAttrs: string): string {
  const match = /(?:language|lang)-([a-zA-Z0-9_+#-]+)/i.exec(rawAttrs);
  return match ? match[1]!.toLowerCase() : '';
}

function convertTableToMarkdown(tableHtml: string): string {
  const rows: string[][] = [];
  for (const rowMatch of tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: string[] = [];
    for (const cellMatch of rowMatch[1]!.matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi)) {
      cells.push(stripTagsAndDecode(cellMatch[1]!).replace(/\|/g, '\\|'));
    }
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  if (rows.length === 0) return '';
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols < 2) {
    return rows.map((r) => r.filter(Boolean).join(' ')).join('\n\n');
  }
  const pad = (r: string[]) => Array.from({ length: maxCols }, (_, i) => r[i] ?? '');
  const header = pad(rows[0]!);
  const sep = Array.from({ length: maxCols }, () => '---');
  const lines = [`| ${header.join(' | ')} |`, `| ${sep.join(' | ')} |`];
  for (const row of rows.slice(1)) {
    lines.push(`| ${pad(row).join(' | ')} |`);
  }
  return lines.join('\n');
}

function formatInlineWrap(rawInner: string, marker: string): string {
  const inner = rawInner.replace(/<[^>]+>/g, '');
  if (!inner.trim()) return inner;
  const leading = /^\s+/.exec(inner)?.[0] ?? '';
  const trailing = /\s+$/.exec(inner)?.[0] ?? '';
  const core = inner.trim().replace(/\s*\n\s*/g, ' ');
  return `${leading}${marker}${core}${marker}${trailing}`;
}

export function xhtmlToMarkdown(xhtml: string): string {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(xhtml);
  let html = bodyMatch ? bodyMatch[1]! : xhtml;

  // Strip non-content sections, scripts, styles, SVGs, comments, and XML prologs
  html = html
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '');

  const placeholders: string[] = [];
  const stash = (value: string): string => {
    const idx = placeholders.push(value) - 1;
    return `\n\n@@EPUBBLOCK${idx}END@@\n\n`;
  };

  // Protect <pre> code blocks before touching whitespace or entities
  html = html.replace(
    /<pre\b([^>]*)>([\s\S]*?)<\/pre>/gi,
    (_full, attrs: string, inner: string) => {
      const codeTag = /<code\b([^>]*)>([\s\S]*?)<\/code>/i.exec(inner);
      const lang = extractCodeLang(codeTag ? `${attrs} ${codeTag[1]}` : attrs);
      const codeHtml = codeTag ? codeTag[2]! : inner;
      const codeText = decodeEntities(
        codeHtml.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''),
      ).replace(/\r\n/g, '\n');
      const trimmed = codeText.replace(/^\n+/, '').replace(/\s+$/, '');
      if (!trimmed) return '';
      return stash(`\`\`\`${lang}\n${trimmed}\n\`\`\``);
    },
  );

  // Convert tables to markdown tables before stripping tags
  html = html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_full, inner: string) => {
    const md = convertTableToMarkdown(inner);
    return md ? stash(md) : '';
  });

  // Convert blockquotes
  html = html.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_full, inner: string) => {
    const innerMd = xhtmlToMarkdown(inner);
    if (!innerMd) return '';
    const quoted = innerMd
      .split('\n')
      .map((line) => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
    return stash(quoted);
  });

  // Convert inline code
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_full, inner: string) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
    if (!text) return '';
    if (text.includes('\n')) {
      return stash(`\`\`\`\n${text}\n\`\`\``);
    }
    const tick = text.includes('`') ? '``' : '`';
    return `${tick}${text}${tick}`;
  });

  // Convert headings h1-h6
  html = html.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_full, lvlStr: string, inner: string) => {
      const level = Math.min(4, Number.parseInt(lvlStr, 10));
      const text = stripTagsAndDecode(inner.replace(/<br\s*\/?>/gi, ' '));
      if (!text) return '\n\n';
      return `\n\n${'#'.repeat(level)} ${text}\n\n`;
    },
  );

  // Convert inline bold/italic
  html = html.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_f, inner: string) =>
    formatInlineWrap(inner, '**'),
  );
  html = html.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_f, inner: string) =>
    formatInlineWrap(inner, '*'),
  );

  // Convert list items
  html = html.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_f, inner: string) => {
    const cleaned = inner
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/?(?:p|div)\b[^>]*>/gi, ' ')
      .trim();
    return `\n- ${cleaned}\n`;
  });

  // Convert definition lists gracefully
  html = html.replace(/<dt\b[^>]*>([\s\S]*?)<\/dt>/gi, (_f, inner: string) => {
    const term = stripTagsAndDecode(inner);
    return term ? `\n\n**${term}:** ` : '\n\n';
  });
  html = html.replace(/<dd\b[^>]*>([\s\S]*?)<\/dd>/gi, (_f, inner: string) => `${inner}\n\n`);

  // Convert line breaks and block boundaries
  html = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<hr\s*\/?>/gi, '\n\n---\n\n')
    .replace(
      /<\/?(?:p|div|section|article|header|footer|aside|figure|figcaption|ul|ol|dl|main|nav)\b[^>]*>/gi,
      '\n\n',
    );

  // Strip any remaining tags and decode entities
  html = html.replace(/<[^>]+>/g, '');
  let markdown = decodeEntities(html).replace(/\r\n/g, '\n');

  // Normalize non-code whitespace before restoring stashed blocks
  markdown = markdown
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Restore stashed code/table/blockquote blocks cleanly
  markdown = markdown.replace(/@@EPUBBLOCK(\d+)END@@/g, (_f, idxStr: string) => {
    return placeholders[Number.parseInt(idxStr, 10)] ?? '';
  });

  return markdown.replace(/\n{3,}/g, '\n\n').trim();
}

function extractGlossaryFromXhtml(xhtml: string, markdown: string): RawGlossaryDraft[] {
  const entries: RawGlossaryDraft[] = [];
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(xhtml);
  const body = bodyMatch ? bodyMatch[1]! : xhtml;

  // 1. Parse <dt>/<dd> pairs directly
  for (const match of body.matchAll(
    /<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi,
  )) {
    const term = stripTagsAndDecode(match[1]!)
      .replace(/[:–—-]+$/, '')
      .trim();
    const definition = stripTagsAndDecode(match[2]!).trim();
    if (term && definition) {
      entries.push({ term, definition });
    }
  }

  // 2. Also pick up "**Term:** definition" entries from rendered Markdown
  if (entries.length === 0) {
    entries.push(...extractGlossaryEntries(markdown));
  }

  return entries;
}

function scanMarkdownHeadings(markdown: string): { preamble: string; blocks: HeadingNode[] } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const preambleLines: string[] = [];
  const blocks: { level: number; rawTitle: string; lines: string[] }[] = [];
  let inFence = false;
  let fenceChar = '';
  let current: { level: number; rawTitle: string; lines: string[] } | null = null;

  for (const line of lines) {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
    }

    if (!inFence) {
      const headingMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
      if (headingMatch) {
        if (current) blocks.push(current);
        current = {
          level: headingMatch[1]!.length,
          rawTitle: headingMatch[2]!.trim(),
          lines: [],
        };
        continue;
      }
    }

    if (current) {
      current.lines.push(line);
    } else {
      preambleLines.push(line);
    }
  }
  if (current) blocks.push(current);

  return {
    preamble: preambleLines.join('\n').trim(),
    blocks: blocks.map((b) => ({
      level: b.level,
      rawTitle: b.rawTitle,
      title: stripHeadingNumber(b.rawTitle) || b.rawTitle,
      body: b.lines.join('\n').trim(),
    })),
  };
}

function buildSectionsFromBlocks(
  chapterTitle: string,
  preamble: string,
  blocks: HeadingNode[],
): { intro: string; sections: RawSectionDraft[] } {
  const hasH2 = blocks.some((b) => b.level === 2);
  const hasH3 = blocks.some((b) => b.level === 3);

  if (!hasH2 && !hasH3) {
    const combined = [
      preamble,
      ...blocks.map((b) => `${'#'.repeat(b.level)} ${b.rawTitle}\n\n${b.body}`.trim()),
    ]
      .filter(Boolean)
      .join('\n\n')
      .trim();
    if (!combined) return { intro: '', sections: [] };
    if (countWords(combined) > LONG_FLAT_CHAPTER_WORDS) {
      const chunks = splitIntoReadableSections(combined, {
        targetWords: 1400,
        maxWords: LONG_FLAT_CHAPTER_WORDS,
        titlePrefix: 'Part',
      });
      return {
        intro: '',
        sections: chunks.map((chunk) => ({ title: chunk.title, intro: chunk.markdown })),
      };
    }
    return { intro: '', sections: [{ title: chapterTitle, intro: combined }] };
  }

  const sectionLevel = hasH2 ? 2 : 3;
  const subLevel = sectionLevel + 1;

  const introParts: string[] = [];
  if (preamble.trim()) introParts.push(preamble.trim());

  const sections: RawSectionDraft[] = [];
  let current: { title: string; introParts: string[]; subs: RawSubsectionDraft[] } | null = null;

  const flush = () => {
    if (!current) return;
    sections.push({
      title: current.title,
      intro: current.introParts.join('\n\n').trim(),
      subsections: current.subs,
    });
    current = null;
  };

  for (const block of blocks) {
    if (block.level <= sectionLevel) {
      flush();
      current = {
        title: block.title,
        introParts: block.body ? [block.body] : [],
        subs: [],
      };
    } else if (current) {
      if (block.level === subLevel) {
        current.subs.push({ title: block.title, markdown: block.body });
      } else {
        const rendered = `${'#'.repeat(block.level)} ${block.rawTitle}${
          block.body ? `\n\n${block.body}` : ''
        }`;
        const lastSub = current.subs[current.subs.length - 1];
        if (lastSub) {
          lastSub.markdown = [lastSub.markdown, rendered].filter(Boolean).join('\n\n');
        } else {
          current.introParts.push(rendered);
        }
      }
    } else {
      const rendered = `${'#'.repeat(block.level)} ${block.rawTitle}${
        block.body ? `\n\n${block.body}` : ''
      }`;
      introParts.push(rendered);
    }
  }
  flush();

  return { intro: introParts.join('\n\n').trim(), sections };
}

function shouldSkipBoilerplate(
  filePath: string,
  title: string,
  words: number,
  isNavProperty: boolean,
): boolean {
  if (isNavProperty) return true;
  if (words === 0) return true;

  const lowerPath = filePath.toLowerCase();
  const baseName = path.posix.basename(lowerPath).replace(/\.(x?html?|xml)$/i, '');
  const trimmedTitle = title.trim();

  if (CHAPTER_INDICATOR_RE.test(trimmedTitle) || /^ch(?:apter)?\d+/i.test(baseName)) {
    return false;
  }

  if (STRICT_SKIP_PATH_RE.test(baseName) || STRICT_SKIP_TITLE_RE.test(trimmedTitle)) {
    return true;
  }

  if (
    words < BOILERPLATE_SHORT_WORDS &&
    (SHORT_SKIP_RE.test(baseName) || SHORT_SKIP_RE.test(trimmedTitle))
  ) {
    return true;
  }

  return false;
}

/**
 * Parses an EPUB (.epub) archive buffer into a validated `ParsedBookDraft`, including
 * automatic cover-image extraction, TOC title resolution, XHTML-to-Markdown conversion,
 * and glossary extraction.
 */
export function parseEpubTextbook(
  bytes: Uint8Array,
  options: EpubParseOptions = {},
): ParsedBookDraft {
  const archive = unzipEpub(bytes);
  const opfPath = findOpfPath(archive);
  const opfXml = archive.readText(opfPath);
  if (!opfXml) {
    throw new Error('This file is not a valid EPUB archive.');
  }

  const opfDirRaw = path.posix.dirname(opfPath);
  const opfDir = opfDirRaw === '.' ? '' : opfDirRaw;

  const metadata = parseOpfMetadata(opfXml);
  const manifest = parseOpfManifest(opfXml, opfDir, archive);
  const spine = parseOpfSpine(opfXml);
  const coverDataUrl = extractCoverDataUrl(archive, manifest, metadata.coverMetaId);
  const tocTitles = extractTocTitles(archive, manifest, spine.tocId);

  const warnings: string[] = [];
  const glossary: RawGlossaryDraft[] = [];

  interface SpineDoc {
    path: string;
    xhtml: string;
    markdown: string;
    tocTitle: string | undefined;
    firstHeading: HeadingNode | undefined;
    preamble: string;
    blocks: HeadingNode[];
  }

  const contentDocs: SpineDoc[] = [];

  for (const ref of spine.items) {
    const item = manifest.byId.get(ref.idref);
    if (!item) continue;
    const isXhtml =
      XHTML_MEDIA_TYPES.has(item.mediaType) || /\.(x?html?)$/i.test(item.resolvedPath);
    if (!isXhtml) continue;
    if (item.properties.includes('nav')) continue;

    const xhtml = archive.readText(item.resolvedPath);
    if (!xhtml) continue;

    const markdown = xhtmlToMarkdown(xhtml);
    const words = countWords(markdown);
    if (words === 0) continue;

    const { preamble, blocks } = scanMarkdownHeadings(markdown);
    const tocTitle = tocTitles.get(item.resolvedPath.toLowerCase());
    const firstHeading = blocks.find((b) => b.level === 1) ?? blocks.find((b) => b.level === 2);
    const candidateTitle = tocTitle || firstHeading?.title || '';

    // Detect glossary files first so they populate glossary[] instead of being skipped or added as chapters.
    const baseName = path.posix.basename(item.resolvedPath).replace(/\.(x?html?|xml)$/i, '');
    if (
      GLOSSARY_RE.test(baseName) ||
      GLOSSARY_TITLE_RE.test(tocTitle ?? '') ||
      GLOSSARY_TITLE_RE.test(firstHeading?.title ?? '')
    ) {
      const entries = extractGlossaryFromXhtml(xhtml, markdown);
      if (entries.length > 0) {
        glossary.push(...entries);
        continue;
      }
    }

    if (shouldSkipBoilerplate(item.resolvedPath, candidateTitle, words, false)) {
      continue;
    }

    contentDocs.push({
      path: item.resolvedPath,
      xhtml,
      markdown,
      tocTitle,
      firstHeading,
      preamble,
      blocks,
    });
  }

  const chapters: RawChapterDraft[] = [];

  // Single-XHTML EPUB containing multiple H1 chapters
  if (contentDocs.length === 1 && contentDocs[0]!.blocks.filter((b) => b.level === 1).length >= 2) {
    const doc = contentDocs[0]!;
    let currentChapter: {
      rawTitle: string;
      title: string;
      preamble: string;
      blocks: HeadingNode[];
    } | null = null;

    const flushChapter = () => {
      if (!currentChapter) return;
      if (
        GLOSSARY_TITLE_RE.test(currentChapter.rawTitle) ||
        GLOSSARY_TITLE_RE.test(currentChapter.title)
      ) {
        const raw = [currentChapter.preamble, ...currentChapter.blocks.map((b) => b.body)]
          .filter(Boolean)
          .join('\n\n');
        const entries = extractGlossaryEntries(raw);
        if (entries.length > 0) {
          glossary.push(...entries);
          currentChapter = null;
          return;
        }
      }
      const { intro, sections } = buildSectionsFromBlocks(
        currentChapter.title,
        currentChapter.preamble,
        currentChapter.blocks,
      );
      if (sections.length > 0) {
        chapters.push({ title: currentChapter.title, intro, sections });
      }
      currentChapter = null;
    };

    for (const block of doc.blocks) {
      if (block.level === 1) {
        flushChapter();
        currentChapter = {
          rawTitle: block.rawTitle,
          title: block.title,
          preamble: block.body,
          blocks: [],
        };
      } else if (currentChapter) {
        currentChapter.blocks.push(block);
      }
    }
    flushChapter();
  } else {
    // Multi-file EPUB (standard O'Reilly / Kleppmann / Springer format)
    for (const doc of contentDocs) {
      const h1Index = doc.blocks.findIndex((b) => b.level === 1);
      const rawFallbackTitle =
        doc.tocTitle || doc.firstHeading?.title || deriveTitleFromFileName(doc.path);
      const chapterTitle = stripHeadingNumber(rawFallbackTitle) || rawFallbackTitle;

      let chapterPreamble = doc.preamble;
      let remainingBlocks = doc.blocks;

      if (h1Index >= 0) {
        const h1Block = doc.blocks[h1Index]!;
        const leadingContent = doc.blocks
          .slice(0, h1Index)
          .map((b) => `${'#'.repeat(b.level)} ${b.rawTitle}${b.body ? `\n\n${b.body}` : ''}`);
        chapterPreamble = [doc.preamble, ...leadingContent, h1Block.body]
          .filter(Boolean)
          .join('\n\n');
        remainingBlocks = doc.blocks.slice(h1Index + 1);
      } else if (doc.blocks.length === 1 && doc.blocks[0]!.level === 2) {
        const only = doc.blocks[0]!;
        chapterPreamble = [doc.preamble, only.body].filter(Boolean).join('\n\n');
        remainingBlocks = [];
      }

      const { intro, sections } = buildSectionsFromBlocks(
        chapterTitle,
        chapterPreamble,
        remainingBlocks,
      );
      if (sections.length > 0) {
        chapters.push({ title: chapterTitle, intro, sections });
      }
    }
  }

  if (chapters.length === 0) {
    throw new Error('This EPUB contains no readable chapter text.');
  }

  const title =
    options.title?.trim() ||
    metadata.title ||
    (options.fileName ? deriveTitleFromFileName(options.fileName) : 'Untitled EPUB');

  const draft = buildBookDraft({
    title,
    author: options.author ?? metadata.author,
    subtitle: options.subtitle,
    description: options.description ?? metadata.description,
    sourceKind: 'epub',
    accent: options.accent,
    chapters,
    glossary,
    warnings,
  });

  if (coverDataUrl) {
    draft.coverDataUrl = coverDataUrl;
  }

  return draft;
}

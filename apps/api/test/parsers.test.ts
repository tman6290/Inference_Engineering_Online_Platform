import { parsedBookDraftSchema } from '@forward-pass/shared';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  cleanPdfPages,
  cleanPdfText,
  extractBoldTerms,
  parseEpubTextbook,
  parseMarkdownTextbook,
  parsePdfTextbook,
  splitIntoReadableSections,
  summarizeText,
} from '../src/books/parsers';

function pdfEscape(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

interface PdfPageSpec {
  lines: { text: string; size?: number; y: number }[];
}

/**
 * Builds a minimal, spec-compliant PDF buffer with real Helvetica text objects,
 * optional metadata, and multiple pages — no external dependencies needed.
 */
function buildMinimalPdf(options: {
  title?: string;
  author?: string;
  pages: PdfPageSpec[];
}): Uint8Array {
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(''); // placeholder 1
  const pagesId = addObj(''); // placeholder 2
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  const pageIds: number[] = [];
  for (const page of options.pages) {
    const streamLines: string[] = [];
    for (const line of page.lines) {
      const size = line.size ?? 11;
      streamLines.push(`BT /F1 ${size} Tf 54 ${line.y} Td (${pdfEscape(line.text)}) Tj ET`);
    }
    const stream = streamLines.join('\n');
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  let infoId: number | null = null;
  if (options.title || options.author) {
    const parts: string[] = [];
    if (options.title) parts.push(`/Title (${pdfEscape(options.title)})`);
    if (options.author) parts.push(`/Author (${pdfEscape(options.author)})`);
    infoId = addObj(`<< ${parts.join(' ')} >>`);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R${
    infoId ? ` /Info ${infoId} 0 R` : ''
  } >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return new Uint8Array(Buffer.from(pdf, 'latin1'));
}

function makeWords(count: number, seed = 'distributed systems'): string {
  const parts: string[] = [];
  const base = seed.split(/\s+/);
  for (let i = 0; i < count; i += 1) {
    parts.push(base[i % base.length]!);
  }
  return parts.join(' ');
}

describe('parser helpers', () => {
  it('summarizes to the first concise sentences under maxChars', () => {
    const text =
      'First sentence introduces the core idea clearly. Second sentence explains why it matters. Third sentence should be omitted when concise.';
    const summary = summarizeText(text, 70);
    expect(summary).toBe('First sentence introduces the core idea clearly.');
  });

  it('extracts bold terms outside fenced code blocks', () => {
    const md =
      'Use **KV cache** and **batching**.\n\n```md\n**not a term**\n```\n\nAlso **KV cache:** again.';
    expect(extractBoldTerms(md)).toEqual(['KV cache', 'batching']);
  });

  it('joins hyphenated line breaks and removes standalone page numbers & running headers', () => {
    const pages = [
      'Systems Design Primer\n1\nThis optimi-\nzation reduces latency dramatically.\nFooter Line',
      'Systems Design Primer\n2\nParallel execution scales across clusters.\nFooter Line',
      'Systems Design Primer\n3\nBackpressure keeps memory bounded safely.\nFooter Line',
    ];
    const cleaned = cleanPdfPages(pages);
    expect(cleaned[0]).toBe('This optimization reduces latency dramatically.');
    expect(cleaned[1]).toBe('Parallel execution scales across clusters.');
    expect(cleaned[2]).toBe('Backpressure keeps memory bounded safely.');

    const single = cleanPdfText(pages.join('\f'));
    expect(single).toContain('optimization');
    expect(single).not.toContain('Systems Design Primer');
    expect(single).not.toContain('Footer Line');
  });

  it('splits long unstructured text on paragraph boundaries', () => {
    const paragraphs = Array.from(
      { length: 12 },
      (_, i) => `Paragraph ${i + 1}: ${makeWords(300)}.`,
    );
    const sections = splitIntoReadableSections(paragraphs.join('\n\n'), {
      targetWords: 1200,
      maxWords: 1800,
      titlePrefix: 'Section',
    });
    expect(sections.length).toBeGreaterThanOrEqual(2);
    expect(sections[0]!.title).toBe('Section 1');
    expect(sections.every((s) => s.markdown.length > 0)).toBe(true);
  });
});

describe('parseMarkdownTextbook', () => {
  it('parses a single markdown file with #, ##, ###, bold terms, code fences, and glossary', () => {
    const md = `---
author: Ada Lovelace
---
# Designing Fast Systems

An overview of **throughput** and latency fundamentals.

## 1.1 Request Batching

**Batching** combines incoming work to share compute.

\`\`\`bash
# not a heading
echo "hello"
\`\`\`

### 1.1.1 Static Batching

Static batches wait until a fixed window fills up.

### 1.1.2 Continuous Batching

Continuous batching inserts new requests on every iteration.

## 1.2 Memory Budgets

Every service tracks **KV cache** pressure under load.

## Glossary

**Batching:** Grouping requests so one forward pass serves several.

**KV cache:** Cached keys and values from prior tokens.
`;
    const draft = parseMarkdownTextbook([{ name: 'guide.md', content: md }]);
    expect(draft.title).toBe('Designing Fast Systems');
    expect(draft.author).toBe('Ada Lovelace');
    expect(draft.sourceKind).toBe('markdown');
    expect(draft.chapters).toHaveLength(1);
    expect(draft.chapters[0]!.sections.map((s) => [s.number, s.title])).toEqual([
      ['1.1', 'Request Batching'],
      ['1.2', 'Memory Budgets'],
    ]);
    expect(
      draft.chapters[0]!.sections[0]!.subsections.map((sub) => [sub.number, sub.title]),
    ).toEqual([
      ['1.1.1', 'Static Batching'],
      ['1.1.2', 'Continuous Batching'],
    ]);
    expect(draft.chapters[0]!.sections[0]!.boldTerms).toContain('Batching');
    expect(draft.chapters[0]!.sections[0]!.wordCount).toBeGreaterThan(20);
    expect(draft.chapters[0]!.sections[0]!.readingMinutes).toBeGreaterThanOrEqual(1);
    expect(draft.glossary).toEqual([
      {
        term: 'Batching',
        slug: 'batching',
        definition: 'Grouping requests so one forward pass serves several.',
        sectionNumber: '1.1',
      },
      {
        term: 'KV cache',
        slug: 'kv-cache',
        definition: 'Cached keys and values from prior tokens.',
        sectionNumber: '1.2',
      },
    ]);
  });

  it('sorts multi-file markdown uploads naturally and separates glossary files', () => {
    const draft = parseMarkdownTextbook(
      [
        {
          name: '10-scaling.md',
          content:
            '# Scaling\n\n## Horizontal Scaling\n\nAdd each stateless **replica** behind a proxy.',
        },
        {
          name: 'appendix-glossary.md',
          content: '# Glossary\n\n**Replica:** An independent copy of a running service.',
        },
        {
          name: '2-basics.md',
          content: '# Basics\n\n## Queues\n\nQueues absorb traffic spikes gracefully.',
        },
        {
          name: '1-intro.md',
          content: '# Introduction\n\n## Goals\n\nUnderstand how latency compounds across hops.',
        },
      ],
      { title: 'Distributed Notes', author: 'Grace Hopper' },
    );

    expect(draft.title).toBe('Distributed Notes');
    expect(draft.author).toBe('Grace Hopper');
    expect(draft.chapters.map((ch) => [ch.number, ch.title])).toEqual([
      [1, 'Introduction'],
      [2, 'Basics'],
      [3, 'Scaling'],
    ]);
    expect(draft.chapters[2]!.sections[0]!.number).toBe('3.1');
    expect(draft.glossary).toHaveLength(1);
    expect(draft.glossary[0]!.slug).toBe('replica');
    expect(draft.glossary[0]!.sectionNumber).toBe('3.1');
  });

  it('chunks unstructured flat markdown without headings into Chapter 1 sections', () => {
    const body = Array.from(
      { length: 16 },
      (_, i) => `Paragraph ${i + 1}: ${makeWords(220)}.`,
    ).join('\n\n');
    const draft = parseMarkdownTextbook([{ name: 'notes.md', content: body }]);
    expect(draft.chapters).toHaveLength(1);
    expect(draft.chapters[0]!.sections.length).toBeGreaterThanOrEqual(2);
    expect(draft.chapters[0]!.sections[0]!.number).toBe('1.1');
    expect(draft.chapters[0]!.sections[1]!.number).toBe('1.2');
    expect(draft.warnings.length).toBeGreaterThan(0);
  });

  it('clamps oversized titles and headings to satisfy parsedBookDraftSchema', () => {
    const longTitle = 'A'.repeat(260);
    const longHeading = `Chapter ${'B'.repeat(260)}`;
    const draft = parseMarkdownTextbook(
      [
        {
          name: 'long.md',
          content: `# ${longHeading}\n\n## ${'C'.repeat(260)}\n\nReadable body content here.\n`,
        },
      ],
      {
        title: longTitle,
        author: 'D'.repeat(200),
      },
    );
    const validated = parsedBookDraftSchema.parse(draft);
    expect(validated.title.length).toBeLessThanOrEqual(180);
    expect(validated.author.length).toBeLessThanOrEqual(120);
    expect(validated.chapters[0]!.title.length).toBeLessThanOrEqual(200);
    expect(validated.chapters[0]!.sections[0]!.title.length).toBeLessThanOrEqual(200);
  });
});

describe('parsePdfTextbook', () => {
  it('extracts metadata, strips running headers/footers, and detects chapters & sections', async () => {
    const pdfBytes = buildMinimalPdf({
      title: 'Practical Queueing',
      author: 'Alan Turing',
      pages: [
        {
          lines: [
            { text: 'Practical Queueing', size: 9, y: 760 },
            { text: 'Chapter 1: Foundations', size: 20, y: 700 },
            { text: '1.1 Little Law Basics', size: 14, y: 650 },
            {
              text: 'Queueing theory relates average concurrency, arrival rate, and latency.',
              size: 11,
              y: 620,
            },
            {
              text: 'When arrival rate approaches service capacity, waiting time explodes.',
              size: 11,
              y: 602,
            },
            { text: '1', size: 9, y: 36 },
          ],
        },
        {
          lines: [
            { text: 'Practical Queueing', size: 9, y: 760 },
            { text: '1.2 Backpressure Signals', size: 14, y: 700 },
            {
              text: 'Bounded queues protect memory by shedding or delaying excess traffic.',
              size: 11,
              y: 670,
            },
            {
              text: 'Explicit retry budgets prevent cascading outages across clients.',
              size: 11,
              y: 652,
            },
            { text: '2', size: 9, y: 36 },
          ],
        },
        {
          lines: [
            { text: 'Practical Queueing', size: 9, y: 760 },
            { text: 'Chapter 2: Scheduling', size: 20, y: 700 },
            { text: '2.1 Fair Sharing', size: 14, y: 650 },
            {
              text: 'Weighted fair queueing balances latency-sensitive and batch tenants.',
              size: 11,
              y: 620,
            },
            { text: '3', size: 9, y: 36 },
          ],
        },
      ],
    });

    const draft = await parsePdfTextbook(pdfBytes, { fileName: 'queueing.pdf' });
    expect(draft.title).toBe('Practical Queueing');
    expect(draft.author).toBe('Alan Turing');
    expect(draft.sourceKind).toBe('pdf');
    expect(draft.chapters.map((ch) => [ch.number, ch.title])).toEqual([
      [1, 'Foundations'],
      [2, 'Scheduling'],
    ]);
    expect(draft.chapters[0]!.sections.map((s) => [s.number, s.title])).toEqual([
      ['1.1', 'Little Law Basics'],
      ['1.2', 'Backpressure Signals'],
    ]);
    expect(draft.chapters[1]!.sections.map((s) => [s.number, s.title])).toEqual([
      ['2.1', 'Fair Sharing'],
    ]);
    expect(draft.chapters[0]!.sections[0]!.intro).toContain('Queueing theory');
    expect(draft.chapters[0]!.sections[0]!.intro).not.toMatch(/\n1$/);
    expect(draft.warnings).toHaveLength(0);
  });

  it('falls back to automatic chunking with a warning when no headings or outline exist', async () => {
    const pdfBytes = buildMinimalPdf({
      pages: [
        {
          lines: [
            {
              text: 'This unstructured document has plain sentences without any section headings or outline.',
              size: 11,
              y: 700,
            },
            {
              text: 'Every line uses the same body font size across the entire page so fallback runs.',
              size: 11,
              y: 682,
            },
          ],
        },
      ],
    });

    const draft = await parsePdfTextbook(pdfBytes, { fileName: 'plain-notes.pdf' });
    expect(draft.title).toBe('Plain Notes');
    expect(draft.chapters).toHaveLength(1);
    expect(draft.chapters[0]!.sections[0]!.number).toBe('1.1');
    expect(draft.warnings.length).toBeGreaterThan(0);
  });

  it('throws a descriptive error for empty / scanned PDFs with no extractable text', async () => {
    const emptyPdf = buildMinimalPdf({
      pages: [{ lines: [] }],
    });
    await expect(parsePdfTextbook(emptyPdf, { fileName: 'scan.pdf' })).rejects.toThrow(
      'This PDF appears to contain scanned images with no extractable text.',
    );
  });
});

// Real 1x1 transparent PNG image
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function buildSampleEpub(options?: {
  useEpub3CoverProperty?: boolean;
  includeGlossary?: boolean;
}): Uint8Array {
  const useProp = options?.useEpub3CoverProperty ?? false;
  const includeGlossary = options?.includeGlossary ?? true;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Designing &amp; Serving Models</dc:title>
    <dc:creator>Martin &lt;Kleppmann&gt;</dc:creator>
    <dc:description>A practical guide to <em>reliable</em> inference systems.</dc:description>
    ${useProp ? '' : '<meta content="cover-img" name="cover"/>'}
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="cover.png" media-type="image/png"${useProp ? ' properties="cover-image"' : ''}/>
    <item id="cover-page" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch01" href="ch01.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch02" href="ch02.xhtml" media-type="application/xhtml+xml"/>
    ${includeGlossary ? '<item id="glossary" href="glossary.xhtml" media-type="application/xhtml+xml"/>' : ''}
  </manifest>
  <spine toc="ncx">
    <itemref idref="cover-page"/>
    <itemref idref="ch01"/>
    <itemref idref="ch02"/>
    ${includeGlossary ? '<itemref idref="glossary"/>' : ''}
  </spine>
</package>`;

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np-1" playOrder="1">
      <navLabel><text>Chapter 1: Foundations</text></navLabel>
      <content src="ch01.xhtml"/>
      <navPoint id="np-1a" playOrder="2">
        <navLabel><text>1.1 Request Batching</text></navLabel>
        <content src="ch01.xhtml#batching"/>
      </navPoint>
    </navPoint>
    <navPoint id="np-2" playOrder="3">
      <navLabel><text>Chapter 2: Scaling</text></navLabel>
      <content src="ch02.xhtml"/>
    </navPoint>
    <navPoint id="np-3" playOrder="4">
      <navLabel><text>Glossary</text></navLabel>
      <content src="glossary.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`;

  const coverXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Cover</title></head>
<body><p>Cover Page</p><img src="cover.png" alt="cover"/></body></html>`;

  const ch01Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter 1</title><style>.x{color:red}</style></head>
<body>
  <!-- comment -->
  <h1>Chapter 1: Foundations</h1>
  <p>This chapter introduces <strong>throughput</strong> and <em>tail latency</em>&mdash;the twin pillars.</p>
  <h2>1.1 Request Batching</h2>
  <p>Use <strong>KV cache</strong> reuse with <code>paged attention</code>&#39;s allocator.</p>
  <blockquote><p>Measure P99 before tuning average latency.</p></blockquote>
  <ul><li>Lower idle GPU cycles</li><li>Higher tokens per second</li></ul>
  <pre><code class="language-python">def batch(reqs):
    # keep hash comment inside code fence
    return list(reqs)</code></pre>
  <h3>1.1.1 Static Batching</h3>
  <p>Static batching waits for a fixed queue window before launching the GPU kernel.</p>
  <h3>1.1.2 Continuous Batching</h3>
  <p>Continuous batching inserts new sequences on every decoding iteration.</p>
  <h2>1.2 Memory Budgets</h2>
  <p>Capacity planning bounds memory fragmentation across concurrent tenants.</p>
</body></html>`;

  const ch02Xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter 2</title></head>
<body>
  <h1>Chapter 2: Scaling</h1>
  <h2>2.1 Replica Routing</h2>
  <p>Route each request to a warm <strong>replica</strong> with prefix affinity.</p>
  <table>
    <tr><th>Metric</th><th>Target</th></tr>
    <tr><td>TTFT</td><td>&lt; 200ms</td></tr>
  </table>
</body></html>`;

  const glossaryXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Glossary</title></head>
<body>
  <h1>Glossary</h1>
  <dl>
    <dt>KV cache</dt>
    <dd>Stored attention key and value tensors from prior generated tokens.</dd>
    <dt>Replica</dt>
    <dd>An independent model serving process running behind the load balancer.</dd>
  </dl>
</body></html>`;

  const entries: Record<string, Uint8Array> = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(containerXml),
    'OEBPS/content.opf': strToU8(contentOpf),
    'OEBPS/toc.ncx': strToU8(tocNcx),
    'OEBPS/cover.png': new Uint8Array(TINY_PNG),
    'OEBPS/cover.xhtml': strToU8(coverXhtml),
    'OEBPS/ch01.xhtml': strToU8(ch01Xhtml),
    'OEBPS/ch02.xhtml': strToU8(ch02Xhtml),
  };
  if (includeGlossary) {
    entries['OEBPS/glossary.xhtml'] = strToU8(glossaryXhtml);
  }
  return zipSync(entries);
}

describe('parseEpubTextbook', () => {
  it('parses metadata, cover image, chapters, sections, subsections, and glossary from a valid EPUB', () => {
    const epubBytes = buildSampleEpub({ useEpub3CoverProperty: false, includeGlossary: true });
    const draft = parseEpubTextbook(epubBytes, { fileName: 'serving-models.epub' });

    const validated = parsedBookDraftSchema.parse(draft);
    expect(validated.sourceKind).toBe('epub');
    expect(validated.title).toBe('Designing & Serving Models');
    expect(validated.author).toBe('Martin <Kleppmann>');
    expect(validated.description).toContain('reliable inference systems');
    expect(validated.coverDataUrl).toMatch(/^data:image\/png;base64,/);

    // Cover boilerplate was skipped; chapters match TOC titles cleanly
    expect(validated.chapters.map((ch) => [ch.number, ch.title])).toEqual([
      [1, 'Foundations'],
      [2, 'Scaling'],
    ]);
    expect(validated.chapters[0]!.sections.map((s) => [s.number, s.title])).toEqual([
      ['1.1', 'Request Batching'],
      ['1.2', 'Memory Budgets'],
    ]);
    expect(
      validated.chapters[0]!.sections[0]!.subsections.map((sub) => [sub.number, sub.title]),
    ).toEqual([
      ['1.1.1', 'Static Batching'],
      ['1.1.2', 'Continuous Batching'],
    ]);

    const sec11Intro = validated.chapters[0]!.sections[0]!.intro;
    expect(sec11Intro).toContain('**KV cache**');
    expect(sec11Intro).toContain('`paged attention`');
    expect(sec11Intro).toContain('> Measure P99');
    expect(sec11Intro).toContain('- Lower idle GPU cycles');
    expect(sec11Intro).toContain('```python');
    expect(sec11Intro).toContain('# keep hash comment inside code fence');
    expect(validated.chapters[0]!.sections[0]!.boldTerms).toContain('KV cache');

    const sec21Intro = validated.chapters[1]!.sections[0]!.intro;
    expect(sec21Intro).toContain('| Metric | Target |');
    expect(sec21Intro).toContain('< 200ms');

    expect(validated.glossary).toEqual([
      {
        term: 'KV cache',
        slug: 'kv-cache',
        definition: 'Stored attention key and value tensors from prior generated tokens.',
        sectionNumber: '1.1',
      },
      {
        term: 'Replica',
        slug: 'replica',
        definition: 'An independent model serving process running behind the load balancer.',
        sectionNumber: '2.1',
      },
    ]);
  });

  it('extracts cover images via EPUB3 cover-image property', () => {
    const epubBytes = buildSampleEpub({ useEpub3CoverProperty: true, includeGlossary: false });
    const draft = parseEpubTextbook(epubBytes);
    expect(draft.coverDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('throws a descriptive error for corrupt / non-ZIP bytes', () => {
    const bad = new Uint8Array(Buffer.from('not an epub archive at all'));
    expect(() => parseEpubTextbook(bad)).toThrow('This file is not a valid EPUB archive.');
  });
});

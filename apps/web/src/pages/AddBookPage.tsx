import {
  BOOK_ACCENTS,
  TEXTBOOK_UPLOAD_MAX_BYTES,
  type BookAccent,
  type ParsedBookDraft,
} from '@forward-pass/shared';
import { useId, useRef, useState, type CSSProperties, type DragEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { ApiRequestError } from '../api/client';
import { BOOK_ACCENT_THEMES, bookMonogram, SOURCE_BADGE_LABELS } from '../features/library/accent';
import {
  useCreateBook,
  useParseEpub,
  useParseMarkdown,
  useParsePdf,
} from '../features/library/api';
import { useActiveBook } from '../features/library/bookContext';
import { plural } from '../features/progress/format';
import { PageHeader } from '../shell/PageHeader';
import {
  BookIcon,
  Button,
  Card,
  CheckIcon,
  Eyebrow,
  FileTextIcon,
  Input,
  LayersIcon,
  Textarea,
  TrashIcon,
  UploadIcon,
} from '../ui';
import styles from './AddBookPage.module.css';

type SourceMode = 'epub' | 'pdf' | 'markdown-files' | 'markdown-paste';

const MAX_MB = Math.round(TEXTBOOK_UPLOAD_MAX_BYTES / (1024 * 1024));

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AddBookPage() {
  const navigate = useNavigate();
  const { setActiveBook } = useActiveBook();
  const parsePdf = useParsePdf();
  const parseEpub = useParseEpub();
  const parseMarkdown = useParseMarkdown();
  const createBook = useCreateBook();

  const [step, setStep] = useState<1 | 2>(1);
  const [mode, setMode] = useState<SourceMode>('epub');
  const [dragActive, setDragActive] = useState(false);

  // Step 1 inputs
  const [epubFile, setEpubFile] = useState<File | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [mdFiles, setMdFiles] = useState<File[]>([]);
  const [mdTitle, setMdTitle] = useState('');
  const [mdAuthor, setMdAuthor] = useState('');
  const [mdPaste, setMdPaste] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Step 2 editable draft
  const [draft, setDraft] = useState<ParsedBookDraft | null>(null);
  const [excludedChapters, setExcludedChapters] = useState<Set<number>>(new Set());

  const epubInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const mdInputRef = useRef<HTMLInputElement>(null);
  const epubInputId = useId();
  const fileInputId = useId();
  const mdInputId = useId();

  const isParsing = parseEpub.isPending || parsePdf.isPending || parseMarkdown.isPending;

  const openDraft = (parsed: ParsedBookDraft) => {
    setDraft(parsed);
    setExcludedChapters(new Set());
    setError(null);
    setStep(2);
  };

  const handleParseError = (caught: unknown) => {
    setError(
      caught instanceof ApiRequestError
        ? caught.message
        : 'Could not parse that file. Check the format and try again.',
    );
  };

  const handleEpubPick = (file: File | undefined) => {
    setError(null);
    if (!file) return;
    if (
      file.type &&
      file.type !== 'application/epub+zip' &&
      !file.name.toLowerCase().endsWith('.epub')
    ) {
      setError('Choose an EPUB file ending in .epub.');
      return;
    }
    if (file.size === 0) {
      setError('This EPUB file is empty.');
      return;
    }
    if (file.size > TEXTBOOK_UPLOAD_MAX_BYTES) {
      setError(`This EPUB is ${formatBytes(file.size)}. The limit is ${MAX_MB} MB.`);
      return;
    }
    setEpubFile(file);
  };

  const handlePdfPick = (file: File | undefined) => {
    setError(null);
    if (!file) return;
    if (file.type && file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('Choose a PDF file ending in .pdf.');
      return;
    }
    if (file.size === 0) {
      setError('This PDF file is empty.');
      return;
    }
    if (file.size > TEXTBOOK_UPLOAD_MAX_BYTES) {
      setError(`This PDF is ${formatBytes(file.size)}. The limit is ${MAX_MB} MB.`);
      return;
    }
    setPdfFile(file);
  };

  const handleMdPick = (list: FileList | null) => {
    setError(null);
    if (!list || list.length === 0) return;
    const all = Array.from(list);
    const accepted = all.filter((file) => /\.(md|markdown|txt)$/i.test(file.name));
    if (accepted.length === 0) {
      setError('Choose Markdown or text files (.md, .markdown, .txt).');
      return;
    }
    if (accepted.length < all.length) {
      const skipped = all.length - accepted.length;
      setError(
        `Ignored ${plural(skipped, 'unsupported file')}. Only .md, .markdown, and .txt files were added.`,
      );
    }
    setMdFiles((prev) => {
      const seen = new Set(prev.map((item) => item.name));
      return [...prev, ...accepted.filter((item) => !seen.has(item.name))];
    });
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (mode === 'epub') handleEpubPick(event.dataTransfer.files[0]);
    else if (mode === 'pdf') handlePdfPick(event.dataTransfer.files[0]);
    else if (mode === 'markdown-files') handleMdPick(event.dataTransfer.files);
  };

  const submitStep1 = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (mode === 'epub') {
      if (!epubFile) {
        setError('Choose an EPUB file first.');
        return;
      }
      try {
        const parsed = await parseEpub.mutateAsync(epubFile);
        openDraft(parsed);
      } catch (caught) {
        handleParseError(caught);
      }
      return;
    }

    if (mode === 'pdf') {
      if (!pdfFile) {
        setError('Choose a PDF file first.');
        return;
      }
      try {
        const parsed = await parsePdf.mutateAsync(pdfFile);
        openDraft(parsed);
      } catch (caught) {
        handleParseError(caught);
      }
      return;
    }

    if (mode === 'markdown-files') {
      if (mdFiles.length === 0) {
        setError('Add at least one Markdown file.');
        return;
      }
      try {
        const files = await Promise.all(
          mdFiles.map(async (file) => ({
            name: file.name,
            content: await file.text(),
          })),
        );
        const parsed = await parseMarkdown.mutateAsync({
          files,
          title: mdTitle.trim() || undefined,
          author: mdAuthor.trim() || undefined,
        });
        openDraft(parsed);
      } catch (caught) {
        handleParseError(caught);
      }
      return;
    }

    const content = mdPaste.trim();
    if (!content) {
      setError('Paste some Markdown content first.');
      return;
    }
    try {
      const parsed = await parseMarkdown.mutateAsync({
        files: [
          {
            name: `${(mdTitle.trim() || 'textbook').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`,
            content,
          },
        ],
        title: mdTitle.trim() || undefined,
        author: mdAuthor.trim() || undefined,
      });
      openDraft(parsed);
    } catch (caught) {
      handleParseError(caught);
    }
  };

  const includedChapters = draft
    ? draft.chapters.filter((_, index) => !excludedChapters.has(index))
    : [];

  const toggleChapter = (index: number) => {
    setExcludedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else if (draft && draft.chapters.length - next.size > 1) {
        next.add(index);
      }
      return next;
    });
  };

  const renameChapter = (index: number, title: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        chapters: prev.chapters.map((chapter, idx) =>
          idx === index ? { ...chapter, title } : chapter,
        ),
      };
    });
  };

  const submitStep2 = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setError(null);

    if (!draft.title.trim()) {
      setError('Enter a book title.');
      return;
    }
    if (includedChapters.length === 0) {
      setError('Keep at least one chapter to import.');
      return;
    }
    const cleanChapters = includedChapters.map((chapter) => ({
      ...chapter,
      title: chapter.title.trim() || `Chapter ${chapter.number}`,
    }));

    try {
      const created = await createBook.mutateAsync({
        ...draft,
        title: draft.title.trim(),
        author: draft.author.trim(),
        subtitle: draft.subtitle.trim(),
        description: draft.description.trim(),
        chapters: cleanChapters,
      });
      setActiveBook(created.id, { touchOpened: false });
      void navigate('/book');
    } catch (caught) {
      setError(
        caught instanceof ApiRequestError
          ? caught.message
          : 'Could not add this textbook to your library.',
      );
    }
  };

  const previewAccent = BOOK_ACCENT_THEMES[draft?.accent ?? 'emerald'];
  const previewStyle = {
    '--tile-bg': previewAccent.tileBg,
    '--tile-border': previewAccent.tileBorder,
    '--tile-ink': previewAccent.inkText,
    '--preview-glow': previewAccent.glowA,
  } as CSSProperties;

  const totalSections = includedChapters.reduce((sum, ch) => sum + ch.sections.length, 0);

  return (
    <div className={styles.page}>
      <PageHeader
        eyebrow={step === 1 ? 'Add textbook · Step 1 of 2' : 'Add textbook · Step 2 of 2'}
        title={step === 1 ? 'Import a textbook' : 'Review outline and style'}
        description={
          step === 1
            ? 'Upload an EPUB, PDF, or Markdown book. We extract chapters, sections, cover art, and glossary terms before adding it to your library.'
            : 'Edit titles, drop chapters you do not need, and pick an accent for the library shelf.'
        }
      />

      {step === 1 ? (
        <form onSubmit={submitStep1} className={styles.wizardForm}>
          <div role="tablist" aria-label="Import source format" className={styles.modeTabs}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'epub'}
              className={[styles.modeTab, mode === 'epub' ? styles.modeTabActive : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                setMode('epub');
                setError(null);
              }}
            >
              <BookIcon size={18} />
              <span>Upload EPUB</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'pdf'}
              className={[styles.modeTab, mode === 'pdf' ? styles.modeTabActive : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                setMode('pdf');
                setError(null);
              }}
            >
              <UploadIcon size={18} />
              <span>Upload PDF</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'markdown-files'}
              className={[styles.modeTab, mode === 'markdown-files' ? styles.modeTabActive : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                setMode('markdown-files');
                setError(null);
              }}
            >
              <LayersIcon size={18} />
              <span>Upload Markdown</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'markdown-paste'}
              className={[styles.modeTab, mode === 'markdown-paste' ? styles.modeTabActive : '']
                .filter(Boolean)
                .join(' ')}
              onClick={() => {
                setMode('markdown-paste');
                setError(null);
              }}
            >
              <FileTextIcon size={18} />
              <span>Paste Markdown</span>
            </button>
          </div>

          <Card padding="lg" className={styles.sourceCard}>
            {mode === 'epub' ? (
              <div className={styles.sourceBody}>
                <div
                  className={[styles.dropzone, dragActive ? styles.dropzoneActive : '']
                    .filter(Boolean)
                    .join(' ')}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setDragActive(false);
                  }}
                  onDrop={handleDrop}
                >
                  <BookIcon size={28} className={styles.dropIcon} />
                  <div className={styles.dropText}>
                    <label htmlFor={epubInputId} className={styles.fileLabel}>
                      Choose an EPUB file
                    </label>
                    <span> or drag it here (up to {MAX_MB} MB · cover art auto-extracted)</span>
                  </div>
                  <input
                    ref={epubInputRef}
                    id={epubInputId}
                    type="file"
                    accept=".epub,application/epub+zip"
                    className={styles.hiddenFileInput}
                    onChange={(event) => {
                      handleEpubPick(event.target.files?.[0]);
                      event.target.value = '';
                    }}
                  />
                  {epubFile ? (
                    <p className={styles.selectedFile}>
                      <strong>{epubFile.name}</strong> · {formatBytes(epubFile.size)}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            {mode === 'pdf' ? (
              <div className={styles.sourceBody}>
                <div
                  className={[styles.dropzone, dragActive ? styles.dropzoneActive : '']
                    .filter(Boolean)
                    .join(' ')}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setDragActive(false);
                  }}
                  onDrop={handleDrop}
                >
                  <UploadIcon size={28} className={styles.dropIcon} />
                  <div className={styles.dropText}>
                    <label htmlFor={fileInputId} className={styles.fileLabel}>
                      Choose a PDF file
                    </label>
                    <span> or drag it here (up to {MAX_MB} MB)</span>
                  </div>
                  <input
                    ref={pdfInputRef}
                    id={fileInputId}
                    type="file"
                    accept=".pdf,application/pdf"
                    className={styles.hiddenFileInput}
                    onChange={(event) => {
                      handlePdfPick(event.target.files?.[0]);
                      event.target.value = '';
                    }}
                  />
                  {pdfFile ? (
                    <p className={styles.selectedFile}>
                      <strong>{pdfFile.name}</strong> · {formatBytes(pdfFile.size)}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}

            {mode === 'markdown-files' ? (
              <div className={styles.sourceBody}>
                <div
                  className={[styles.dropzone, dragActive ? styles.dropzoneActive : '']
                    .filter(Boolean)
                    .join(' ')}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setDragActive(false);
                  }}
                  onDrop={handleDrop}
                >
                  <LayersIcon size={28} className={styles.dropIcon} />
                  <div className={styles.dropText}>
                    <label htmlFor={mdInputId} className={styles.fileLabel}>
                      Choose Markdown files
                    </label>
                    <span> (.md, .markdown, .txt) or drag them here</span>
                  </div>
                  <input
                    ref={mdInputRef}
                    id={mdInputId}
                    type="file"
                    multiple
                    accept=".md,.markdown,.txt,text/markdown,text/plain"
                    className={styles.hiddenFileInput}
                    onChange={(event) => {
                      handleMdPick(event.target.files);
                      event.target.value = '';
                    }}
                  />
                </div>

                {mdFiles.length > 0 ? (
                  <ul className={styles.fileList} aria-label="Selected Markdown files">
                    {mdFiles.map((file) => (
                      <li key={file.name} className={styles.fileItem}>
                        <span>
                          <strong>{file.name}</strong> · {formatBytes(file.size)}
                        </span>
                        <button
                          type="button"
                          className={styles.removeFile}
                          onClick={() =>
                            setMdFiles((prev) => prev.filter((item) => item.name !== file.name))
                          }
                          aria-label={`Remove ${file.name}`}
                        >
                          <TrashIcon size={16} />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}

                <div className={styles.metaGrid}>
                  <Input
                    label="Title (optional)"
                    value={mdTitle}
                    onChange={(event) => setMdTitle(event.target.value)}
                    placeholder="Inferred from headings if left blank"
                  />
                  <Input
                    label="Author (optional)"
                    value={mdAuthor}
                    onChange={(event) => setMdAuthor(event.target.value)}
                    placeholder="Author name"
                  />
                </div>
              </div>
            ) : null}

            {mode === 'markdown-paste' ? (
              <div className={styles.sourceBody}>
                <div className={styles.metaGrid}>
                  <Input
                    label="Title (optional)"
                    value={mdTitle}
                    onChange={(event) => setMdTitle(event.target.value)}
                    placeholder="Systems Performance Notes"
                  />
                  <Input
                    label="Author (optional)"
                    value={mdAuthor}
                    onChange={(event) => setMdAuthor(event.target.value)}
                    placeholder="Author name"
                  />
                </div>
                <Textarea
                  label="Markdown content"
                  rows={12}
                  value={mdPaste}
                  onChange={(event) => setMdPaste(event.target.value)}
                  placeholder={
                    '# Chapter 1: Fundamentals\n\n## 1.1 Latency and Throughput\nWrite or paste your textbook content here.'
                  }
                  className={styles.markdownInput}
                />
              </div>
            ) : null}

            {isParsing ? (
              <p role="status" className={styles.status}>
                Extracting chapters and sections…
              </p>
            ) : null}
            {error ? (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            ) : null}

            <div className={styles.formActions}>
              <Button type="submit" arrow disabled={isParsing}>
                {isParsing
                  ? 'Extracting…'
                  : mode === 'epub'
                    ? 'Parse EPUB'
                    : mode === 'pdf'
                      ? 'Parse PDF'
                      : 'Extract outline'}
              </Button>
            </div>
          </Card>
        </form>
      ) : draft ? (
        <form onSubmit={submitStep2} className={styles.reviewLayout}>
          <div className={styles.reviewLeft}>
            <Card padding="lg" className={styles.panel}>
              <Eyebrow>Shelf preview</Eyebrow>
              <div className={styles.previewStage} data-surface="dark" style={previewStyle}>
                <div className={styles.previewTile}>
                  {draft.coverDataUrl ? (
                    <img src={draft.coverDataUrl} alt="" className={styles.previewCoverImg} />
                  ) : (
                    <>
                      <span className={styles.previewBadge}>
                        {SOURCE_BADGE_LABELS[draft.sourceKind]}
                      </span>
                      <span className={styles.previewMonogram}>
                        {bookMonogram(draft.title || 'Book')}
                      </span>
                      <span className={styles.previewChapters}>
                        {plural(includedChapters.length, 'ch')}
                      </span>
                    </>
                  )}
                  <span className={styles.previewProgress} aria-hidden="true" />
                </div>
                <div className={styles.previewMeta}>
                  <p className={styles.previewTitle}>{draft.title || 'Untitled textbook'}</p>
                  <p className={styles.previewSub}>
                    {plural(includedChapters.length, 'chapter')} ·{' '}
                    {plural(totalSections, 'section')}
                  </p>
                </div>
              </div>

              <fieldset className={styles.accentFieldset}>
                <legend className={styles.accentLegend}>Accent color</legend>
                <div role="radiogroup" aria-label="Accent color" className={styles.swatches}>
                  {BOOK_ACCENTS.map((accentId: BookAccent) => {
                    const theme = BOOK_ACCENT_THEMES[accentId];
                    const selected = draft.accent === accentId;
                    return (
                      <button
                        key={accentId}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={theme.label}
                        className={[styles.swatch, selected ? styles.swatchSelected : '']
                          .filter(Boolean)
                          .join(' ')}
                        style={{ backgroundColor: theme.swatch }}
                        onClick={() =>
                          setDraft((prev) => (prev ? { ...prev, accent: accentId } : prev))
                        }
                      >
                        {selected ? <CheckIcon size={16} /> : null}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            </Card>

            <Card padding="lg" className={styles.panel}>
              <Eyebrow>Book details</Eyebrow>
              <Input
                label="Title"
                required
                value={draft.title}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, title: event.target.value } : prev))
                }
              />
              <Input
                label="Author"
                value={draft.author}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, author: event.target.value } : prev))
                }
              />
              <Input
                label="Subtitle"
                value={draft.subtitle}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, subtitle: event.target.value } : prev))
                }
              />
              <Textarea
                label="Description"
                rows={3}
                value={draft.description}
                onChange={(event) =>
                  setDraft((prev) => (prev ? { ...prev, description: event.target.value } : prev))
                }
              />
            </Card>
          </div>

          <div className={styles.reviewRight}>
            <Card padding="lg" className={styles.panel}>
              <div className={styles.outlineHead}>
                <div>
                  <Eyebrow>Extracted outline</Eyebrow>
                  <h2 className={styles.outlineTitle}>
                    {plural(includedChapters.length, 'chapter')} ·{' '}
                    {plural(totalSections, 'section')}
                  </h2>
                </div>
                <span className={styles.glossaryBadge}>
                  {plural(draft.glossary.length, 'glossary term')}
                </span>
              </div>

              {draft.warnings.length > 0 ? (
                <div role="note" className={styles.warningsBox}>
                  <p className={styles.warningsTitle}>Parser notes</p>
                  <ul className={styles.warningsList}>
                    {draft.warnings.map((warning, index) => (
                      <li key={index}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <ol className={styles.chapterList}>
                {draft.chapters.map((chapter, index) => {
                  const excluded = excludedChapters.has(index);
                  const onlyRemaining = !excluded && includedChapters.length <= 1;
                  return (
                    <li
                      key={`${chapter.slug}-${index}`}
                      className={[styles.chapterCard, excluded ? styles.chapterExcluded : '']
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <div className={styles.chapterHeader}>
                        <span className={styles.chapterNum}>Ch {chapter.number}</span>
                        <input
                          type="text"
                          value={chapter.title}
                          disabled={excluded}
                          aria-label={`Chapter ${chapter.number} title`}
                          className={styles.chapterTitleInput}
                          onChange={(event) => renameChapter(index, event.target.value)}
                        />
                        <button
                          type="button"
                          className={styles.chapterToggle}
                          disabled={onlyRemaining}
                          onClick={() => toggleChapter(index)}
                        >
                          {excluded ? 'Restore' : 'Remove'}
                        </button>
                      </div>

                      {!excluded && chapter.sections.length > 0 ? (
                        <ul className={styles.sectionList}>
                          {chapter.sections.map((section) => (
                            <li key={section.number} className={styles.sectionRow}>
                              <span className={styles.sectionTitle}>
                                {section.number} {section.title}
                              </span>
                              <span className={styles.sectionMeta}>
                                {section.wordCount.toLocaleString()} words ·{' '}
                                {section.readingMinutes} min
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ol>

              {error ? (
                <p role="alert" className={styles.error}>
                  {error}
                </p>
              ) : null}

              <div className={styles.reviewActions}>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={createBook.isPending}
                  onClick={() => {
                    setStep(1);
                    setError(null);
                  }}
                >
                  Back
                </Button>
                <Button type="submit" arrow disabled={createBook.isPending}>
                  {createBook.isPending ? 'Adding…' : 'Add to Library'}
                </Button>
              </div>
            </Card>
          </div>
        </form>
      ) : null}
    </div>
  );
}

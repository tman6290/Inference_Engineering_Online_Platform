import {
  SECTION_COUNT,
  type BookResponse,
  type GenerationJob,
  type ReadState,
} from '@forward-pass/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '../api/client';
import { ChapterPipeline } from '../features/book/ChapterPipeline';
import { BOOK_KEY, useBook } from '../features/lesson/api';
import { isJobActive, LIBRARY_KEY, useBookJobs, useGenerateContent } from '../features/library/api';
import { useActiveBook } from '../features/library/bookContext';
import { useHome } from '../features/progress/api';
import { plural } from '../features/progress/format';
import { PageHeader } from '../shell/PageHeader';
import {
  Button,
  ButtonLink,
  Card,
  Chip,
  CircleCheckIcon,
  CircleDotIcon,
  CircleIcon,
  Eyebrow,
  ProgressBar,
  SparklesIcon,
} from '../ui';
import styles from './BookPage.module.css';

const stateIcon: Record<ReadState, typeof CircleIcon> = {
  read: CircleCheckIcon,
  reading: CircleDotIcon,
  unread: CircleIcon,
};
const stateWords: Record<ReadState, string> = {
  read: 'Read',
  reading: 'In progress',
  unread: 'Not started',
};
const confidenceWords = { shaky: 'Shaky', okay: 'Okay', solid: 'Solid' } as const;

function LessonRow({
  to,
  label,
  minutes,
  readState,
  confidence,
  score,
  hasDigest,
  hasCheckpoint,
}: {
  to: string;
  label: string;
  minutes?: number;
  readState: ReadState;
  confidence?: keyof typeof confidenceWords | null;
  score?: number | null;
  hasDigest?: boolean;
  hasCheckpoint?: boolean;
}) {
  const Icon = stateIcon[readState];
  const showGamified = hasDigest === true && hasCheckpoint === true;
  const showTextOnly = hasDigest === false || hasCheckpoint === false;

  return (
    <li>
      <Link to={to} className={[styles.row, styles[readState]].join(' ')}>
        <Icon size={18} className={styles.icon} />
        <span className={styles.rowMain}>
          <span className={styles.rowTitle}>{label}</span>
          {showGamified ? <Chip status="done">Gamified</Chip> : null}
          {showTextOnly ? <Chip status="queued">Text only</Chip> : null}
        </span>
        <span className={styles.rowMeta}>
          <span className="visually-hidden">Status: </span>
          {stateWords[readState]}
          {confidence ? ` · ${confidenceWords[confidence]}` : ''}
          {minutes ? ` · ${minutes} min` : ''}
          {score === undefined
            ? ''
            : ` · checkpoint ${score === null ? '—' : `${Math.round(score * 100)}%`}`}
        </span>
      </Link>
    </li>
  );
}

function ChapterGamifyControl({
  bookId,
  chapterNumber,
  llmConfigured,
  activeJob,
  failedJob,
}: {
  bookId: string;
  chapterNumber: number;
  llmConfigured: boolean;
  activeJob: GenerationJob | null;
  failedJob: GenerationJob | null;
}) {
  const generate = useGenerateContent(bookId);
  const [error, setError] = useState<string | null>(null);

  if (activeJob) {
    return (
      <span className={styles.jobStatus} role="status">
        <SparklesIcon size={15} />
        <span>
          {activeJob.status === 'queued'
            ? 'Queued…'
            : `Compiling ${activeJob.completedCount} of ${activeJob.totalCount} sections…`}
        </span>
      </span>
    );
  }

  if (!llmConfigured) {
    return (
      <span className={styles.llmHint}>
        Add an LLM API key on the server to generate study notes and checkpoints.
      </span>
    );
  }

  const displayError = error ?? failedJob?.error ?? null;

  return (
    <div className={styles.gamifyWrap}>
      <Button
        variant="secondary"
        className={styles.gamifyButton}
        disabled={generate.isPending}
        onClick={() => {
          setError(null);
          generate.mutate(
            { scope: 'chapter', targetId: String(chapterNumber) },
            {
              onError: (caught) =>
                setError(
                  caught instanceof ApiRequestError
                    ? caught.message
                    : 'Could not start chapter generation.',
                ),
            },
          );
        }}
      >
        <SparklesIcon size={15} />
        <span>{generate.isPending ? 'Starting…' : 'Gamify chapter'}</span>
      </Button>
      {displayError ? (
        <span role="alert" className={styles.gamifyError}>
          {displayError}
        </span>
      ) : null}
    </div>
  );
}

function ContinueBanner({ bookId, decoded }: { bookId: string; decoded: number }) {
  const home = useHome(bookId);
  const data = home.data?.continue;

  if (home.isPending || home.isError || !home.data) return null;

  if (!data) {
    if (decoded === 0) return null;
    return (
      <Card
        as="section"
        variant="dark"
        padding="lg"
        className={styles.continueBanner}
        aria-labelledby="book-continue-title"
      >
        <div className={styles.continueBody}>
          <Eyebrow tone="accent">Continue reading</Eyebrow>
          <h2 id="book-continue-title" className={styles.continueTitle}>
            Every section read.
          </h2>
          <p className={styles.continueText}>Keep concepts sharp with the recall queue.</p>
        </div>
        <div className={styles.continueActions}>
          <ButtonLink to="/progress" variant="onDark" arrow>
            Open Progress
          </ButtonLink>
        </div>
      </Card>
    );
  }

  const where = [
    data.chapter ? `Chapter ${data.chapter.number} · ${data.chapter.title}` : null,
    data.position ? `Section ${data.position.index} of ${data.position.of}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const resumeLabel = data.number
    ? `${data.maxScrollPct > 0 ? 'Resume' : 'Start'} ${data.number}`
    : data.maxScrollPct > 0
      ? 'Resume reading'
      : 'Start reading';

  return (
    <Card
      as="section"
      variant="dark"
      padding="lg"
      className={styles.continueBanner}
      aria-labelledby="book-continue-title"
    >
      <div className={styles.continueBody}>
        <Eyebrow tone="accent">Continue reading</Eyebrow>
        {where ? <p className={styles.continueWhere}>{where}</p> : null}
        <h2 id="book-continue-title" className={styles.continueTitle}>
          {data.number ? `${data.number} ` : ''}
          {data.title}
        </h2>
        <p className={styles.continueText}>
          {data.maxScrollPct > 0
            ? `${data.maxScrollPct}% through · about ${data.minutesLeft} min left.`
            : `About ${data.minutesLeft} min of reading.`}
        </p>
        <ProgressBar
          value={data.maxScrollPct}
          label="Section progress"
          valueText={`${data.maxScrollPct}% · ~${data.minutesLeft} min left`}
          className={styles.continueBar}
        />
      </div>
      <div className={styles.continueActions}>
        <ButtonLink to={`/book/${data.lessonId}`} variant="onDark" arrow>
          {resumeLabel}
        </ButtonLink>
        {data.hasCheckpoint ? (
          <ButtonLink
            to={`/checkpoint/${data.lessonId}`}
            variant="ghost"
            className={styles.bannerGhost}
          >
            Open checkpoint
          </ButtonLink>
        ) : null}
      </div>
    </Card>
  );
}

function Contents({ book, bookId }: { book: BookResponse; bookId: string }) {
  const queryClient = useQueryClient();
  const chapterZero = book.chapters.find((chapter) => chapter.number === 0);
  const numbered = book.chapters.filter((chapter) => chapter.number > 0);
  const llmConfigured = book.llmConfigured ?? true;

  const jobsQuery = useBookJobs(bookId, Boolean(book.book));
  const jobs = useMemo(() => jobsQuery.data?.jobs ?? [], [jobsQuery.data?.jobs]);
  const activeBookRef = useRef<string>(bookId);
  const hadActiveJobRef = useRef(false);

  useEffect(() => {
    if (activeBookRef.current !== bookId) {
      activeBookRef.current = bookId;
      hadActiveJobRef.current = false;
    }
    const hasActive = jobs.some((job) => isJobActive(job));
    if (hadActiveJobRef.current && !hasActive) {
      void queryClient.invalidateQueries({ queryKey: BOOK_KEY });
      void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
      void queryClient.invalidateQueries({ queryKey: ['checkpoints'] });
      void queryClient.invalidateQueries({ queryKey: ['home'] });
    }
    hadActiveJobRef.current = hasActive;
  }, [bookId, jobs, queryClient]);

  const activeJobForChapter = (chapterNumber: number): GenerationJob | null =>
    jobs.find(
      (job) =>
        job.scope === 'chapter' && job.targetId === String(chapterNumber) && isJobActive(job),
    ) ?? null;

  const failedJobForChapter = (chapterNumber: number): GenerationJob | null => {
    const latest = jobs.find(
      (job) => job.scope === 'chapter' && job.targetId === String(chapterNumber),
    );
    return latest?.status === 'failed' ? latest : null;
  };

  return (
    <>
      <ContinueBanner bookId={bookId} decoded={book.decoded} />
      <ChapterPipeline chapters={book.chapters} />

      {book.frontMatter.length > 0 || chapterZero ? (
        <section className={styles.part} aria-labelledby="start-here">
          <h2 id="start-here" className={styles.partTitle}>
            Start here
          </h2>
          <ul className={styles.rows}>
            {book.frontMatter.map((page) => (
              <LessonRow
                key={page.slug}
                to={`/book/${page.slug}`}
                label={page.title}
                readState={page.readState}
              />
            ))}
            {chapterZero ? (
              <LessonRow
                to="/book/0"
                label={`Chapter 0 · ${chapterZero.title}`}
                readState={chapterZero.readState}
              />
            ) : null}
          </ul>
        </section>
      ) : null}

      {numbered.map((chapter) => {
        const needsGamify = chapter.sections.some(
          (section) => section.hasDigest === false || section.hasCheckpoint === false,
        );
        const chapterJob = activeJobForChapter(chapter.number);
        return (
          <section
            key={chapter.number}
            className={styles.part}
            aria-labelledby={`chapter-${chapter.number}`}
          >
            <div className={styles.partHead}>
              <div className={styles.partHeadRow}>
                <h2 id={`chapter-${chapter.number}`} className={styles.partTitle}>
                  Chapter {chapter.number} · {chapter.title}
                </h2>
                {needsGamify || chapterJob ? (
                  <ChapterGamifyControl
                    bookId={bookId}
                    chapterNumber={chapter.number}
                    llmConfigured={llmConfigured}
                    activeJob={chapterJob}
                    failedJob={failedJobForChapter(chapter.number)}
                  />
                ) : null}
              </div>
              {chapter.summary ? <p className={styles.partSummary}>{chapter.summary}</p> : null}
            </div>
            <ul className={styles.rows}>
              {chapter.sections.map((section) => (
                <LessonRow
                  key={section.number}
                  to={`/book/${section.number}`}
                  label={`${section.number} ${section.title}`}
                  minutes={section.readingMinutes}
                  readState={section.readState}
                  confidence={section.confidence}
                  score={section.checkpointScore}
                  hasDigest={section.hasDigest}
                  hasCheckpoint={section.hasCheckpoint}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

export function BookPage() {
  const { activeBookId } = useActiveBook();
  const book = useBook();
  const data = book.data;
  const bookId = data?.book?.id ?? activeBookId;
  const sectionCount = data?.sectionCount ?? data?.book?.sectionCount ?? SECTION_COUNT;
  const chapterCount = data?.chapters.filter((chapter) => chapter.number > 0).length ?? 0;
  const bookTitle = data?.book?.title;

  const description = data
    ? data.book && !data.book.isDefault
      ? `${plural(chapterCount, 'chapter')}, ${plural(sectionCount, 'section')}. ${data.decoded} of ${sectionCount} sections decoded.`
      : `${plural(data.chapters.length, 'chapter')}, ${sectionCount} sections. ${data.decoded} of ${sectionCount} sections decoded.`
    : `Read in order; each chapter builds on the one before.`;

  return (
    <>
      <PageHeader
        eyebrow={bookTitle ?? 'The Book'}
        title="Table of contents"
        description={description}
      />
      {book.isPending ? (
        <p role="status">Loading the book…</p>
      ) : book.isError ? (
        <p role="alert">
          Could not load the book. Check that the API is running and the book has been ingested.
        </p>
      ) : book.data.chapters.length === 0 ? (
        <p>
          This book has no chapters yet. Upload a textbook from{' '}
          <Link to="/library/new">Add textbook</Link>.
        </p>
      ) : (
        <Contents book={book.data} bookId={bookId} />
      )}
    </>
  );
}

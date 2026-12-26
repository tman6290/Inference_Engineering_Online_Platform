import {
  DEFAULT_BOOK_ID,
  type LibraryBook,
  type LibraryResponse,
  type MeResponse,
} from '@forward-pass/shared';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiRequestError } from '../api/client';
import { useAuth } from '../auth/auth';
import {
  BOOK_ACCENT_THEMES,
  bookCoverUrl,
  bookMonogram,
  SOURCE_BADGE_LABELS,
  SOURCE_READABLE_LABELS,
} from '../features/library/accent';
import { useDeleteBook, useLibrary } from '../features/library/api';
import { useActiveBook } from '../features/library/bookContext';
import { duration, plural } from '../features/progress/format';
import { useOpenSearch } from '../features/search/search';
import {
  BoltIcon,
  Button,
  ButtonLink,
  ChevronRightIcon,
  Eyebrow,
  PlusIcon,
  ProgressBar,
  SearchIcon,
  SignOutIcon,
  TrashIcon,
} from '../ui';
import styles from './HomePage.module.css';

type FocusedTarget = 'welcome' | string;

function formatClock(now: Date): string {
  return now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function useLiveClock(): string {
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    const update = () => setClock(formatClock(new Date()));
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  return clock;
}

/** Crisp 2×2 PS5-inspired Welcome Hub emblem. */
function WelcomeEmblem() {
  return (
    <svg
      width={34}
      height={34}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="3.5" />
      <path d="M7 13.8 10.6 20H3.4Z" />
      <path d="m14.2 14.2 5.6 5.6M19.8 14.2l-5.6 5.6" />
    </svg>
  );
}

/** Minimal PS5 Game Library grid+plus icon for the final shelf slot. */
function LibraryPlusEmblem() {
  return (
    <svg
      width={30}
      height={30}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <path d="M17 13.5v7M13.5 17h7" />
    </svg>
  );
}

/** Minimal trophy-style icons for the Milestones widget. */
function BooksMilestoneIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.5 5.5A2 2 0 0 1 6.5 3.5H12v17H6.5a2 2 0 0 1-2-2z" />
      <path d="M19.5 5.5a2 2 0 0 0-2-2H12v17h5.5a2 2 0 0 0 2-2z" />
    </svg>
  );
}

function DecodedMilestoneIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="8.5" />
      <path d="m8.5 12.2 2.4 2.4L15.8 9.6" />
    </svg>
  );
}

function GamifiedMilestoneIcon() {
  return (
    <svg
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3.5 14.3 9l5.7.5-4.3 3.7 1.3 5.6L12 15.8l-5 3 1.3-5.6L4 9.5 9.7 9z" />
    </svg>
  );
}

function EditorialCover({ book, size = 'tile' }: { book: LibraryBook; size?: 'tile' | 'thumb' }) {
  const accent = BOOK_ACCENT_THEMES[book.accent];
  const badge = SOURCE_BADGE_LABELS[book.sourceKind];
  const style = {
    '--cover-bg': accent.tileBg,
    '--cover-ink': accent.inkText,
  } as CSSProperties;

  return (
    <span
      className={[styles.editorialCover, size === 'thumb' ? styles.editorialThumb : '']
        .filter(Boolean)
        .join(' ')}
      style={style}
      aria-hidden="true"
    >
      <span className={styles.editorialGrid} />
      {size === 'tile' ? <span className={styles.editorialBadge}>{badge}</span> : null}
      <span className={styles.editorialMonogram}>{bookMonogram(book.title)}</span>
      {size === 'tile' ? <span className={styles.editorialTitle}>{book.title}</span> : null}
    </span>
  );
}

function TopUtilityBar() {
  const { me, logout } = useAuth();
  const openSearch = useOpenSearch();
  const clock = useLiveClock();
  const [signingOut, setSigningOut] = useState(false);

  const onSignOut = async () => {
    setSigningOut(true);
    try {
      await logout();
    } catch {
      setSigningOut(false);
    }
  };

  return (
    <header className={styles.topBar}>
      <nav aria-label="Library navigation" className={styles.topNav}>
        <Link to="/" aria-current="page" className={styles.topTabActive}>
          Library
        </Link>
        <Link to="/library/new" className={styles.topTab}>
          Add Book
        </Link>
      </nav>

      <div className={styles.topRight}>
        <button
          type="button"
          className={styles.iconButton}
          onClick={openSearch}
          aria-label="Search library"
          aria-keyshortcuts="Control+K Meta+K"
          title="Search library (Ctrl+K)"
        >
          <SearchIcon size={20} />
        </button>

        <button
          type="button"
          className={styles.iconButton}
          onClick={onSignOut}
          disabled={signingOut}
          aria-label="Sign out"
          title="Sign out"
        >
          <SignOutIcon size={20} />
        </button>

        {me ? (
          <span
            className={[styles.userAvatar, styles[me.user.colour]].join(' ')}
            title={me.user.displayName}
            aria-label={me.user.displayName}
          >
            {me.user.initial}
          </span>
        ) : null}

        <time className={styles.clock} dateTime={clock} aria-label={`Local time ${clock}`}>
          {clock}
        </time>
      </div>
    </header>
  );
}

function ShelfBar({
  books,
  focused,
  pendingFocus,
  onPendingFocusHandled,
  onFocus,
  onOpenBook,
}: {
  books: LibraryBook[];
  focused: FocusedTarget;
  pendingFocus: FocusedTarget | null;
  onPendingFocusHandled: () => void;
  onFocus: (target: FocusedTarget) => void;
  onOpenBook: (book: LibraryBook) => void;
}) {
  const tileRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const order = useMemo<FocusedTarget[]>(
    () => ['welcome', ...books.map((book) => book.id)],
    [books],
  );

  useEffect(() => {
    if (!pendingFocus) return;
    const node = tileRefs.current.get(pendingFocus);
    if (node) {
      node.focus();
      onPendingFocusHandled();
    }
  }, [pendingFocus, order, onPendingFocusHandled]);

  const moveFocus = (nextIndex: number) => {
    const target = order[nextIndex];
    if (!target) return;
    onFocus(target);
    const node = tileRefs.current.get(target);
    if (node) {
      node.focus();
      if (typeof node.scrollIntoView === 'function') {
        const reduced =
          typeof window !== 'undefined' &&
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        node.scrollIntoView({
          block: 'nearest',
          inline: 'center',
          behavior: reduced ? 'auto' : 'smooth',
        });
      }
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      moveFocus((index + 1) % order.length);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      moveFocus((index - 1 + order.length) % order.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveFocus(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      moveFocus(order.length - 1);
    }
  };

  const isWelcomeFocused = focused === 'welcome';

  return (
    <div role="region" aria-label="Book library shelf" className={styles.shelfWrap}>
      <div className={styles.shelf}>
        <div className={styles.tileSlot}>
          <button
            ref={(node) => {
              if (node) tileRefs.current.set('welcome', node);
              else tileRefs.current.delete('welcome');
            }}
            type="button"
            aria-pressed={isWelcomeFocused}
            aria-label="Welcome"
            data-focused={isWelcomeFocused ? 'true' : 'false'}
            className={[
              styles.tile,
              styles.welcomeTile,
              isWelcomeFocused ? styles.tileSelected : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onMouseEnter={() => onFocus('welcome')}
            onFocus={() => onFocus('welcome')}
            onClick={() => onFocus('welcome')}
            onKeyDown={(event) => handleKeyDown(event, 0)}
          >
            <WelcomeEmblem />
          </button>
          <span
            className={[styles.tileLabel, isWelcomeFocused ? styles.tileLabelActive : '']
              .filter(Boolean)
              .join(' ')}
            aria-hidden="true"
          >
            Welcome
          </span>
        </div>

        {books.map((book, idx) => {
          const isFocused = focused === book.id;
          const coverUrl = bookCoverUrl(book);
          const accent = BOOK_ACCENT_THEMES[book.accent];
          const tileStyle = {
            '--tile-accent-border': accent.tileBorder,
          } as CSSProperties;

          return (
            <div key={book.id} className={styles.tileSlot}>
              <button
                ref={(node) => {
                  if (node) tileRefs.current.set(book.id, node);
                  else tileRefs.current.delete(book.id);
                }}
                type="button"
                aria-label={`Open ${book.title}`}
                data-focused={isFocused ? 'true' : 'false'}
                className={[styles.tile, isFocused ? styles.tileSelected : '']
                  .filter(Boolean)
                  .join(' ')}
                style={tileStyle}
                onMouseEnter={() => onFocus(book.id)}
                onFocus={() => onFocus(book.id)}
                onClick={() => onOpenBook(book)}
                onKeyDown={(event) => handleKeyDown(event, idx + 1)}
              >
                {coverUrl ? (
                  <img src={coverUrl} alt="" className={styles.tileCover} />
                ) : (
                  <EditorialCover book={book} size="tile" />
                )}
              </button>
              <span
                className={[styles.tileLabel, isFocused ? styles.tileLabelActive : '']
                  .filter(Boolean)
                  .join(' ')}
                aria-hidden="true"
              >
                {book.title}
              </span>
            </div>
          );
        })}

        <div className={styles.tileSlot}>
          <Link to="/library/new" className={styles.addTile} aria-label="Add textbook">
            <LibraryPlusEmblem />
          </Link>
          <span className={styles.tileLabel} aria-hidden="true">
            Add Book
          </span>
        </div>
      </div>
    </div>
  );
}

function UptimeRing({ percent }: { percent: number }) {
  const clamped = Math.min(100, Math.max(0, percent));
  const radius = 23;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className={styles.ringWrap} aria-hidden="true">
      <svg width={58} height={58} viewBox="0 0 58 58" className={styles.ringSvg}>
        <circle
          cx="29"
          cy="29"
          r={radius}
          fill="none"
          stroke="rgba(255, 255, 255, 0.14)"
          strokeWidth="4.5"
        />
        <circle
          cx="29"
          cy="29"
          r={radius}
          fill="none"
          stroke="var(--lime)"
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform="rotate(-90 29 29)"
        />
      </svg>
      <BoltIcon size={20} className={styles.ringIcon} />
    </div>
  );
}

function WelcomeHubStage({
  data,
  pod,
  currentUserId,
  onOpenBook,
}: {
  data: LibraryResponse;
  pod: MeResponse['pod'];
  currentUserId: string | undefined;
  onOpenBook: (book: LibraryBook) => void;
}) {
  const { stats, books } = data;
  const weekPct =
    stats.weekGoalMinutes > 0
      ? Math.min(100, Math.round((stats.weekMinutes / stats.weekGoalMinutes) * 100))
      : 0;

  const totalSections = books.reduce((sum, book) => sum + book.sectionCount, 0);
  const totalGamified = books.reduce((sum, book) => sum + book.gamifiedSectionCount, 0);
  const totalDecoded = stats.totalSectionsRead;
  const decodedPct = totalSections > 0 ? Math.min(100, (totalDecoded / totalSections) * 100) : 0;
  const gamifiedExtra = Math.max(0, totalGamified - totalDecoded);
  const gamifiedExtraPct =
    totalSections > 0 ? Math.min(100 - decodedPct, (gamifiedExtra / totalSections) * 100) : 0;

  const recentBook = useMemo(() => {
    if (books.length === 0) return null;
    return [...books].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt))[0] ?? null;
  }, [books]);

  const recentCoverUrl = recentBook ? bookCoverUrl(recentBook) : null;
  const milestoneTotal = stats.totalBooks + totalDecoded + totalGamified;

  return (
    <div className={styles.welcomeStage} key="welcome">
      <h1 className="visually-hidden">Welcome hub</h1>

      {/* Left Column: 3 stacked PS5-style status glass widgets */}
      <div className={styles.hubColLeft}>
        <section className={styles.glassWidget} aria-label="Study uptime">
          <div className={styles.uptimeRow}>
            <UptimeRing percent={weekPct} />
            <div className={styles.uptimeMeta}>
              <p className={styles.widgetValue}>{plural(stats.uptime, 'day')}</p>
              <p className={styles.widgetSub}>
                Study uptime streak · {duration(stats.weekMinutes)} this week
              </p>
            </div>
          </div>
        </section>

        <section className={styles.glassWidget} aria-label="Library overview">
          <div className={styles.widgetHead}>
            <h2 className={styles.widgetTitle}>Library</h2>
            <span className={styles.widgetCount}>{plural(stats.totalBooks, 'book')}</span>
          </div>
          <div
            className={styles.segmentTrack}
            role="img"
            aria-label={`${totalDecoded} decoded, ${totalGamified} gamified of ${totalSections} sections`}
          >
            <span className={styles.segmentDecoded} style={{ width: `${decodedPct}%` }} />
            <span className={styles.segmentGamified} style={{ width: `${gamifiedExtraPct}%` }} />
          </div>
          <p className={styles.widgetSub}>{plural(totalDecoded, 'section')} decoded</p>
        </section>

        <section className={styles.glassWidget} aria-label="Milestones">
          <div className={styles.widgetHead}>
            <h2 className={styles.widgetTitle}>Milestones</h2>
            <span className={styles.widgetTotal}>{milestoneTotal}</span>
          </div>
          <ul className={styles.milestonesRow}>
            <li className={styles.milestoneItem}>
              <span className={styles.milestoneIcon}>
                <BooksMilestoneIcon />
              </span>
              <span className={styles.milestoneCount}>{stats.totalBooks}</span>
              <span className={styles.milestoneLabel}>Books</span>
            </li>
            <li className={styles.milestoneItem}>
              <span className={styles.milestoneIcon}>
                <DecodedMilestoneIcon />
              </span>
              <span className={styles.milestoneCount}>{totalDecoded}</span>
              <span className={styles.milestoneLabel}>Decoded</span>
            </li>
            <li className={styles.milestoneItem}>
              <span className={styles.milestoneIcon}>
                <GamifiedMilestoneIcon />
              </span>
              <span className={styles.milestoneCount}>{totalGamified}</span>
              <span className={styles.milestoneLabel}>Gamified</span>
            </li>
          </ul>
        </section>
      </div>

      {/* Center Column: 2 stacked PS5 News / Activity spotlight cards */}
      <div className={styles.hubColCenter}>
        {recentBook ? (
          <button
            type="button"
            className={[styles.glassWidget, styles.spotlightCard].join(' ')}
            onClick={() => onOpenBook(recentBook)}
          >
            <div className={styles.spotlightCopy}>
              <Eyebrow tone="accent" className={styles.spotlightEyebrow}>
                Recently opened
              </Eyebrow>
              <span className={styles.spotlightTitle}>{recentBook.title}</span>
              <span className={styles.spotlightMeta}>
                {recentBook.progressPct}% complete · {plural(recentBook.chapterCount, 'chapter')}
              </span>
            </div>
            <div className={styles.spotlightThumbWrap}>
              {recentCoverUrl ? (
                <img src={recentCoverUrl} alt="" className={styles.spotlightThumb} />
              ) : (
                <EditorialCover book={recentBook} size="thumb" />
              )}
            </div>
          </button>
        ) : null}

        <Link to="/library/new" className={[styles.glassWidget, styles.uploadCard].join(' ')}>
          <div className={styles.spotlightCopy}>
            <Eyebrow tone="accent" className={styles.spotlightEyebrow}>
              Expand library
            </Eyebrow>
            <span className={styles.spotlightTitle}>Add a textbook</span>
            <span className={styles.spotlightMeta}>
              Import any EPUB, PDF, or Markdown book to gamify it chapter by chapter
            </span>
          </div>
          <span className={styles.uploadIconTile} aria-hidden="true">
            <PlusIcon size={24} />
          </span>
        </Link>
      </div>

      {/* Right Column: Tall Study Pod widget (PS5 Online Friends style) */}
      <section className={[styles.glassWidget, styles.podWidget].join(' ')} aria-label="Study Pod">
        <div className={styles.widgetHead}>
          <h2 className={styles.podTitle}>
            <span className={styles.liveDot} aria-hidden="true" />
            <span>Study Pod</span>
          </h2>
          <span className={styles.widgetCount}>{pod.length}</span>
        </div>

        <div className={styles.podGrid}>
          {pod.map((member) => {
            const isYou = member.id === currentUserId;
            return (
              <div key={member.id} className={styles.podTile}>
                <span
                  className={[styles.podAvatar, styles[member.colour]].join(' ')}
                  aria-hidden="true"
                >
                  {member.initial}
                </span>
                <span className={styles.podName}>{member.displayName}</span>
                <span className={styles.podStatus}>
                  {isYou ? `Active · ${stats.uptime}d streak` : 'Partner seat'}
                </span>
              </div>
            );
          })}

          {pod.length < 2 ? (
            <div className={[styles.podTile, styles.podTileOpen].join(' ')}>
              <span className={styles.podAvatarOpen} aria-hidden="true">
                +
              </span>
              <span className={styles.podNameOpen}>Second seat open</span>
              <span className={styles.podStatus}>Invite a partner</span>
            </div>
          ) : null}
        </div>

        <Link to="/progress" className={styles.podFooterLink}>
          <span>View standings</span>
          <ChevronRightIcon size={16} />
        </Link>
      </section>
    </div>
  );
}

function BookLaunchStage({
  book,
  onOpenBook,
  onDeleted,
}: {
  book: LibraryBook;
  onOpenBook: (book: LibraryBook) => void;
  onDeleted: (deletedId: string) => void;
}) {
  const deleteBook = useDeleteBook();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setConfirmingDelete(false);
    setDeleteError(null);
  }, [book.id]);

  const eyebrowParts = [
    SOURCE_READABLE_LABELS[book.sourceKind],
    book.author || null,
    plural(book.chapterCount, 'chapter'),
  ].filter(Boolean);

  const summary =
    book.description || book.subtitle || 'Open this textbook to read chapters and track progress.';

  return (
    <div className={styles.launchStage} key={book.id}>
      <div className={styles.launchHero}>
        <Eyebrow tone="accent" className={styles.launchEyebrow}>
          {eyebrowParts.join(' · ')}
        </Eyebrow>
        <h1 className={styles.launchTitle}>{book.title}</h1>
        <p className={styles.launchSummary}>{summary}</p>

        <div className={styles.launchActions}>
          <Button variant="onDark" arrow onClick={() => onOpenBook(book)}>
            Open Book
          </Button>

          {!book.isDefault ? (
            confirmingDelete ? (
              <span className={styles.removeConfirm} role="group" aria-label="Confirm remove book">
                <Button
                  variant="ghost"
                  className={styles.dangerButton}
                  disabled={deleteBook.isPending}
                  onClick={() => {
                    setDeleteError(null);
                    deleteBook.mutate(book.id, {
                      onSuccess: () => onDeleted(book.id),
                      onError: (caught) =>
                        setDeleteError(
                          caught instanceof ApiRequestError
                            ? caught.message
                            : 'Could not remove this book. Try again.',
                        ),
                    });
                  }}
                >
                  {deleteBook.isPending ? 'Removing…' : 'Confirm remove'}
                </Button>
                <Button
                  variant="ghost"
                  className={styles.darkGhost}
                  disabled={deleteBook.isPending}
                  onClick={() => {
                    setConfirmingDelete(false);
                    setDeleteError(null);
                  }}
                >
                  Cancel
                </Button>
              </span>
            ) : (
              <button
                type="button"
                className={styles.removeTrigger}
                onClick={() => setConfirmingDelete(true)}
                aria-label={`Remove ${book.title}`}
              >
                <TrashIcon size={16} />
                <span>Remove</span>
              </button>
            )
          ) : null}
        </div>

        {deleteError ? (
          <p role="alert" className={styles.removeError}>
            {deleteError}
          </p>
        ) : null}
      </div>

      <aside
        className={[styles.glassWidget, styles.launchCard].join(' ')}
        aria-label={`${book.title} progress`}
      >
        <div className={styles.launchMetricBlock}>
          <div className={styles.widgetHead}>
            <span className={styles.launchMetricLabel}>Progress</span>
            <span className={styles.launchMetricBig}>{book.progressPct}%</span>
          </div>
          <p className={styles.widgetSub}>
            {book.decodedCount} of {book.sectionCount} sections
          </p>
          <ProgressBar
            value={book.progressPct}
            label="Progress"
            hideLabel
            className={styles.launchBar}
          />
        </div>

        <div className={styles.launchDivider} />

        <div className={styles.launchSecondaryRow}>
          <span className={styles.launchMetricLabel}>Gamified</span>
          <span className={styles.launchSecondaryValue}>
            {book.gamifiedSectionCount} of {book.sectionCount} ready
          </span>
        </div>
      </aside>
    </div>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const { me } = useAuth();
  const { activeBookId, setActiveBook } = useActiveBook();
  const library = useLibrary();

  const books = useMemo(() => library.data?.books ?? [], [library.data?.books]);
  const [focused, setFocused] = useState<FocusedTarget>('welcome');
  const [pendingFocus, setPendingFocus] = useState<FocusedTarget | null>(null);

  const focusedBook = useMemo(() => {
    if (focused === 'welcome') return null;
    return books.find((item) => item.id === focused) ?? null;
  }, [books, focused]);

  const focusedCoverUrl = focusedBook ? bookCoverUrl(focusedBook) : null;
  const accent = BOOK_ACCENT_THEMES[focusedBook?.accent ?? 'emerald'];
  const hubStyle = {
    '--hub-glow-a': accent.glowA,
    '--hub-glow-b': accent.glowB,
  } as CSSProperties;

  const openBook = (book: LibraryBook) => {
    setActiveBook(book.id, { touchOpened: true });
    void navigate('/book');
  };

  const handleBookDeleted = (deletedId: string) => {
    const remaining = books.filter((item) => item.id !== deletedId);
    const nextActive = remaining[0]?.id ?? DEFAULT_BOOK_ID;
    setFocused('welcome');
    setPendingFocus('welcome');
    if (activeBookId === deletedId) {
      setActiveBook(nextActive, { touchOpened: false });
    }
  };

  return (
    <div className={styles.hub} data-surface="dark" style={hubStyle}>
      {/* Dynamic full-bleed atmospheric backdrop */}
      <div className={styles.backdropLayer} aria-hidden="true">
        {focusedCoverUrl ? (
          <>
            <img src={focusedCoverUrl} alt="" className={styles.backdropCoverImg} />
            <div className={styles.backdropCoverVignette} />
          </>
        ) : focusedBook ? (
          <>
            <div className={styles.backdropAccent} />
            <div className={styles.backdropGrid} />
            <div className={styles.backdropWatermark}>{bookMonogram(focusedBook.title)}</div>
          </>
        ) : (
          <>
            <div className={styles.backdropWelcome} />
            <span className={styles.ambientOrbOne} />
            <span className={styles.ambientOrbTwo} />
            <span className={styles.ambientRing} />
          </>
        )}
      </div>

      <div className={styles.shell}>
        <TopUtilityBar />

        {library.isPending ? (
          <div className={styles.stateBlock}>
            <h1 className={styles.launchTitle}>Loading library</h1>
            <p role="status" className={styles.launchSummary}>
              Preparing your textbooks and study pod…
            </p>
          </div>
        ) : library.isError || !library.data ? (
          <div className={styles.stateBlock}>
            <h1 className={styles.launchTitle}>Library unavailable</h1>
            <p role="alert" className={styles.launchSummary}>
              Could not load your library. Check that the API is running.
            </p>
          </div>
        ) : (
          <>
            <ShelfBar
              books={books}
              focused={focusedBook ? focusedBook.id : 'welcome'}
              pendingFocus={pendingFocus}
              onPendingFocusHandled={() => setPendingFocus(null)}
              onFocus={(target) => setFocused(target)}
              onOpenBook={openBook}
            />

            <div className={styles.stageArea}>
              {focusedBook ? (
                <BookLaunchStage
                  book={focusedBook}
                  onOpenBook={openBook}
                  onDeleted={handleBookDeleted}
                />
              ) : books.length === 0 ? (
                <div className={styles.stateBlock}>
                  <h1 className={styles.launchTitle}>Start your library</h1>
                  <p className={styles.launchSummary}>
                    Import any PDF or Markdown textbook to read chapters and track progress with
                    your study pod.
                  </p>
                  <div className={styles.launchActions}>
                    <ButtonLink to="/library/new" variant="onDark" arrow>
                      Add Book
                    </ButtonLink>
                  </div>
                </div>
              ) : (
                <WelcomeHubStage
                  data={library.data}
                  pod={me?.pod ?? []}
                  currentUserId={me?.user.id}
                  onOpenBook={openBook}
                />
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

import {
  SECTION_COUNT,
  type HomeResponse,
  type ProgressPage as ProgressData,
} from '@forward-pass/shared';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiRequestError } from '../api/client';
import { ChallengeSheet } from '../features/pod/ChallengeSheet';
import { DuelSummary } from '../features/pod/DuelSummary';
import { useHome, useProgress, useStartRecall } from '../features/progress/api';
import { WEEKDAYS, ago, percent, plural, shortDate } from '../features/progress/format';
import { Heatmap } from '../features/progress/Heatmap';
import { PortfolioCard } from '../features/portfolio/PortfolioCard';
import { PageHeader } from '../shell/PageHeader';
import { Button, Card, Eyebrow, StatTile } from '../ui';
import styles from './ProgressPage.module.css';

function MasteryBar({
  value,
  who,
  tone,
}: {
  value: number;
  who: string;
  tone: 'mine' | 'partner';
}) {
  return (
    <div className={styles.barRow}>
      <span className={styles.barWho}>{who}</span>
      <span
        className={styles.track}
        role="meter"
        aria-label={`${who} mastery`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
      >
        <span
          className={[styles.fill, styles[tone]].join(' ')}
          style={{ width: `${value * 100}%` }}
        />
      </span>
      <span className={styles.barValue}>{percent(value)}</span>
    </div>
  );
}

function Mastery({ data }: { data: ProgressData }) {
  const partner = data.partner?.displayName;
  return (
    <Card as="section" padding="lg" className={styles.card} aria-labelledby="mastery-title">
      <h2 id="mastery-title" className={styles.cardTitle}>
        Mastery by chapter
      </h2>
      <p className={styles.muted}>
        70% your latest checkpoint, 30% your confidence. A section without a checkpoint counts as
        zero.
      </p>
      <ul className={styles.chapters}>
        {data.mastery.map((chapter) => (
          <li key={chapter.number}>
            <details className={styles.chapter}>
              <summary>
                <span className={styles.chapterName}>
                  {chapter.number} · {chapter.title}
                </span>
                <MasteryBar value={chapter.mine} who="You" tone="mine" />
                {chapter.partner !== null && partner ? (
                  <MasteryBar value={chapter.partner} who={partner} tone="partner" />
                ) : null}
              </summary>
              <ul className={styles.sections}>
                {chapter.sections.map((section) => (
                  <li key={section.number} className={styles.section}>
                    <span>
                      {section.number} {section.title}
                    </span>
                    <span className={styles.mono}>
                      {percent(section.mine)}
                      {section.partner !== null && partner
                        ? ` · ${partner} ${percent(section.partner)}`
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Patterns({ data }: { data: ProgressData }) {
  const { patterns, partner, uptime, stats } = data;
  const rows: [string, string][] = [
    [
      'Best day',
      patterns.bestWeekday === null ? 'Not enough study yet' : WEEKDAYS[patterns.bestWeekday]!,
    ],
    [
      'Typical session',
      patterns.typicalSessionMinutes === null
        ? 'No sessions yet'
        : `${patterns.typicalSessionMinutes} min`,
    ],
    [
      'Last gap',
      patterns.lastGapDays === null ? 'No breaks so far' : plural(patterns.lastGapDays, 'day'),
    ],
  ];
  if (partner) {
    rows.push([
      `You and ${partner.displayName}`,
      `${stats.sectionsPerWeek} vs ${partner.sectionsPerWeek} sections a week, ${uptime.current} vs ${partner.uptime} days of uptime`,
    ]);
  }
  return (
    <Card
      as="section"
      variant="dark"
      padding="lg"
      className={styles.card}
      aria-labelledby="patterns-title"
    >
      <Eyebrow as="h2" id="patterns-title" tone="accent">
        Patterns
      </Eyebrow>
      <dl className={styles.patterns}>
        {rows.map(([term, value]) => (
          <div key={term} className={styles.pattern}>
            <dt>{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/** The recall card lists this many due sections. */
const SHOWN = 6;

function Recall({ items }: { items: ProgressData['recall'] }) {
  const start = useStartRecall();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  return (
    <Card as="section" padding="lg" className={styles.card} aria-labelledby="recall-title">
      <h2 id="recall-title" className={styles.cardTitle}>
        Recall queue
      </h2>
      {items.length ? (
        <>
          <ul className={styles.recall}>
            {items.slice(0, SHOWN).map((item) => (
              <li key={item.lessonId}>
                <span className={styles.recallTitle}>
                  {item.lessonId} {item.title}
                </span>
                <span className={styles.muted}>
                  {' '}
                  · rated {item.confidence} on {shortDate(item.ratedAt.slice(0, 10))}
                </span>
              </li>
            ))}
          </ul>
          {items.length > SHOWN ? (
            <p className={styles.muted}>and {items.length - SHOWN} more</p>
          ) : null}
          <p className={styles.muted}>
            Recall asks three questions on each of the four oldest sections that have a checkpoint.
            Two misses in a row drop that section&apos;s rating a level.
          </p>
          {error ? (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          ) : null}
          <div>
            <Button
              arrow
              disabled={start.isPending}
              onClick={() =>
                start.mutate(undefined, {
                  onSuccess: (state) => void navigate(`/recall?attempt=${state.attempt.id}`),
                  onError: (caught) =>
                    setError(
                      caught instanceof ApiRequestError
                        ? caught.message
                        : 'Could not start recall.',
                    ),
                })
              }
            >
              Start recall
            </Button>
          </div>
        </>
      ) : (
        <p className={styles.muted}>
          Sections come back 21 days after you rate them solid, or 10 days after okay.
        </p>
      )}
    </Card>
  );
}

function StandingsCard({
  rows,
  challenge,
  sectionCount,
}: {
  rows: HomeResponse['standings'];
  challenge: HomeResponse['challenge'];
  sectionCount: number;
}) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const partner = rows.find((row) => !row.isYou);

  return (
    <Card as="section" padding="lg" className={styles.card} aria-labelledby="standings-title">
      <div className={styles.cardHead}>
        <h2 id="standings-title" className={styles.cardTitle}>
          Pod standings
        </h2>
        {challenge && partner ? (
          <Button variant="secondary" onClick={() => setSheetOpen(true)}>
            Challenge on {challenge.sectionNumber}
          </Button>
        ) : null}
      </div>
      <div className={styles.tableWrap} tabIndex={0} role="region" aria-label="Pod standings table">
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Learner</th>
              <th scope="col">Decoded</th>
              <th scope="col">Acceptance</th>
              <th scope="col">Projects</th>
              <th scope="col">Uptime</th>
              <th scope="col">Duels</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row">
                  <span className={styles.learner}>
                    <span
                      className={[styles.avatar, styles[row.colour]].join(' ')}
                      aria-hidden="true"
                    >
                      {row.initial}
                    </span>
                    <span className={styles.who}>
                      <span>
                        {row.displayName}
                        {row.isYou ? <span className={styles.you}> you</span> : null}
                      </span>
                      <span className={styles.lastActive}>
                        {row.lastActivity
                          ? `${row.lastActivity.lessonId} ${row.lastActivity.title}, ${ago(row.lastActivity.at)}`
                          : 'Not started'}
                      </span>
                    </span>
                  </span>
                </th>
                <td>
                  {row.decoded} / {sectionCount}
                </td>
                <td>{percent(row.acceptanceRate)}</td>
                <td>{row.projectsShipped}</td>
                <td>{row.uptime}d</td>
                <td>
                  <span className="visually-hidden">
                    {plural(row.duels.wins, 'win')}, {plural(row.duels.losses, 'loss', 'losses')},{' '}
                    {plural(row.duels.draws, 'draw')}
                  </span>
                  <span aria-hidden="true">
                    {row.duels.wins}–{row.duels.losses}
                    {row.duels.draws ? `–${row.duels.draws}` : ''}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length < 2 ? (
        <p className={styles.muted}>Standings fill in once your partner takes the second seat.</p>
      ) : null}
      <Card variant="tinted" className={styles.duelNote}>
        <p>
          <strong>Duels:</strong> you each take a fresh 10-question checkpoint on one section,
          alone, within 48 hours. Higher first-try acceptance wins and fewer hints breaks a tie. The
          loser records a 3-minute teach-back on the questions they missed.
        </p>
      </Card>
      {sheetOpen && challenge && partner ? (
        <ChallengeSheet
          section={challenge}
          partnerName={partner.displayName}
          onClose={() => setSheetOpen(false)}
        />
      ) : null}
    </Card>
  );
}

function DuelsCard({ duels }: { duels: HomeResponse['duels'] }) {
  const all = [...duels.owed, ...duels.incoming, ...duels.active];
  if (!all.length) return null;
  return (
    <Card as="section" padding="lg" className={styles.card} aria-labelledby="duels-title">
      <h2 id="duels-title" className={styles.cardTitle}>
        Duels
      </h2>
      <div className={styles.duelsList}>
        {all.map((duel) => (
          <DuelSummary key={duel.id} duel={duel} />
        ))}
      </div>
    </Card>
  );
}

export function ProgressPage() {
  const query = useProgress();
  const home = useHome();
  const data = query.data;
  const homeData = home.data;
  const sectionCount = data?.stats.sectionCount ?? SECTION_COUNT;

  return (
    <>
      <PageHeader
        eyebrow="Progress"
        title="Progress"
        description={
          data ? `${data.stats.decoded} of ${sectionCount} sections decoded.` : undefined
        }
      />
      {query.isPending ? (
        <p role="status">Loading progress…</p>
      ) : query.isError ? (
        <p role="alert">Could not load progress. Check that the API is running.</p>
      ) : (
        <div className={styles.page}>
          <div className={styles.tiles}>
            <StatTile
              label="Reading time"
              value={`${data!.stats.readingHours}h`}
              caption="in total"
            />
            <StatTile
              label="Longest uptime"
              value={String(data!.uptime.longest)}
              unit={data!.uptime.longest === 1 ? ' day' : ' days'}
              caption={`current streak ${plural(data!.uptime.current, 'day')}`}
            />
            <StatTile
              label="Pace"
              value={String(data!.stats.sectionsPerWeek)}
              unit="/week"
              caption={
                data!.stats.projectedFinish
                  ? `finish around ${shortDate(data!.stats.projectedFinish)}`
                  : 'read a section to set a pace'
              }
            />
            <StatTile
              label="Lifetime acceptance"
              value={percent(data!.stats.acceptanceRate)}
              caption="first-try answers across everything"
              dark
            />
          </div>

          <div className={styles.split}>
            <Card as="section" padding="lg" className={styles.card} aria-labelledby="heatmap-title">
              <h2 id="heatmap-title" className={styles.cardTitle}>
                Study days
              </h2>
              <Heatmap days={data!.days} />
            </Card>
            <Patterns data={data!} />
          </div>

          <div className={styles.split}>
            <Mastery data={data!} />
            <div className={styles.column}>
              <Recall items={data!.recall} />
              <PortfolioCard className={styles.card} />
            </div>
          </div>

          {homeData ? (
            <div className={styles.split}>
              <StandingsCard
                rows={homeData.standings}
                challenge={homeData.challenge}
                sectionCount={sectionCount}
              />
              <DuelsCard duels={homeData.duels} />
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

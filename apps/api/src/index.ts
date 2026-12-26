import path from 'node:path';
import { createLlm } from '@forward-pass/llm';
import { createApp } from './app';
import { createCourseCompiler, type CourseCompiler } from './books/compiler';
import { ensureDefaultBook } from './books/default';
import { loadConfig, repoRoot } from './config';
import { loadContent } from './content/load';
import { watchContent } from './content/watch';
import { createDb } from './db';
import { scheduleNightlyRebuild } from './progress/store';
import { createCritiqueRunner } from './projects/critique';
import { syncProjects } from './projects/sync';

const config = loadConfig();
const db = createDb(config.databaseUrl);
// Refuses to start on invalid authored content, naming the file.
const content = loadContent(path.join(repoRoot, 'content'));
// Critiques and on-demand course compilation need LLM_* in .env; without them they stay off.
let critique: ReturnType<typeof createCritiqueRunner> | undefined;
let compiler: CourseCompiler | undefined;
try {
  const llm = createLlm(process.env);
  critique = createCritiqueRunner(db, content, llm);
  compiler = createCourseCompiler(llm);
} catch (error) {
  console.info(`llm features off: ${(error as Error).message}`);
}
console.info(
  `content: ${content.digests.size} digest(s), ${content.banks.size} checkpoint bank(s), ${content.projects.size} project(s)`,
);

createApp({
  db,
  sessions: { secret: config.sessionSecret, secureCookies: config.secureCookies },
  inviteCodes: config.inviteCodes,
  trustProxy: config.trustProxy,
  content,
  devRoutes: config.nodeEnv !== 'production',
  runnerToken: config.runnerToken,
  critique,
  compiler,
}).listen(config.port, () => {
  console.info(`api listening on http://localhost:${config.port}`);
});

// In development, edits under content/ (and a re-ingest) show up without a restart.
if (config.nodeEnv !== 'production') {
  watchContent(path.join(repoRoot, 'content'), content, console.info, () =>
    syncProjects(db, content).then(() => undefined),
  );
}
// Ensure the built-in book exists and mirror content/projects so submissions can reference them.
void ensureDefaultBook(db)
  .then(() => syncProjects(db, content))
  .then(
    (count) => console.info(`projects: synced ${count} spec(s)`),
    (error: unknown) => console.error('projects: sync failed', error),
  );

// Study days refresh on every read of progress; the nightly pass recomputes them in full.
scheduleNightlyRebuild(db);

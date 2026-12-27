import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanInventory, collectFacts } from '../src/collectors/index.mjs';
import { collectGitStats } from '../src/collectors/git.mjs';
import { mergeCliPrivacyFlags } from '../src/privacy.mjs';
import { renderReportHtml } from '../src/render/render.mjs';
import { withTmpDir, writeJsonl, claudeSession, createSqliteDb, OPTS } from './helpers.mjs';

const AT = '2026-08-10T03:00:00Z';
const scan = (homeDir) => scanInventory({ ...OPTS, homeDir });
const collect = (homeDir, flags = {}) =>
  collectFacts({ ...OPTS, homeDir, includeGit: false, privacy: mergeCliPrivacyFlags({}, flags) });
const cannotDeny = process.platform === 'win32' || process.getuid?.() === 0;

/** { '2026-08-10': 1, ... } for one client, days without work left out. */
const daysOf = (facts, id) =>
  Object.fromEntries(facts.heatmap.filter((d) => d.byAgent[id]).map((d) => [d.date, d.byAgent[id]]));

test('a session counts on every day it was used, whatever the client', () => withTmpDir(async (home) => {
  // Claude Code: prompts on three days, all the tokens on the last one
  claudeSession(home, 'c1', '/x/app', [['2026-08-10T03:00:00Z', 'a'], ['2026-08-11T03:00:00Z', 'b'], ['2026-08-12T03:00:00Z', 'c']], [
    { type: 'assistant', timestamp: '2026-08-12T04:00:00Z', message: { id: 'm1', model: 'x', usage: { input_tokens: 5000, output_tokens: 1 } } },
  ]);
  // Codex without SQLite: reopening the file on 03-04 alone is not work
  writeJsonl(path.join(home, '.codex', 'sessions', 'rollout-a.jsonl'), [
    { type: 'session_meta', timestamp: '2026-03-01T03:00:00Z', payload: { id: 'cx', cwd: '/x/app' } },
    { type: 'response_item', timestamp: '2026-03-01T03:01:00Z', payload: { role: 'user', content: [{ text: 'go' }] } },
    { type: 'response_item', timestamp: '2026-03-03T03:01:00Z', payload: { role: 'user', content: [{ text: 'go on' }] } },
    { type: 'session_meta', timestamp: '2026-03-04T03:00:00Z', payload: { id: 'cx', cwd: '/x/app' } },
  ]);
  writeJsonl(path.join(home, '.gemini', 'antigravity', 'brain', 'ag', '.system_generated', 'logs', 'transcript.jsonl'), [
    { type: 'USER_INPUT', created_at: '2026-04-01T03:00:00Z', cwd: '/x/app', content: 'hi' },
    { type: 'USER_INPUT', created_at: '2026-04-02T03:00:00Z', cwd: '/x/app', content: 'hi' },
  ]);
  writeJsonl(path.join(home, '.dsh', 'sessions', 'w', 'd1', 'session.jsonl'), [
    { type: 'session', id: 'd1', createdAt: '2026-05-01T03:00:00Z', cwd: '/x/app' },
    { type: 'user/message', timestamp: '2026-05-01T03:00:00Z', data: { role: 'user', content: 'hi' } },
    { type: 'user/message', timestamp: '2026-05-02T03:00:00Z', data: { role: 'user', content: 'hi' } },
  ]);
  createSqliteDb(path.join(home, '.local', 'share', 'opencode', 'opencode.db'), `
    CREATE TABLE session (id TEXT, directory TEXT, time_created INTEGER);
    INSERT INTO session VALUES ('o1', '/x/app', ${Date.parse('2026-06-01T03:00:00Z')});
    CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    INSERT INTO message VALUES ('m1', 'o1', ${Date.parse('2026-06-01T03:00:00Z')}, '{"role":"user"}'),
      ('m2', 'o1', ${Date.parse('2026-06-02T03:00:00Z')}, '{"role":"user"}'),
      ('m3', 'o1', ${Date.parse('2026-06-05T03:00:00Z')}, '{"role":"assistant"}');
  `);

  const facts = await collect(home);
  assert.deepEqual(daysOf(facts, 'claude'), { '2026-08-10': 1, '2026-08-11': 1, '2026-08-12': 1 });
  assert.deepEqual(daysOf(facts, 'codex'), { '2026-03-01': 1, '2026-03-03': 1 });
  assert.deepEqual(daysOf(facts, 'antigravity'), { '2026-04-01': 1, '2026-04-02': 1 });
  assert.deepEqual(daysOf(facts, 'dsh'), { '2026-05-01': 1, '2026-05-02': 1 });
  assert.deepEqual(daysOf(facts, 'opencode'), { '2026-06-01': 1, '2026-06-02': 1 });

  const { summary } = facts;
  assert.equal(summary.totalSessions, 5, 'spreading a session over days must not multiply it');
  assert.equal(summary.activeDays, 11);
  assert.equal(summary.longestStreak, 3);
  assert.deepEqual(summary.heaviestTokenDay, { date: '2026-08-12', sessions: 1, tokens: 5001 });
  assert.equal(facts.warnings, undefined);
}));

test('Git: worktrees and clones of one repository are counted once, excluded ones never', () => withTmpDir((dir) => {
  const repo = path.join(dir, 'repo');
  const git = (cwd, ...args) => execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: { ...process.env, GIT_AUTHOR_DATE: AT, GIT_COMMITTER_DATE: AT },
  });
  const commit = (cwd, file) => {
    fs.writeFileSync(path.join(cwd, file), 'one\ntwo\n');
    git(cwd, 'add', file);
    git(cwd, '-c', 'user.name=dev', '-c', 'user.email=dev@example.com', 'commit', '-q', '-m', file);
  };
  fs.mkdirSync(path.join(repo, 'packages', 'site'), { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'dev@example.com');
  commit(repo, 'a');

  const tree = path.join(dir, 'tree');
  git(repo, 'worktree', 'add', '-q', tree, '-b', 'topic');
  commit(tree, 'b'); // exists on the worktree's branch only
  const clone = path.join(dir, 'clone');
  git(dir, 'clone', '-q', repo, clone);
  git(clone, 'config', 'user.email', 'dev@example.com');
  const site = path.join(repo, 'packages', 'site');

  const stats = collectGitStats({ workspacePaths: [repo, tree, site, clone], year: 2026 });
  assert.deepEqual([stats.gitReposCount, stats.gitCommits, stats.gitLinesAdded], [1, 2, 4]);
  assert.deepEqual(stats.warnings, []);

  const hidden = collectGitStats({ workspacePaths: [tree], excludedPaths: [repo], year: 2026 });
  assert.equal(hidden.gitCommits, null, 'a worktree must not bring an excluded repository back');
  const partly = collectGitStats({ workspacePaths: [repo], excludedPaths: [site], year: 2026 });
  assert.equal(partly.gitCommits, 1, 'excluding one package does not exclude the repository around it');

  const capped = collectGitStats({ workspacePaths: [repo, clone], year: 2026, maxRepos: 1 });
  assert.match(capped.warnings.join(), /only the 1 most used/);
}));

test('a client folder that cannot be read is reported, without spelling out project names', { skip: cannotDeny }, () => withTmpDir(async (home) => {
  claudeSession(home, 's1', '/x/secret-client', [[AT, 'hi']]);
  claudeSession(home, 's2', '/x/app', [[AT, 'hi']]);
  const projects = path.join(home, '.claude', 'projects');

  for (const [target, sessions] of [[projects, 0], [path.join(projects, '-secret-client'), 1], [path.join(projects, '-secret-client', 's1.jsonl'), 1]]) {
    const { mode } = fs.statSync(target);
    fs.chmodSync(target, 0);
    try {
      for (const run of [scan, collect]) {
        const out = await run(home);
        assert.equal(out.totalSessions ?? out.summary.totalSessions, run === scan && target.endsWith('.jsonl') ? 2 : sessions);
        assert.equal(out.warnings.length, 1);
        assert.match(out.warnings[0], /^Claude Code: permission denied for 1 path\(s\) in ~\/\.claude\./);
        if (run === collect) assert.doesNotMatch(renderReportHtml({ facts: out }), /permission denied/);
      }
    } finally {
      fs.chmodSync(target, mode);
    }
  }
  assert.equal((await scan(home)).warnings, undefined);
}));

test('a damaged database is reported instead of passing for an empty one', () => withTmpDir(async (home) => {
  const db = path.join(home, '.local', 'share', 'opencode', 'opencode.db');
  fs.mkdirSync(path.dirname(db), { recursive: true });
  fs.writeFileSync(db, 'this is not a database, and long enough to look at. '.repeat(40));
  assert.match((await scan(home)).warnings.join(), /Could not read 1 SQLite database\(s\): opencode\.db/);
}));

test('Codex scan reads the first line of a rollout and never the conversation', (t) => withTmpDir(async (home) => {
  const day = path.join(home, '.codex', 'sessions', '2026', '08', '10');
  const uuid = (n) => `0199a213-81c0-7800-8aa1-bbab2a035a5${n}`;
  const rollout = (n) => path.join(day, `rollout-2026-08-10T03-00-00-${uuid(n)}.jsonl`);
  const said = { type: 'response_item', timestamp: AT, payload: { role: 'user', content: [{ text: 'top secret prompt' }] } };
  const meta = (n, extra) => ({ timestamp: AT, type: 'session_meta', payload: { id: uuid(n), cwd: `/x/app-${n}`, ...extra } });

  writeJsonl(rollout(1), [meta(1), said]);
  writeJsonl(rollout(2), [meta(2, { base_instructions: 'x'.repeat(400 * 1024) }), said]); // first line longer than the head
  writeJsonl(rollout(3), [{ ...meta(3), timestamp: '2025-12-30T03:00:00Z' }, said]); // begun last year
  fs.utimesSync(rollout(3), new Date(AT), new Date(AT));
  writeJsonl(rollout(4), [meta(4), said]); // already known from SQLite
  createSqliteDb(path.join(home, '.codex', 'state_5.sqlite'), `
    CREATE TABLE threads (id TEXT, cwd TEXT, created_at_ms INTEGER, first_user_message TEXT);
    INSERT INTO threads VALUES ('${uuid(4)}', '/x/app-4', ${Date.parse(AT)}, 'top secret prompt');
  `);

  const readWhole = t.mock.method(fs, 'readFileSync');
  const opened = t.mock.method(fs, 'openSync');
  const inventory = await scan(home);
  assert.deepEqual(inventory.projects.map((p) => p.name).sort(), ['app-1', 'app-2', 'app-3', 'app-4']);
  assert.equal(inventory.warnings, undefined);
  assert.equal(readWhole.mock.calls.filter((c) => String(c.arguments[0]).endsWith('.jsonl')).length, 0);
  assert.equal(opened.mock.calls.some((c) => c.arguments[0] === rollout(4)), false, 'known threads need no second look');

  const facts = await collect(home);
  assert.equal(facts.summary.totalSessions, 4);
}));

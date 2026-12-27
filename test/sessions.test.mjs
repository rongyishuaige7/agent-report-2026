import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { scanInventory, collectFacts } from '../src/collectors/index.mjs';
import { buildDefaultInsights } from '../src/insights.mjs';
import { withTmpDir, writeJsonl, claudeSession, createSqliteDb, OPTS } from './helpers.mjs';
import { loadPage } from './page.mjs';

const scan = (homeDir) => scanInventory({ ...OPTS, homeDir });
const collect = (homeDir) => collectFacts({ ...OPTS, homeDir, includeGit: false });
const at = (day, hour = 3) => `2026-08-${String(day).padStart(2, '0')}T0${hour}:00:00Z`;
const ms = (iso) => Date.parse(iso);
const totals = ({ summary: s }) => [s.totalSessions, s.totalTurns, s.totalTokens, s.activeDays];
const phrases = (facts) => Object.fromEntries(facts.topPhrases.map((p) => [p.text, p.count]));

const reply = (id, timestamp, tokens, extra) =>
  ({ type: 'assistant', timestamp, message: { id, model: 'main-model', usage: { input_tokens: tokens, output_tokens: 0 } }, ...extra });
const said = (uuid, timestamp, content) => ({ type: 'user', uuid, timestamp, message: { role: 'user', content } });
const claudeLog = (home, file, sessionId, rows, cwd = '/x/app') =>
  writeJsonl(path.join(home, '.claude', 'projects', '-app', file), rows.map((r) => ({ sessionId, cwd, ...r })));
/** What a subagent logs: a task written by the main agent, then its own replies on a small model. */
const subagentRows = (id, day, tokens) => [
  { type: 'user', isSidechain: true, timestamp: at(day, 5), message: { role: 'user', content: '查一下' } },
  { type: 'user', isSidechain: true, timestamp: at(day, 5), message: { role: 'user', content: '查一下' } },
  ...['a', 'b', 'c'].map((n) => ({ ...reply(`${id}-${n}`, at(day, 6), tokens / 4, { isSidechain: true }) })).map((r, i) => {
    r.message.model = 'small-model';
    if (i === 2) r.message.usage.input_tokens = tokens / 2;
    return r;
  }),
];

test('Claude: subagents add their tokens to the session they work for and never replace it', async () => {
  // agent-* sorts between these two, so either the session or the subagent is found first
  for (const id of ['1111-main', 'ffff-main']) {
    await withTmpDir(async (home) => {
      claudeSession(home, id, '/x/app', [[at(10), '继续'], [at(10, 4), '继续']], [reply('m1', at(10, 4), 100000)]);
      claudeLog(home, 'agent-x.jsonl', id, subagentRows('beside', 10, 400));
      claudeLog(home, `${id}/subagents/agent-y.jsonl`, id, subagentRows('below', 11, 4000), '/x/app/.worktrees/y');
      claudeLog(home, `${id}/subagents/workflows/w1/agent-z.jsonl`, id, subagentRows('deeper', 11, 40000));

      const facts = await collect(home);
      assert.deepEqual(totals(facts), [1, 2, 144400, 2], id);
      assert.deepEqual(facts.summary.heaviestTokenDay, { date: '2026-08-10', sessions: 1, tokens: 100400 });
      assert.equal(facts.agents[0].model, 'main-model', 'many small replies must not decide the model');
      assert.deepEqual(phrases(facts), { 继续: 2 }, 'a task written by an agent is not a catchphrase');
      assert.deepEqual(facts.projects.map((p) => p.displayName), ['app']);

      const inventory = await scan(home);
      assert.equal(inventory.totalSessions, 1);
      assert.deepEqual(inventory.projects.map((p) => p.name), ['app']);
    });
  }
});

test('Claude: subagents whose session log is gone still count, the same in scan and collect', () => withTmpDir(async (home) => {
  claudeLog(home, 'gone/subagents/agent-x.jsonl', 'gone', subagentRows('x', 10, 400));
  claudeLog(home, 'gone/subagents/agent-y.jsonl', 'gone', subagentRows('y', 10, 400));
  assert.equal((await scan(home)).totalSessions, 1);
  const facts = await collect(home);
  assert.deepEqual(totals(facts), [1, 1, 800, 1]);
  assert.deepEqual(facts.topPhrases, []);
}));

test('Claude: a forked session only counts for what it adds, whichever log is read first', async () => {
  const shared = [said('u1', at(10), '再试试'), reply('m1', at(10), 1000, { uuid: 'u2' }), said('u3', at(11), '再试试'), reply('m2', at(11), 2000, { uuid: 'u4' })];
  for (const forkIsOlder of [false, true]) {
    await withTmpDir(async (home) => {
      claudeLog(home, 'origin.jsonl', 'origin', [...shared, said('u5', at(12), '继续'), reply('m3', at(12), 4000, { uuid: 'u6' })]);
      claudeLog(home, 'fork.jsonl', 'fork', [...shared, said('u7', at(13), '继续'), reply('m4', at(13), 8000, { uuid: 'u8' })]);
      // Nothing of its own; the reply was even given a new record id
      claudeLog(home, 'idle.jsonl', 'idle', [shared[0], { ...shared[1], uuid: 'u9' }]);
      const time = (file, day) => fs.utimesSync(path.join(home, '.claude', 'projects', '-app', file), new Date(at(day)), new Date(at(day)));
      time('origin.jsonl', 14);
      time('fork.jsonl', forkIsOlder ? 13 : 15);
      time('idle.jsonl', 16);
      const record = JSON.stringify({ sessionId: 'o1', createdAt: ms(at(10)), providerHandleChain: [{ handle: { nativeId: 'idle' } }] });
      createSqliteDb(path.join(home, 'Library', 'Application Support', 'orca', 'agent-session-domain.db'), `
        CREATE TABLE agent_session_records (session_id TEXT, record_json TEXT);
        INSERT INTO agent_session_records VALUES ('o1', '${record}');`);

      const facts = await collect(home);
      assert.deepEqual(totals(facts), [2, 4, 15000, 4]);
      assert.deepEqual(phrases(facts), { 再试试: 2, 继续: 2 });
      assert.deepEqual(facts.agents.map((a) => a.id), ['claude'], 'Orca must still recognise the copy as a Claude session');
    });
  }
});

test('Claude: one session kept in two places is put together, not dropped or doubled', () => withTmpDir(async (home) => {
  const first = [said('u1', at(10), 'a1'), reply('m1', at(10), 1000, { uuid: 'u2' })];
  claudeLog(home, 's.jsonl', 's', first);
  writeJsonl(path.join(home, '.claude-work', 'projects', '-app', 's.jsonl'),
    [...first, said('u3', at(11), 'a2'), reply('m2', at(11), 500, { uuid: 'u4' })].map((r) => ({ sessionId: 's', cwd: '/x/app', ...r })));
  assert.deepEqual(totals(await collect(home)), [1, 2, 1500, 2]);
}));

test('Antigravity: scan and collect agree, and subagents belong to their conversation', async () => {
  const rows = (list) => list.map(([id, parent, day]) => `('${id}', '["file:///x/app"]', '${at(day)}', 4, '${parent}')`).join(',');
  const build = (home, list) => createSqliteDb(path.join(home, '.gemini', 'antigravity', 'conversation_summaries.db'), `
    CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, last_modified_time TEXT, step_count INTEGER, parent_conversation_id TEXT);
    INSERT INTO conversation_summaries VALUES ${rows(list)};`);

  // No brain folder at all: the summaries are everything there is
  await withTmpDir(async (home) => {
    build(home, [['main', '', 10], ['sub', 'main', 11], ['subsub', 'sub', 12], ['other', '', 10], ['orphan', 'deleted', 10], ['x', 'y', 10], ['y', 'x', 10]]);
    assert.equal((await scan(home)).totalSessions, 5);
    const facts = await collect(home);
    assert.deepEqual([facts.summary.totalSessions, facts.summary.activeDays], [5, 3]);
  });

  await withTmpDir(async (home) => {
    build(home, [['main', '', 10], ['sub', 'main', 11]]);
    const log = (id, day, model, tokens) => writeJsonl(path.join(home, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), [
      { type: 'USER_INPUT', created_at: at(day), content: id },
      { type: 'USER_INPUT', created_at: at(day), content: id },
      { type: 'PLANNER_RESPONSE', created_at: at(day), model, input_tokens: tokens, output_tokens: 0 },
    ]);
    log('main', 10, 'big', 100);
    log('sub', 11, 'small', 900);
    const facts = await collect(home);
    assert.deepEqual(totals(facts), [1, 2, 1000, 2]);
    assert.deepEqual(facts.summary.heaviestTokenDay, { date: '2026-08-11', sessions: 1, tokens: 900 });
    assert.equal(facts.agents[0].model, 'big');
    assert.deepEqual(phrases(facts), { main: 2 });
  });
});

test('Codex: a session across New Year only brings the tokens and turns of this year', () => withTmpDir(async (home) => {
  const used = (timestamp, total) => ({ type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total } } } });
  const asked = (timestamp) => ({ type: 'response_item', timestamp, payload: { role: 'user', content: [{ text: 'go' }] } });
  const file = (id) => path.join(home, '.codex', 'sessions', `rollout-${id}.jsonl`);

  writeJsonl(file('before'), [ // begun in 2025, known from its log only
    { type: 'session_meta', timestamp: '2025-12-30T03:00:00Z', payload: { id: 'before', cwd: '/x/app' } },
    asked('2025-12-30T03:01:00Z'), used('2025-12-30T03:02:00Z', 1000000),
    asked('2026-01-05T03:01:00Z'), used('2026-01-05T03:02:00Z', 1200000),
  ]);
  writeJsonl(file('after'), [used('2026-12-30T03:00:00Z', 5000), used('2027-01-02T03:00:00Z', 95000)]);
  createSqliteDb(path.join(home, '.codex', 'state_5.sqlite'), `
    CREATE TABLE threads (id TEXT, cwd TEXT, created_at_ms INTEGER, updated_at_ms INTEGER, rollout_path TEXT, tokens_used INTEGER);
    INSERT INTO threads VALUES ('after', '/x/app', ${ms('2026-12-30T03:00:00Z')}, ${ms('2027-01-02T03:00:00Z')}, '${file('after')}', 95000);`);

  const facts = await collect(home);
  assert.deepEqual(totals(facts), [2, 2, 205000, 2]);
  assert.deepEqual(facts.summary.heaviestTokenDay, { date: '2026-01-05', sessions: 1, tokens: 200000 });
}));

test('OpenCode: tokens fall on the days the replies were written', () => withTmpDir(async (home) => {
  const tokens = (n) => ({ input: n / 2, output: 0, reasoning: 0, cache: { read: n / 2, write: 0 } });
  const v1 = (sid, iso, role, n) => `('${sid}', ${ms(iso)}, '${JSON.stringify({ role, ...(n ? { tokens: tokens(n) } : {}) })}')`;
  const v2 = (sid, iso, type, data) => `('${sid}', '${type}', ${ms(iso)}, '${JSON.stringify(data)}')`;
  createSqliteDb(path.join(home, '.local', 'share', 'opencode', 'opencode.db'), `
    CREATE TABLE session (id TEXT, directory TEXT, time_created INTEGER, cost REAL, tokens_input INTEGER, tokens_cache_read INTEGER);
    INSERT INTO session VALUES
      ('old', '/x/app', ${ms(at(1))}, 0, 450, 450),
      ('new', '/x/app', ${ms(at(1))}, 0, 5000, 5000),
      ('silent', '/x/app', ${ms(at(5))}, 0, 9000000, 0),
      ('oneday', '/x/app', ${ms(at(7))}, 0, 70, 0),
      ('newyear', '/x/app', ${ms('2026-12-30T03:00:00Z')}, 8, 200, 200);
    CREATE TABLE message (session_id TEXT, time_created INTEGER, data TEXT);
    INSERT INTO message VALUES
      ${v1('old', at(1), 'user')}, ${v1('old', at(1), 'assistant', 100)}, ${v1('old', at(3), 'user')}, ${v1('old', at(3), 'assistant', 800)},
      ${v1('new', at(1), 'user')}, ${v1('new', at(1), 'assistant', 10000)},
      ${v1('silent', at(5), 'user')}, ${v1('silent', at(6), 'user')},
      ${v1('oneday', at(7), 'user')},
      ${v1('newyear', '2026-12-30T03:00:00Z', 'assistant', 100)}, ${v1('newyear', '2027-01-02T03:00:00Z', 'assistant', 300)};
    CREATE TABLE session_message (session_id TEXT, type TEXT, time_created INTEGER, data TEXT);
    INSERT INTO session_message VALUES
      ${v2('new', at(1), 'user', { text: 'hi' })}, ${v2('new', at(1), 'assistant', { tokens: tokens(4000) })}, ${v2('new', at(2), 'assistant', { tokens: tokens(6000) })},
      ${v2('new', at(2), 'assistant', { tokens: 'n/a' })}, ('new', 'assistant', ${ms(at(2))}, 'not json');`);

  const facts = await collect(home);
  const { summary } = facts;
  assert.equal(facts.warnings, undefined);
  assert.deepEqual(summary.heaviestTokenDay, { date: '2026-08-02', sessions: 1, tokens: 6000 }, 'days nobody can tell apart must not win');
  assert.equal(summary.totalTokens, 900 + 10000 + 9000000 + 70 + 100, 'the total keeps everything but next year');
  assert.equal(summary.estimatedCostUsd, 2);
  assert.deepEqual(facts.heatmap.filter((d) => d.total).map((d) => d.date.slice(5)), ['08-01', '08-02', '08-03', '08-05', '08-06', '08-07', '12-30']);
}));

test('the longest streak has dates, and the built-in milestones use them', () => withTmpDir(async (home) => {
  const run = async (days) => {
    fs.rmSync(path.join(home, '.claude'), { recursive: true, force: true });
    if (days.length) claudeSession(home, 's', '/x/app', days.map((d) => [at(d), 'hi']));
    return collect(home);
  };
  const streak = async (days) => { const { summary: s } = await run(days); return [s.longestStreak, s.streakRange]; };
  assert.deepEqual(await streak([]), [0, null]);
  assert.deepEqual(await streak([10]), [1, { start: '2026-08-10', end: '2026-08-10' }]);
  assert.deepEqual(await streak([10, 11, 14, 15, 16, 20, 21, 22]), [3, { start: '2026-08-14', end: '2026-08-16' }]);

  const { moments } = buildDefaultInsights(await run([10, 14, 15, 16]));
  assert.ok(moments.length <= 3);
  assert.deepEqual(moments.find((m) => /不断档/.test(m.title))?.date, '2026-08-14 至 08-16');
}));

test('an empty entry among the milestones does not take the page down', () => withTmpDir(async (home) => {
  claudeSession(home, 's', '/x/app', [[at(10), 'hi']]);
  const facts = await collect(home);
  const titles = (moments) => {
    const page = loadPage(facts, { moments });
    return page.CARDS.moments.build(page.SHAPES.wide).rows.map((r) => r.item.title);
  };
  assert.deepEqual([...titles([null, { date: '2026-08-10', title: '开工' }, 'text'])], ['开工']);
  assert.ok(titles([null]).length > 0, 'with nothing usable the built-in ones are shown');
}));

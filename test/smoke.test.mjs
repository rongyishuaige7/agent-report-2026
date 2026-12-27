import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { detectSensitivity } from '../src/privacy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/cli.mjs');

function createSqliteDb(dbPath, statements) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const py = [
    'import sqlite3, sys',
    'con = sqlite3.connect(sys.argv[1])',
    'con.executescript(sys.argv[2])',
    'con.commit()',
    'con.close()',
  ].join('\n');
  execFileSync('python3', ['-c', py, dbPath, statements], { stdio: 'inherit' });
}

function createGitRepo(repoDir, commits) {
  fs.mkdirSync(repoDir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Test Dev'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: repoDir });

  for (const c of commits) {
    fs.writeFileSync(path.join(repoDir, c.file), c.content, 'utf8');
    execFileSync('git', ['add', c.file], { cwd: repoDir });
    execFileSync('git', ['commit', '-q', '-m', c.message], {
      cwd: repoDir,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: c.date,
        GIT_COMMITTER_DATE: c.date,
      },
    });
  }
}

function buildFixtureHome(root) {
  // Real temporary Git repos: one public (should be counted), one excluded (must NOT be counted)
  const publicRepo = path.join(root, 'oss', 'agent-report-2026');
  createGitRepo(publicRepo, [
    {
      file: 'index.js',
      content: 'console.log("hello");\nconsole.log("world");\n',
      message: 'feat: bootstrap\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
      date: '2026-08-15T10:00:00+08:00',
    },
    {
      file: 'readme.txt',
      content: 'line1\nline2\nline3\n',
      message: 'docs: add readme',
      date: '2026-08-16T11:00:00+08:00',
    },
  ]);

  const excludedRepo = path.join(root, 'private', 'stealth-quant-engine');
  createGitRepo(excludedRepo, [
    {
      file: 'alpha.py',
      content: 'x = 1\ny = 2\nz = 3\nw = 4\n',
      message: 'secret strategy commit',
      date: '2026-08-17T12:00:00+08:00',
    },
  ]);

  const agyWorkRepo = path.join(root, 'work', 'acmecorp', 'agy-real-repo');
  fs.mkdirSync(agyWorkRepo, { recursive: true });

  // 1. Claude Code JSONL
  const claudeDir1 = path.join(root, '.claude', 'projects', '-tmp-work-secret-clearing');
  fs.mkdirSync(claudeDir1, { recursive: true });
  fs.writeFileSync(
    path.join(claudeDir1, 'sess-c1.jsonl'),
    [
      JSON.stringify({
        type: 'user',
        sessionId: 'sess-c1',
        cwd: '/Users/dev/work/acmecorp/secret-clearing',
        timestamp: '2026-08-14T18:30:00.000Z',
        message: { role: 'user', content: '再试试' },
      }),
      JSON.stringify({
        type: 'user',
        sessionId: 'sess-c1',
        cwd: '/Users/dev/work/acmecorp/secret-clearing',
        timestamp: '2026-08-14T18:30:30.000Z',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'ok' }] },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-c1',
        cwd: '/Users/dev/work/acmecorp/secret-clearing',
        timestamp: '2026-08-14T18:31:00.000Z',
        message: {
          id: 'msg-1',
          model: 'claude-opus-4-6',
          usage: { input_tokens: 10000, output_tokens: 2500, cache_read_input_tokens: 30000 },
        },
      }),
      JSON.stringify({
        type: 'cost-state',
        sessionId: 'sess-c1',
        totalCostUSD: 4.5,
        totalLinesAdded: 120,
        totalLinesRemoved: 30,
      }),
    ].join('\n') + '\n'
  );

  const claudeDir2 = path.join(root, '.claude', 'projects', '-tmp-oss-agent-report-2026');
  fs.mkdirSync(claudeDir2, { recursive: true });
  fs.writeFileSync(
    path.join(claudeDir2, 'sess-c2.jsonl'),
    [
      JSON.stringify({
        type: 'user',
        sessionId: 'sess-c2',
        cwd: publicRepo,
        timestamp: '2026-08-15T16:10:00.000Z',
        message: { role: 'user', content: '再试试' },
      }),
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-c2',
        cwd: publicRepo,
        timestamp: '2026-08-15T16:11:00.000Z',
        message: {
          id: 'msg-2',
          model: 'claude-opus-4-6',
          usage: { input_tokens: 5000, output_tokens: 1200, cache_read_input_tokens: 15000 },
        },
      }),
    ].join('\n') + '\n'
  );

  // 2. Codex state_5.sqlite + thread_history_1.sqlite
  createSqliteDb(
    path.join(root, '.codex', 'state_5.sqlite'),
    `
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        cwd TEXT,
        created_at INTEGER,
        created_at_ms INTEGER,
        tokens_used INTEGER,
        model TEXT,
        git_origin_url TEXT,
        first_user_message TEXT
      );
      INSERT INTO threads VALUES (
        't-1',
        '${excludedRepo.replace(/'/g, "''")}',
        1787000000,
        1787000000000,
        85000,
        'gpt-5.3-codex',
        'git@internal.corp.local:quant/stealth.git',
        'fix AcmeCorpPay bug'
      );
    `
  );
  createSqliteDb(
    path.join(root, '.codex', 'thread_history_1.sqlite'),
    `
      CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT);
      INSERT INTO thread_turns VALUES ('t-1', '1'), ('t-1', '2'), ('t-1', '3');
    `
  );

  // 3. Antigravity conversation_summaries.db (real workspace_uris) + transcript.jsonl
  const agyBase = path.join(root, '.gemini', 'antigravity-cli-ultra', 'antigravity-cli');
  createSqliteDb(
    path.join(agyBase, 'conversation_summaries.db'),
    `
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        workspace_uris TEXT,
        last_modified_time TEXT,
        step_count INTEGER,
        parent_conversation_id TEXT
      );
      INSERT INTO conversation_summaries VALUES (
        'conv-agy-1',
        '["file://${agyWorkRepo.replace(/'/g, "''")}"]',
        '2026-08-16T17:20:00Z',
        12,
        ''
      );
      INSERT INTO conversation_summaries VALUES (
        'conv-agy-summary-only',
        '["file://${publicRepo.replace(/'/g, "''")}"]',
        '2026-08-18T09:10:00Z',
        8,
        ''
      );
    `
  );

  const agyLogDir = path.join(agyBase, 'brain', 'conv-agy-1', '.system_generated', 'logs');
  fs.mkdirSync(agyLogDir, { recursive: true });
  fs.writeFileSync(
    path.join(agyLogDir, 'transcript.jsonl'),
    [
      JSON.stringify({
        type: 'USER_INPUT',
        created_at: '2026-08-16T17:20:00Z',
        content: '检查一下 AcmeCorpPay 接口',
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        created_at: '2026-08-16T17:21:00Z',
        input_tokens: 8000,
        output_tokens: 3000,
        cache_read_tokens: 24000,
      }),
    ].join('\n') + '\n'
  );

  // 4. Cursor ai-code-tracking.db
  createSqliteDb(
    path.join(root, '.cursor', 'ai-tracking', 'ai-code-tracking.db'),
    `
      CREATE TABLE conversation_summaries (
        conversationId TEXT, model TEXT, mode TEXT, updatedAt INTEGER
      );
      INSERT INTO conversation_summaries VALUES ('cur-1', 'claude-sonnet', 'composer', 1787100000000);
      CREATE TABLE scored_commits (
        commitDate INTEGER, scoredAt INTEGER, linesAdded INTEGER,
        tabLinesAdded INTEGER, composerLinesAdded INTEGER, humanLinesAdded INTEGER, v2AiPercentage REAL
      );
      INSERT INTO scored_commits VALUES (1787100000000, 1787100000000, 100, 20, 50, 30, 70.0);
    `
  );

  // 5. OpenCode opencode.db (legacy session + modern session_v2 + session_message)
  createSqliteDb(
    path.join(root, '.local', 'share', 'opencode', 'opencode.db'),
    `
      CREATE TABLE session (
        id TEXT, directory TEXT, time_created INTEGER, model TEXT, cost REAL,
        tokens_input INTEGER, tokens_output INTEGER, tokens_cache_read INTEGER,
        summary_additions INTEGER, summary_deletions INTEGER
      );
      INSERT INTO session VALUES ('oc-1', '${publicRepo.replace(/'/g, "''")}', 1787200000000, 'gemini-pro', 1.25, 4000, 1000, 12000, 40, 10);

      CREATE TABLE session_v2 (
        id TEXT, directory TEXT, time_created INTEGER, model TEXT, cost REAL,
        tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER,
        tokens_cache_read INTEGER, tokens_cache_write INTEGER
      );
      INSERT INTO session_v2 VALUES (
        'oc-2',
        '${publicRepo.replace(/'/g, "''")}',
        1787250000000,
        '{"id":"MiniMax-M2.7","providerID":"minimax","variant":"default"}',
        0.8, 3000, 1500, 500, 8000, 1000
      );

      CREATE TABLE session_message (
        id TEXT, session_id TEXT, type TEXT, data TEXT
      );
      INSERT INTO session_message VALUES
        ('m-1', 'oc-2', 'user', '{"text":"再试试"}'),
        ('m-2', 'oc-2', 'user', '{"text":"看看 AcmeCorpPay 日志"}'),
        ('m-3', 'oc-2', 'assistant', '{"text":"ok"}');
    `
  );

  // 6. DSH multi-frame concatenated session.v4.jsonl.zstd (tests multi-frame zstd, (turn,step) dedup, retry rollback, fork seed skipping, non-user injection filtering, blank session skip)
  const dshSessDir = path.join(root, '.dsh', 'sessions', '--oss-agent-report-2026--', 'dsh-sess-1');
  fs.mkdirSync(dshSessDir, { recursive: true });
  const dshFrames = [
    JSON.stringify({ type: 'session', id: 'dsh-sess-1', createdAt: '2026-08-19T14:00:00.000Z', cwd: publicRepo, parentSession: 'parent-0', seedLength: 2 }) + '\n',
    [
      // seq 0 & 1 are inherited parent history (MUST be skipped!)
      JSON.stringify({ type: 'user/message', seq: 0, time: 1787148000000, data: { role: 'user', source: { kind: 'user' }, content: 'inherited prompt' } }),
      JSON.stringify({ type: 'assistant/message', seq: 1, time: 1787148001000, data: { turn: 0, step: 0, usage: { inputTokens: 999999, outputTokens: 999999, cacheReadTokens: 999999 } } }),
      // seq >= 2: real session events
      JSON.stringify({ type: 'request/header', seq: 2, time: 1787148002000, data: { header: { config: { model: 'cn:deepseek-v4.1-flash' } } } }),
      // runtime-context injection MUST NOT count as human turn
      JSON.stringify({ type: 'user/message', seq: 3, time: 1787148003000, data: { role: 'user', source: { kind: 'runtime-context' }, content: 'cwd snapshot' } }),
      JSON.stringify({ type: 'user/message', seq: 4, time: 1787148004000, data: { role: 'user', source: { kind: 'user' }, content: '再试试' } }),
    ].join('\n') + '\n',
    [
      // streaming chunk usage for (turn:1, step:0) -> will be replaced by final assistant/message usage for same (turn:1, step:0)
      JSON.stringify({ type: 'assistant/chunk', seq: 5, time: 1787148005000, data: { turn: 1, step: 0, chunk: { type: 'usage', usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000 } } } }),
      JSON.stringify({ type: 'assistant/message', seq: 6, time: 1787148006000, data: { turn: 1, step: 0, usage: { inputTokens: 2000, outputTokens: 1500, cacheReadTokens: 14000, cacheWriteTokens: 500, reasoningTokens: 400 } } }),
      // retried step (turn:1, step:1): first attempt rolled back by llm/retry-started
      JSON.stringify({ type: 'assistant/attempt', seq: 7, time: 1787148007000, data: { turn: 1, step: 1, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 8888, outputTokens: 8888 } } }] } }),
      JSON.stringify({ type: 'llm/retry-started', seq: 8, time: 1787148008000, data: { turn: 1, step: 1 } }),
    ].join('\n') + '\n',
  ];
  if (typeof zlib.zstdCompressSync === 'function') {
    const multiFrame = Buffer.concat(dshFrames.map((f) => zlib.zstdCompressSync(Buffer.from(f, 'utf8'))));
    fs.writeFileSync(path.join(dshSessDir, 'session.v4.jsonl.zstd'), multiFrame);
  } else {
    fs.writeFileSync(path.join(dshSessDir, 'session.jsonl'), dshFrames.join(''), 'utf8');
  }

  // Blank DSH session (0 usage, 0 turns) -> must be skipped in collect!
  const dshBlankDir = path.join(root, '.dsh', 'sessions', '--oss-agent-report-2026--', 'dsh-blank');
  fs.mkdirSync(dshBlankDir, { recursive: true });
  fs.writeFileSync(
    path.join(dshBlankDir, 'session.jsonl'),
    JSON.stringify({ type: 'session', id: 'dsh-blank', createdAt: '2026-08-19T15:00:00.000Z', cwd: publicRepo }) + '\n',
    'utf8'
  );

  // 7. Orca agent-session-domain.db (1 native hermes session + 1 duplicate claude handle that MUST be skipped)
  const orcaRecNative = JSON.stringify({
    sessionId: 'orca-hermes-1',
    provider: 'hermes',
    createdAt: 1787300000000,
    options: { model: 'hermes-pro' },
    location: { workspaceId: `ws-uuid::${publicRepo}` },
    providerHandleChain: [{ handle: { agent: 'hermes', nativeId: 'hermes-native-1', transport: 'acp' }, origin: 'created' }],
    lastTurn: { prompt: '直接提交' },
  });
  const orcaRecDup = JSON.stringify({
    sessionId: 'orca-dup-claude',
    provider: 'claude',
    createdAt: 1787305000000,
    options: { model: 'claude-opus-4-6' },
    location: { workspaceId: `ws-uuid::${publicRepo}` },
    providerHandleChain: [{ handle: { agent: 'claude', nativeId: 'sess-c1', transport: 'cli' }, origin: 'resumed' }],
    lastTurn: { prompt: 'duplicate should be ignored' },
  });
  createSqliteDb(
    path.join(root, 'Library', 'Application Support', 'orca', 'agent-session-domain.db'),
    `
      CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT);
      INSERT INTO agent_session_records VALUES ('orca-hermes-1', '${orcaRecNative.replace(/'/g, "''")}');
      INSERT INTO agent_session_records VALUES ('orca-dup-claude', '${orcaRecDup.replace(/'/g, "''")}');
      CREATE TABLE journal_ended_turn_counts (session_id TEXT, epoch INTEGER, count INTEGER);
      INSERT INTO journal_ended_turn_counts VALUES ('orca-hermes-1', 1, 2), ('orca-hermes-1', 2, 1);
    `
  );
}

test('full pipeline: AGY workspace resolution, Git stats, hard redaction, Chinese dual-poster render', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrapped-test-'));
  const fakeHome = path.join(tmpDir, 'home');
  const workDir = path.join(tmpDir, 'work');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  try {
    buildFixtureHome(fakeHome);

    // 1. Scan inventory
    const invPath = path.join(workDir, 'inventory.json');
    execFileSync(
      'node',
      [CLI_PATH, 'scan', '--year', '2026', '--tz', 'Asia/Shanghai', '--home', fakeHome, '--out', invPath],
      { encoding: 'utf8' }
    );
    const inv = JSON.parse(fs.readFileSync(invPath, 'utf8'));
    // 2 Claude + 1 Codex + 2 AGY + 1 Cursor + 2 OpenCode (session + session_v2) + 2 DSH (1 real + 1 blank header in fast scan) + 1 Orca (1 dup skipped) = 11
    assert.equal(inv.totalSessions, 11);
    assert.equal(inv.clients.length, 7);
    assert.equal(inv.clients.find((c) => c.id === 'opencode')?.sessions, 2);
    assert.equal(inv.clients.find((c) => c.id === 'dsh')?.sessions, 2);
    assert.equal(inv.clients.find((c) => c.id === 'orca')?.sessions, 1, 'Orca must deduplicate native Claude handle');

    // AGY workspace_uris should resolve real workspace directory name 'agy-real-repo' and flag it sensitive
    const agyProj = inv.projects.find((p) => p.name === 'agy-real-repo');
    assert.ok(agyProj, 'AGY real workspace from conversation_summaries.db must be resolved');
    assert.equal(agyProj.sensitive, true, 'agy-real-repo under /work/acmecorp should be flagged sensitive');

    // 2. Collect with hard privacy rules
    const privacyPath = path.join(workDir, 'privacy.json');
    fs.writeFileSync(
      privacyPath,
      JSON.stringify({
        projects: {
          'secret-clearing': { action: 'alias', alias: 'Project Obsidian' },
          'agy-real-repo': { action: 'alias', alias: '核心网关' },
          'stealth-quant-engine': { action: 'exclude' },
        },
        redactKeywords: ['AcmeCorpPay'],
        hideCost: false,
        keepExcludedTotals: true,
        preferredPoster: 'panorama',
      })
    );

    const factsPath = path.join(workDir, 'facts.json');
    execFileSync(
      'node',
      [
        CLI_PATH, 'collect',
        '--year', '2026',
        '--tz', 'Asia/Shanghai',
        '--home', fakeHome,
        '--config', privacyPath,
        '--out', factsPath,
      ],
      { encoding: 'utf8' }
    );

    const factsRaw = fs.readFileSync(factsPath, 'utf8');
    const facts = JSON.parse(factsRaw);

    // Zero-leak assertions
    assert.equal(factsRaw.includes('stealth-quant-engine'), false, 'excluded project leaked into facts.json');
    assert.equal(factsRaw.includes('secret-clearing'), false, 'aliased Claude project leaked into facts.json');
    assert.equal(factsRaw.includes('agy-real-repo'), false, 'aliased AGY project leaked into facts.json');
    assert.equal(factsRaw.includes('AcmeCorpPay'), false, 'redacted keyword leaked into facts.json');
    assert.ok(facts.projects.some((p) => p.displayName === '核心网关'), 'AGY alias should be present');

    // Git stats assertions: only publicRepo (2 commits, 5 lines added, 1 AI co-authored = 50%), NOT excludedRepo!
    assert.equal(facts.summary.gitReposCount, 1, 'excluded git repo must not be scanned');
    assert.equal(facts.summary.gitCommits, 2);
    assert.equal(facts.summary.gitLinesAdded, 5);
    assert.equal(facts.summary.gitAiCoAuthoredCommits, 1);
    assert.equal(facts.summary.gitAiCommitRatioPct, 50);
    // tool_result wrapped as type=user and DSH inherited/runtime-context blocks must NOT inflate human turn counts:
    // 1(c1) + 1(c2) + 3(codex) + 1(agy1) + 4(agy2 summary 8/2) + 1(cursor) + 1(oc-1) + 2(oc-2 session_message) + 1(dsh) + 3(orca journal) = 18
    assert.equal(facts.summary.totalTurns, 18, 'Claude tool_result and DSH inherited/context blocks must not count as human turns');
    assert.equal(facts.agents.find((a) => a.id === 'dsh')?.sessions, 1, 'blank DSH session must be filtered out in collect');
    assert.equal(facts.agents.find((a) => a.id === 'dsh')?.model, 'deepseek-v4.1-flash');
    // 2000 uncached + 1500 output + 14000 cacheRead + 500 cacheWrite = 18000 (reasoningTokens NOT double-added, retried attempt rolled back, inherited skipped)
    assert.equal(facts.agents.find((a) => a.id === 'dsh')?.tokens, 18000);
    assert.equal(facts.agents.find((a) => a.id === 'orca')?.sessions, 1);
    assert.equal(facts.agents.find((a) => a.id === 'orca')?.model, 'hermes-pro');
    assert.equal(facts.agents.find((a) => a.id === 'opencode')?.sessions, 2);

    // 3. Render Chinese dual-poster HTML + versioned non-overwrite check
    const outHtml = path.join(workDir, 'agent-report-2026.html');
    execFileSync('node', [CLI_PATH, 'render', '--facts', factsPath, '--out', outHtml], { encoding: 'utf8' });
    execFileSync('node', [CLI_PATH, 'render', '--facts', factsPath, '--out', outHtml], { encoding: 'utf8' });
    assert.ok(fs.existsSync(outHtml));
    assert.ok(fs.existsSync(path.join(workDir, 'agent-report-2026-v2.html')));

    const html = fs.readFileSync(outHtml, 'utf8');
    assert.equal(html.includes('stealth-quant-engine'), false);
    assert.equal(html.includes('agy-real-repo'), false);
    assert.equal(html.includes('AcmeCorpPay'), false);
    assert.equal(html.includes('年度全景长图'), true);
    assert.equal(html.includes('精选战绩卡片'), true);

    const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]);
    assert.ok(scripts.length >= 2, 'HTML should contain FOUC and main inline scripts');
    scripts.forEach((code, idx) => {
      const jsTmp = path.join(workDir, `check-${idx}.js`);
      fs.writeFileSync(jsTmp, code);
      execFileSync('node', ['--check', jsTmp], { stdio: 'inherit' });
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3-step fast path: default isolated output dir, CLI privacy flags, ID stability, and --insights-stdin', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrapped-fast-'));
  const fakeHome = path.join(tmpDir, 'home');
  const workDir = path.join(tmpDir, 'work');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  try {
    buildFixtureHome(fakeHome);
    const expectedOutDir = path.join(fakeHome, 'agent-report-2026-output');

    // 1. scan without --out writes to <home>/agent-report-2026-output/inventory.json and prints topProjects
    const scanStdout = execFileSync(
      'node',
      [CLI_PATH, 'scan', '--year', '2026', '--tz', 'Asia/Shanghai', '--home', fakeHome],
      { encoding: 'utf8' }
    );
    const scanOut = JSON.parse(scanStdout);
    assert.equal(scanOut.ok, true);
    assert.equal(scanOut.out, path.join(expectedOutDir, 'inventory.json'));
    assert.ok(Array.isArray(scanOut.topProjects) && scanOut.topProjects.length >= 4);

    const stealthItem = scanOut.topProjects.find((p) => p.name === 'stealth-quant-engine');
    const agyItem = scanOut.topProjects.find((p) => p.name === 'agy-real-repo');
    assert.ok(stealthItem && agyItem, 'scan stdout topProjects should include fixture workspaces');
    assert.equal(agyItem.sensitive, true);

    // 2. collect using ONLY CLI flags (by scan ID + repeated --alias + --key=val) without privacy.json
    const collectStdout = execFileSync(
      'node',
      [
        CLI_PATH, 'collect',
        '--year=2026',
        '--tz', 'Asia/Shanghai',
        '--home', fakeHome,
        '--exclude', stealthItem.id,
        '--alias', 'secret-clearing=Project Obsidian',
        '--alias', `${agyItem.id}=核心网关`,
        '--redact', 'AcmeCorpPay',
        '--poster=card',
        '--hide-cost',
      ],
      { encoding: 'utf8' }
    );
    const collectOut = JSON.parse(collectStdout);
    assert.equal(collectOut.ok, true);
    assert.equal(collectOut.out, path.join(expectedOutDir, 'facts.json'));
    assert.ok(collectOut.brief, 'collect stdout must include compact brief');
    assert.equal('heatmap' in collectOut.brief, false, 'brief must omit 365-day heatmap');
    assert.equal('hourly' in collectOut.brief, false, 'brief must omit 24h array');
    assert.equal(collectStdout.trim().includes('\n'), false, 'non-TTY collect stdout must be compact single-line JSON');
    assert.equal(collectOut.brief.projects.some((p) => 'displayPath' in p || 'isRedacted' in p || 'sensitive' in p), false, 'brief.projects must omit redundant path/flag fields');
    assert.equal(collectOut.brief.agents.some((a) => 'color' in a), false, 'brief.agents must omit UI color hex');
    assert.equal(collectOut.brief.summary.estimatedCostUsd, null);
    assert.equal(collectOut.brief.privacySummary.hideCost, true);
    assert.equal(collectOut.brief.privacySummary.preferredPoster, 'card');
    assert.equal(collectOut.brief.summary.gitReposCount, 1, 'ID-based --exclude must exclude stealth repo from Git');
    assert.equal(collectOut.brief.summary.gitCommits, 2);

    const factsRaw = fs.readFileSync(collectOut.out, 'utf8');
    assert.equal(factsRaw.includes('stealth-quant-engine'), false);
    assert.equal(factsRaw.includes('secret-clearing'), false);
    assert.equal(factsRaw.includes('agy-real-repo'), false);
    assert.equal(factsRaw.includes('AcmeCorpPay'), false);
    assert.ok(collectOut.brief.projects.some((p) => p.displayName === '核心网关'));
    assert.ok(collectOut.brief.projects.some((p) => p.displayName === 'Project Obsidian'));

    // 3. render via --insights-stdin using default isolated paths
    const customInsights = JSON.stringify({
      personaTitle: '管道直出测试称号',
      verdict: '三步极速流程验证通过。',
      promptStyleHeadline: '短促精准',
      promptStyleNote: '指令平均字数少，直奔结果。',
      moments: [{ date: '2026-08-15', title: '极速出片', desc: '零文件读盘直出离线报告。' }],
      nextYearTip: '保持高信噪比协作。',
    });
    const renderStdout = execFileSync(
      'node',
      [CLI_PATH, 'render', '--home', fakeHome, '--insights-stdin'],
      { encoding: 'utf8', input: customInsights }
    );
    const renderOut = JSON.parse(renderStdout);
    assert.equal(renderOut.ok, true);
    assert.equal(renderOut.out, path.join(expectedOutDir, 'agent-report-2026.html'));
    assert.ok(typeof renderOut.openCommand === 'string' && renderOut.openCommand.includes(renderOut.out));

    const html = fs.readFileSync(renderOut.out, 'utf8');
    assert.equal(html.includes('管道直出测试称号'), true);
    assert.equal(html.includes('stealth-quant-engine'), false);
    assert.equal(html.includes('agy-real-repo'), false);
    assert.equal(html.includes('AcmeCorpPay'), false);

    const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]);
    assert.ok(scripts.length >= 2);
    scripts.forEach((code, idx) => {
      const jsTmp = path.join(workDir, `fast-check-${idx}.js`);
      fs.writeFileSync(jsTmp, code);
      execFileSync('node', ['--check', jsTmp], { stdio: 'inherit' });
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('--auto-safe automatically aliases all sensitive workspaces without leaking real names', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrapped-autosafe-'));
  const fakeHome = path.join(tmpDir, 'home');
  const outPath = path.join(tmpDir, 'facts.json');
  fs.mkdirSync(fakeHome, { recursive: true });

  try {
    buildFixtureHome(fakeHome);
    const stdout = execFileSync(
      'node',
      [CLI_PATH, 'collect', '--year', '2026', '--tz', 'Asia/Shanghai', '--home', fakeHome, '--auto-safe', '--no-git', '--out', outPath],
      { encoding: 'utf8' }
    );
    const res = JSON.parse(stdout);
    const raw = fs.readFileSync(outPath, 'utf8');
    assert.equal(raw.includes('secret-clearing'), false, '--auto-safe must alias sensitive secret-clearing');
    assert.equal(raw.includes('stealth-quant-engine'), false, '--auto-safe must alias sensitive stealth-quant-engine');
    assert.equal(raw.includes('agy-real-repo'), false, '--auto-safe must alias sensitive agy-real-repo');
    assert.ok(res.brief.projects.some((p) => p.displayName === 'agent-report-2026' && p.action === 'public'));
    assert.equal(res.brief.projects.filter((p) => p.action === 'alias').length, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('strict privacy validation fails loudly on unknown keys or missing config files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrapped-validate-'));
  const fakeHome = path.join(tmpDir, 'home');
  const badCfg = path.join(tmpDir, 'bad-privacy.json');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.writeFileSync(badCfg, JSON.stringify({ excludeProjects: ['p1'] }), 'utf8');

  try {
    assert.throws(
      () => execFileSync('node', [CLI_PATH, 'collect', '--home', fakeHome, '--config', badCfg, '--no-git'], { encoding: 'utf8', stdio: 'pipe' }),
      (err) => err.status !== 0 && /Unknown privacy config key.*excludeProjects/i.test(err.stderr || '')
    );

    assert.throws(
      () => execFileSync('node', [CLI_PATH, 'collect', '--home', fakeHome, '--config', path.join(tmpDir, 'missing.json'), '--no-git'], { encoding: 'utf8', stdio: 'pipe' }),
      (err) => err.status !== 0 && /not found/i.test(err.stderr || '')
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Chinese sensitive directory detection catches commercial/private paths without false positives', () => {
  assert.equal(detectSensitivity('/Users/dev/Desktop/跨境电商').sensitive, true);
  assert.equal(detectSensitivity('/Users/dev/docs/甲方合同归档').sensitive, true);
  assert.equal(detectSensitivity('/Users/dev/code/公司内部结算平台').sensitive, true);
  assert.equal(detectSensitivity('/Users/dev/私密账单').sensitive, true);
  assert.equal(detectSensitivity('/Users/dev/quant/实盘量化策略').sensitive, true);

  // Common non-sensitive Chinese & English project names must not be falsely flagged
  assert.equal(detectSensitivity('/Users/dev/Desktop/个人博客').sensitive, false);
  assert.equal(detectSensitivity('/Users/dev/Desktop/每日记事本').sensitive, false);
  assert.equal(detectSensitivity('/Users/dev/oss/agent-report-2026').sensitive, false);
});

test('demo report: every figure is counted from its own days, and the page needs no network', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrapped-demo-'));
  try {
    for (const [year, dayCount] of [[2026, 365], [2028, 366]]) {
      const out = path.join(tmpDir, `demo-${year}.html`);
      execFileSync('node', [CLI_PATH, 'demo', '--year', String(year), '--out', out], { encoding: 'utf8' });
      const html = fs.readFileSync(out, 'utf8');
      const { facts } = JSON.parse(html.match(/const PAYLOAD = (\{.*\});\n/)[1]);
      const { summary, heatmap, agents, hourly, projects } = facts;
      const sum = (list) => list.reduce((a, b) => a + b, 0);

      assert.equal(heatmap.length, dayCount);
      assert.equal(heatmap.filter((d) => d.total > 0).length, summary.activeDays);
      assert.equal(sum(heatmap.map((d) => d.total)), summary.totalSessions);
      assert.equal(sum(hourly), summary.totalSessions);
      assert.equal(sum(agents.map((a) => a.sessions)), summary.totalSessions);
      assert.equal(sum(agents.map((a) => a.tokens)), summary.totalTokens);
      assert.ok(heatmap.every((d) => sum(Object.values(d.byAgent)) === d.total), 'each day must equal the sum of its clients');
      assert.ok(sum(projects.map((p) => p.sessions)) <= summary.totalSessions, 'ranked projects cannot exceed the total');

      let run = 0;
      let longest = 0;
      for (const d of heatmap) {
        run = d.total > 0 ? run + 1 : 0;
        longest = Math.max(longest, run);
      }
      assert.equal(longest, summary.longestStreak);
      assert.equal(hourly.indexOf(Math.max(...hourly)), summary.peakHour);
      assert.equal(Math.max(...heatmap.map((d) => d.total)), summary.busiestDay.sessions);
      assert.equal(heatmap.find((d) => d.date === summary.busiestDay.date).total, summary.busiestDay.sessions);

      // The one link out belongs to the demo, and only a click follows it
      const remote = html.replace(/\n *if \(FACTS\.demo\) .*/, '').match(/(?:src|href)=["']https?:|url\(["']?https?:|@import|\bfetch\(|XMLHttpRequest|new WebSocket|sendBeacon/g);
      assert.equal(remote, null, 'a report must open offline and never call out');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('single-client smoke: pure Codex, pure OpenCode, pure DSH, and pure Orca each render cleanly', () => {
  const cases = [
    {
      name: 'codex-only',
      expectedId: 'codex',
      setup(home, repo) {
        createSqliteDb(
          path.join(home, '.codex', 'state_5.sqlite'),
          `CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, created_at_ms INTEGER, tokens_used INTEGER, model TEXT, first_user_message TEXT);
           INSERT INTO threads VALUES ('t-solo', '${repo.replace(/'/g, "''")}', 1787000000000, 42000, 'gpt-5.4', '继续');`
        );
      },
    },
    {
      name: 'opencode-only',
      expectedId: 'opencode',
      setup(home, repo) {
        createSqliteDb(
          path.join(home, '.local', 'share', 'opencode', 'opencode.db'),
          `CREATE TABLE session_v2 (id TEXT, directory TEXT, time_created INTEGER, model TEXT, tokens_input INTEGER, tokens_output INTEGER);
           INSERT INTO session_v2 VALUES ('oc-solo', '${repo.replace(/'/g, "''")}', 1787250000000, '{"id":"MiniMax-M2.7"}', 12000, 3000);
           CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, data TEXT);
           INSERT INTO session_message VALUES ('m1', 'oc-solo', 'user', '{"text":"继续"}'), ('m2', 'oc-solo', 'user', '{"text":"继续"}');`
        );
      },
    },
    {
      name: 'dsh-only',
      expectedId: 'dsh',
      setup(home, repo) {
        const dir = path.join(home, '.dsh', 'sessions', '--solo--', 's-1');
        fs.mkdirSync(dir, { recursive: true });
        const payload = [
          JSON.stringify({ type: 'session', id: 's-1', createdAt: '2026-08-20T10:00:00Z', cwd: repo }),
          JSON.stringify({ type: 'request/context', timestamp: '2026-08-20T10:00:01Z', data: { model: 'gpt-5.4' } }),
          JSON.stringify({ type: 'user/message', timestamp: '2026-08-20T10:00:02Z', data: { role: 'user', content: '继续' } }),
          JSON.stringify({ type: 'assistant/message', timestamp: '2026-08-20T10:00:05Z', data: { usage: { inputTokens: 2000, outputTokens: 800, totalTokens: 2800 } } }),
        ].join('\n') + '\n';
        if (typeof zlib.zstdCompressSync === 'function') {
          fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(payload, 'utf8')));
        } else {
          fs.writeFileSync(path.join(dir, 'session.jsonl'), payload, 'utf8');
        }
      },
    },
    {
      name: 'orca-only',
      expectedId: 'orca',
      setup(home, repo) {
        const rec = JSON.stringify({
          sessionId: 'o-solo',
          provider: 'hermes',
          createdAt: 1787300000000,
          options: { model: 'hermes-pro' },
          location: { workspaceId: `ws::${repo}` },
          providerHandleChain: [{ handle: { agent: 'hermes', nativeId: 'h-1' } }],
          lastTurn: { prompt: '继续' },
        });
        createSqliteDb(
          path.join(home, 'Library', 'Application Support', 'orca', 'agent-session-domain.db'),
          `CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT);
           INSERT INTO agent_session_records VALUES ('o-solo', '${rec.replace(/'/g, "''")}');`
        );
      },
    },
  ];

  for (const tc of cases) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `agent-wrapped-${tc.name}-`));
    const fakeHome = path.join(tmpDir, 'home');
    const repo = path.join(fakeHome, 'projects', 'solo-app');
    fs.mkdirSync(repo, { recursive: true });
    try {
      tc.setup(fakeHome, repo);
      const scanOut = JSON.parse(
        execFileSync('node', [CLI_PATH, 'scan', '--year', '2026', '--tz', 'Asia/Shanghai', '--home', fakeHome], { encoding: 'utf8' })
      );
      assert.equal(scanOut.totalSessions, 1, `${tc.name} scan should detect 1 session`);
      assert.equal(scanOut.clients.length, 1);
      assert.equal(scanOut.clients[0].id, tc.expectedId);

      const collectOut = JSON.parse(
        execFileSync('node', [CLI_PATH, 'collect', '--year', '2026', '--tz', 'Asia/Shanghai', '--home', fakeHome, '--no-git'], { encoding: 'utf8' })
      );
      assert.equal(collectOut.brief.agents.length, 1);
      assert.equal(collectOut.brief.projects[0].displayName, 'solo-app');

      const renderOut = JSON.parse(
        execFileSync('node', [CLI_PATH, 'render', '--home', fakeHome], { encoding: 'utf8' })
      );
      const html = fs.readFileSync(renderOut.out, 'utf8');
      assert.equal(html.includes('solo-app'), true);
      const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), (m) => m[1]);
      scripts.forEach((code, idx) => {
        const jsTmp = path.join(tmpDir, `solo-${idx}.js`);
        fs.writeFileSync(jsTmp, code);
        execFileSync('node', ['--check', jsTmp], { stdio: 'inherit' });
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('cross-day token attribution splits by event date, picks heaviestTokenDay, and reads real AGY model', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrapped-crossday-'));
  const fakeHome = path.join(tmpDir, 'home');
  const repo = path.join(fakeHome, 'projects', 'multi-day-app');
  fs.mkdirSync(repo, { recursive: true });

  try {
    // 1. Claude Code session spanning 2026-10-01 (10k tok) and 2026-10-02 (500k tok)
    const cDir = path.join(fakeHome, '.claude', 'projects', '-multi-day');
    fs.mkdirSync(cDir, { recursive: true });
    fs.writeFileSync(
      path.join(cDir, 'c-span.jsonl'),
      [
        JSON.stringify({ type: 'user', sessionId: 'c-span', cwd: repo, timestamp: '2026-10-01T02:00:00.000Z', message: { role: 'user', content: 'start' } }),
        JSON.stringify({ type: 'assistant', sessionId: 'c-span', cwd: repo, timestamp: '2026-10-01T02:01:00.000Z', message: { id: 'cm1', model: 'claude-opus-5-5', usage: { input_tokens: 8000, output_tokens: 2000 } } }),
        JSON.stringify({ type: 'assistant', sessionId: 'c-span', cwd: repo, timestamp: '2026-10-02T03:00:00.000Z', message: { id: 'cm2', model: 'claude-opus-5-5', usage: { input_tokens: 100000, output_tokens: 50000, cache_read_input_tokens: 350000 } } }),
      ].join('\n') + '\n'
    );

    // 2. Two tiny Antigravity sessions on 2026-10-01 (so 2026-10-01 has MORE sessions: 3 vs 0, but FEWER tokens!)
    //    and real model name in transcript.jsonl
    for (const id of ['ag-1', 'ag-2']) {
      const logDir = path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(
        path.join(logDir, 'transcript.jsonl'),
        [
          JSON.stringify({ type: 'USER_INPUT', created_at: '2026-10-01T05:00:00Z', cwd: repo, content: 'hi' }),
          JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-10-01T05:00:05Z', model: 'gemini-4-neon', input_tokens: 1000, output_tokens: 500 }),
        ].join('\n') + '\n'
      );
    }

    // 3. Multi-day Codex SQLite thread WITH rollout_path on disk (splits 200k on 10-01, 700k on 10-02)
    //    AND another multi-day Codex thread WITHOUT rollout_path (1M total: counted in totalTokens, NOT falsely dumped on 10-03!)
    const rolloutPath = path.join(fakeHome, '.codex', 'sessions', '2026', '10', 'rollout-t1.jsonl');
    fs.mkdirSync(path.dirname(rolloutPath), { recursive: true });
    fs.writeFileSync(
      rolloutPath,
      [
        JSON.stringify({ type: 'session_meta', timestamp: '2026-10-01T04:00:00Z', payload: { id: 'cx-with-rollout', cwd: repo, model: 'gpt-5.6' } }),
        JSON.stringify({ type: 'event_msg', timestamp: '2026-10-01T04:05:00Z', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 200000 } } } }),
        JSON.stringify({ type: 'event_msg', timestamp: '2026-10-02T04:05:00Z', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 900000 } } } }),
      ].join('\n') + '\n'
    );
    createSqliteDb(
      path.join(fakeHome, '.codex', 'state_5.sqlite'),
      `CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, created_at_ms INTEGER, updated_at_ms INTEGER, rollout_path TEXT, tokens_used INTEGER, model TEXT);
       INSERT INTO threads VALUES ('cx-with-rollout', '${repo.replace(/'/g, "''")}', 1790827200000, 1790913900000, '${rolloutPath.replace(/'/g, "''")}', 900000, 'gpt-5.6');
       INSERT INTO threads VALUES ('cx-no-rollout', '${repo.replace(/'/g, "''")}', 1791000000000, 1792000000000, '/nonexistent/rollout.jsonl', 5000000, 'gpt-5.6');`
    );

    const out = JSON.parse(
      execFileSync('node', [CLI_PATH, 'collect', '--year', '2026', '--tz', 'Asia/Shanghai', '--home', fakeHome, '--no-git'], { encoding: 'utf8' })
    );
    const s = out.brief.summary;

    // 2026-10-01 has 4 sessions (c-span + ag-1 + ag-2 + cx-with-rollout), so busiestDay is 2026-10-01
    assert.equal(s.busiestDay.date, '2026-10-01');
    assert.equal(s.busiestDay.sessions, 4);

    // 2026-10-02 has 500k (Claude) + 700k (Codex delta) = 1,200,000 tokens -> heaviestTokenDay is 2026-10-02!
    // And cx-no-rollout's 5,000,000 multi-day tokens MUST NOT falsely make 2026-10-03 the heaviest single day,
    // while still counting toward totalTokens (510k + 3k + 900k + 5000k = 6,413,000)!
    assert.equal(s.heaviestTokenDay.date, '2026-10-02');
    assert.equal(s.heaviestTokenDay.tokens, 1200000);
    assert.equal(s.totalTokens, 6413000);

    // AGY real model extracted from transcript.jsonl
    assert.equal(out.brief.agents.find((a) => a.name === 'Antigravity')?.model, 'gemini-4-neon');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../src/args.mjs';
import { scanInventory, collectFacts } from '../src/collectors/index.mjs';
import { mergeCliPrivacyFlags, validatePrivacyConfig, createNameScrubber, detectSensitivity } from '../src/privacy.mjs';
import { withTmpDir, claudeSession, blankDshSession, createSqliteDb, OPTS } from './helpers.mjs';

const CLI_PATH = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
const AT = '2026-08-10T03:00:00Z';

const collect = (homeDir, flags, inventory) =>
  collectFacts({ ...OPTS, homeDir, inventory, includeGit: false, privacy: mergeCliPrivacyFlags({}, flags) });

/** alpha-secret leads in scan (3 vs 2) and trails in collect (1 vs 2), so counting again renumbers it. */
function reorderingHome(home) {
  claudeSession(home, 's1', '/x/alpha-secret', [[AT, 'hi']]);
  claudeSession(home, 's2', '/x/beta-open', [[AT, 'hi']]);
  claudeSession(home, 's3', '/x/beta-open', [[AT, 'hi']]);
  blankDshSession(home, 'b1', '/x/alpha-secret');
  blankDshSession(home, 'b2', '/x/alpha-secret');
}

test('a project number always means the project scan printed next to it', () => withTmpDir(async (home) => {
  reorderingHome(home);
  const inventory = await scanInventory({ ...OPTS, homeDir: home });
  assert.deepEqual(inventory.projects.map((p) => [p.id, p.name]), [['p1', 'alpha-secret'], ['p2', 'beta-open']]);

  const facts = await collect(home, { exclude: 'p1' }, inventory);
  assert.deepEqual(facts.projects.map((p) => [p.id, p.displayName]), [['p2', 'beta-open']]);
  assert.equal(JSON.stringify(facts).includes('alpha-secret'), false);

  const aliased = await collect(home, { alias: 'P1' }, inventory);
  const hidden = aliased.projects.find((p) => p.id === 'p1');
  assert.equal(hidden.displayName, inventory.projects[0].suggestedAlias, 'the codename must be the one scan suggested');
}));

test('a rule that matches nothing stops the run', () => withTmpDir(async (home) => {
  reorderingHome(home);
  const inventory = await scanInventory({ ...OPTS, homeDir: home });
  await assert.rejects(collect(home, { exclude: 'p99' }, inventory), /No project matches: p99/);
  await assert.rejects(collect(home, { mask: 'alpha-secrt' }, inventory), /No project matches: alpha-secrt/);
  await assert.rejects(collect(home, { exclude: 'p1' }, null), /Run scan first/);
  const byName = await collect(home, { exclude: 'alpha-secret' }, null);
  assert.deepEqual(byName.projects.map((p) => p.displayName), ['beta-open']);
}));

test('projects that appeared after the scan get new numbers and are pointed out', () => withTmpDir(async (home) => {
  reorderingHome(home);
  const inventory = await scanInventory({ ...OPTS, homeDir: home });
  for (const id of ['n1', 'n2', 'n3', 'n4']) claudeSession(home, id, '/x/newcomer', [[AT, 'hi']]);
  const facts = await collect(home, { exclude: 'p1' }, inventory);
  assert.deepEqual(facts.projects.map((p) => [p.id, p.displayName]), [['p3', 'newcomer'], ['p2', 'beta-open']]);
  assert.match(facts.warnings.join('\n'), /Not in the scan list and kept public: p3/);
}));

test('a session carried over from last year still puts its project on the scan list', () => withTmpDir(async (home) => {
  claudeSession(home, 's1', '/x/long-runner', [['2025-12-30T03:00:00Z', 'hi'], [AT, 'hi']]);
  const file = path.join(home, '.claude', 'projects', '-long-runner', 's1.jsonl');
  fs.utimesSync(file, new Date(AT), new Date(AT));
  assert.deepEqual((await scanInventory({ ...OPTS, homeDir: home })).projects.map((p) => p.name), ['long-runner']);
  assert.deepEqual((await collect(home, {})).projects.map((p) => p.displayName), ['long-runner']);
}));

test('hidden names disappear from catchphrases and from the folders of public projects', () => withTmpDir(async (home) => {
  claudeSession(home, 's1', '/x/zeus-core', [[AT, '看看 zeus-core'], [AT, '看看 Zeus_Core'], [AT, '再试试'], [AT, '再试试']]);
  claudeSession(home, 's2', '/x/zeus-core/packages/site', [[AT, '部署zeuscore上线'], [AT, '部署zeuscore上线']]);

  const aliased = await collect(home, { alias: 'zeus-core=Project X' });
  assert.doesNotMatch(JSON.stringify(aliased), /zeus[-_ ]?core/i);
  assert.deepEqual(
    Object.fromEntries(aliased.topPhrases.map((p) => [p.text, p.count])),
    { '看看 Project X': 2, '部署Project X上线': 2, 再试试: 2 }
  );
  assert.equal(aliased.projects.find((p) => p.displayName === 'site').displayPath, '/x/Project X/packages/site');

  // An excluded project's own prompts are dropped, but other projects may still mention it
  for (const flags of [{ mask: 'zeus-core' }, { exclude: 'zeus-core' }]) {
    const facts = await collect(home, flags);
    assert.doesNotMatch(JSON.stringify(facts), /zeus[-_ ]?core/i);
    assert.ok(facts.topPhrases.some((p) => p.text === '部署██████上线'));
  }
}));

test('an excluded project leaves no catchphrases, and no totals when asked', () => withTmpDir(async (home) => {
  const later = '2026-08-11T03:00:00Z';
  claudeSession(home, 's1', '/x/open-tool', [[AT, '继续优化'], [AT, '继续优化']]);
  claudeSession(home, 's2', '/x/secret-deal', [[later, '收购蓝鲸公司'], [later, '收购蓝鲸公司'], [later, '收购蓝鲸公司']]);
  const numbers = ({ summary, agents }) => [summary.totalSessions, summary.totalTurns, summary.activeDays, agents[0].sessions];

  const all = await collect(home, {});
  assert.deepEqual(all.topPhrases.map((p) => p.text), ['收购蓝鲸公司', '继续优化']);

  const kept = await collect(home, { exclude: 'secret-deal' });
  assert.deepEqual(kept.topPhrases.map((p) => p.text), ['继续优化']);
  assert.equal(kept.summary.avgPromptLength, 4, 'its prompts must not shape the average either');
  assert.deepEqual(numbers(kept), numbers(all), 'totals keep it by default');

  const dropped = await collect(home, { exclude: 'secret-deal', 'drop-excluded-totals': true });
  assert.deepEqual(dropped.topPhrases.map((p) => p.text), ['继续优化']);
  assert.deepEqual(numbers(dropped), [1, 2, 1, 1]);
}));

test('the scrubber leaves longer words alone', () => {
  const scrub = createNameScrubber([
    { name: 'app', label: '' },
    { name: '网关', label: 'G' },
    { name: 'c++', label: '' },
    { name: '-', label: '' },
  ]);
  assert.equal(scrub('happy app, 核心网关2, c++ - apps'), 'happy ██████, 核心G2, ██████ - apps');
});

test('one client knowing the private Git remote is enough to flag the project', () => withTmpDir(async (home) => {
  claudeSession(home, 's1', '/x/tool', [[AT, 'hi']]);
  createSqliteDb(
    path.join(home, '.codex', 'state_5.sqlite'),
    `CREATE TABLE threads (id TEXT, cwd TEXT, created_at_ms INTEGER, git_origin_url TEXT);
     INSERT INTO threads VALUES ('t', '/x/tool', 1787000000000, 'git@git.acme.local:a/tool.git');`
  );
  const inventory = await scanInventory({ ...OPTS, homeDir: home });
  assert.equal(inventory.projects[0].sensitive, true);
  const facts = await collect(home, { 'auto-safe': true }, inventory);
  assert.equal(facts.projects[0].action, 'alias');
}));

test('mistyped options are refused, valid ones keep their meaning', () => {
  const refused = [
    [['collect', '--excludes', 'p1'], /Unknown option --excludes/],
    [['collect', '--exclude'], /--exclude needs a value/],
    [['collect', '--exclude', '--mask', 'p1'], /--exclude needs a value/],
    [['collect', '--exclude='], /--exclude needs a value/],
    [['collect', '--exclude', ' , '], /--exclude needs a value/],
    [['collect', '--exclude', 'p1,', 'p2'], /Unexpected argument "p2"/],
    [['collect', '--auto-safe=false'], /takes no value/],
    [['collect', '--poster', 'square'], /--poster expects/],
    [['collect', '--tz', 'Asia/Shangai'], /Unknown time zone/],
    [['collect', '--year', '26'], /--year expects/],
    [['scan', '--exclude', 'p1'], /does not apply to "scan"/],
  ];
  for (const [argv, message] of refused) assert.throws(() => parseArgs(argv), message, argv.join(' '));

  assert.deepEqual(
    parseArgs(['collect', '--no-git', '--exclude', 'p1,p2', '--exclude=p3', '--alias', 'p4=核心 网关', '--year=2026']),
    { command: 'collect', flags: { 'no-git': true, exclude: 'p1,p2,p3', alias: 'p4=核心 网关', year: '2026' } }
  );
  assert.equal(parseArgs(['collect', '--help']).command, 'help');
  assert.equal(parseArgs([]).command, 'help');
});

test('config files with a misspelt rule are refused', () => {
  assert.throws(() => validatePrivacyConfig({ projects: { foo: { actoin: 'exclude' } } }), /Invalid action/);
  assert.throws(() => validatePrivacyConfig({ projects: { foo: { action: 'alias', name: 'X' } } }), /Unknown key/);
  assert.throws(() => validatePrivacyConfig({ projects: ['foo'] }), /must be an object/);
  assert.throws(() => validatePrivacyConfig({ redactKeywords: 'foo' }), /must be an array/);
  validatePrivacyConfig({ projects: { foo: 'exclude', bar: { action: 'alias', alias: 'X' } }, redactKeywords: ['a'] });
});

test('CLI: a bad rule exits with an error and writes no facts', () => withTmpDir((home) => {
  reorderingHome(home);
  const run = (...args) => spawnSync('node', [CLI_PATH, ...args, '--year', '2026', '--home', home], { encoding: 'utf8' });
  const factsPath = path.join(home, 'agent-report-2026-output', 'facts.json');

  assert.equal(run('scan').status, 0);
  const bad = run('collect', '--no-git', '--exclude', 'p99');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /No project matches: p99/);
  assert.equal(fs.existsSync(factsPath), false);

  const good = run('collect', '--no-git', '--exclude', 'p1');
  assert.equal(good.status, 0, good.stderr);
  assert.equal(fs.readFileSync(factsPath, 'utf8').includes('alpha-secret'), false);
}));

test('a Git address flags a project for its server or its words, not for its folders', () => {
  const flagged = (remote, folder = '/Users/dev/code/app') => detectSensitivity(folder, remote).sensitive;
  const open = [
    '', 'https://github.com/me/app.git', 'git@github.com:me/app.git', 'ssh://git@ssh.github.com:443/me/app.git',
    'https://user:token@gitlab.com/me/app', 'https://github.com/work/app.git',
    '/Users/dev/work/app', 'file:///Users/dev/jobs/app.git', '../clients/app', 'C:\\work\\app', 'C:/work/app',
  ];
  for (const remote of open) assert.equal(flagged(remote), false, remote);
  const closed = [
    'https://git.example.io/team/app.git', 'git@10.0.0.8:team/app.git', 'ssh://git@code.example.io:2222/app.git', 'gitea:team/app.git',
    'https://git.example.io/mirrors/github.com/app.git', 'https://github.com.example.io/app.git', // only look public
    'https://github.com/acme-internal/app.git', 'git@github.com:big-bank/app.git',
  ];
  for (const remote of closed) assert.equal(flagged(remote), true, remote);
  assert.equal(flagged('https://github.com/me/app.git', '/Users/dev/work/app'), true, 'the folder of the project itself still counts');
});

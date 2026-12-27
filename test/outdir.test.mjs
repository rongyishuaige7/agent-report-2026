import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withTmpDir, claudeSession } from './helpers.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.mjs');
const OUT = 'agent-report-2026-output';
const skip = process.platform === 'win32' || process.getuid?.() === 0 ? 'needs folder permissions that apply to this user' : false;

/** A home folder with two projects and a separate folder the agent was started in. */
async function withWorkspace(fn) {
  await withTmpDir(async (dir) => {
    const home = path.join(dir, 'home');
    const cwd = path.join(dir, 'work');
    fs.mkdirSync(cwd, { recursive: true });
    claudeSession(home, 'a', '/w/zeus-core', [['2026-07-01T03:00:00Z', '看看日志'], ['2026-07-01T04:00:00Z', '继续']]);
    claudeSession(home, 'b', '/w/notes', [['2026-07-02T03:00:00Z', '继续']]);
    const run = (args, input) => {
      const r = spawnSync(process.execPath, [CLI, ...args, '--home', home], { cwd, input, encoding: 'utf8' });
      return { ...r, json: r.status === 0 ? JSON.parse(r.stdout) : null };
    };
    const lock = (folder) => fs.chmodSync(folder, 0o555);
    const unlock = (folder) => fs.chmodSync(folder, 0o755);
    try {
      await fn({ home, cwd: fs.realpathSync(cwd), run, lock, unlock });
    } finally {
      unlock(home);
      unlock(cwd);
    }
  });
}
const numberOf = (scan, name) => scan.json.topProjects.find((p) => p.name === name).id;

test('when the home folder is off limits all three steps work in the current folder, with no extra flags', { skip }, async () => {
  await withWorkspace(({ home, cwd, run, lock }) => {
    lock(home);
    const local = path.join(cwd, OUT);
    const scan = run(['scan', '--year', '2026']);
    assert.equal(scan.status, 0, scan.stderr);
    assert.equal(scan.json.out, path.join(local, 'inventory.json'));
    assert.ok(scan.json.warnings.some((w) => w.includes(local) && /not writable/.test(w)), 'the user is told where the files are');

    const collect = run(['collect', '--year', '2026', '--no-git', '--alias', `${numberOf(scan, 'zeus-core')}=Atlas`]);
    assert.equal(collect.status, 0, collect.stderr);
    assert.deepEqual(collect.json.brief.projects.map((p) => p.displayName).sort(), ['Atlas', 'notes']);

    const render = run(['render', '--insights-stdin'], JSON.stringify({ personaTitle: '夜班' }));
    assert.equal(render.status, 0, render.stderr);
    assert.equal(render.json.out, path.join(local, 'agent-report-2026.html'));
    assert.doesNotMatch(fs.readFileSync(render.json.out, 'utf8'), /zeus-core/);

    assert.equal(fs.readFileSync(path.join(local, '.gitignore'), 'utf8'), '*\n', 'report data stays out of the repository it lands in');
    assert.deepEqual(fs.readdirSync(local).sort(), ['.gitignore', 'agent-report-2026.html', 'facts.json', 'inventory.json']);
    assert.equal(fs.existsSync(path.join(home, OUT)), false);
  });
});

test('a step that leaves or enters the sandbox still uses the latest list and the latest data', { skip }, async () => {
  await withWorkspace(({ home, cwd, run, lock, unlock }) => {
    assert.equal('warnings' in run(['scan', '--year', '2026']).json, false, 'nothing to report when the usual folder works');
    // Since that first scan another project took over number 1
    const old = path.join(home, OUT, 'inventory.json');
    const stale = JSON.parse(fs.readFileSync(old, 'utf8'));
    stale.projects.forEach((p) => { p.id = p.id === 'p1' ? 'p2' : 'p1'; });
    fs.writeFileSync(old, JSON.stringify(stale));
    fs.utimesSync(old, new Date('2026-12-01'), new Date('2026-12-01'));

    lock(home);
    lock(path.join(home, OUT));
    const scan = run(['scan', '--year', '2026']);
    unlock(path.join(home, OUT));
    unlock(home);
    assert.equal(path.dirname(scan.json.out), path.join(cwd, OUT));

    const collect = run(['collect', '--year', '2026', '--no-git', '--exclude', numberOf(scan, 'zeus-core')]);
    assert.equal(collect.json.out, path.join(home, OUT, 'facts.json'));
    assert.deepEqual(collect.json.brief.projects.map((p) => p.displayName), ['notes'], 'the number means what the last scan printed');

    fs.writeFileSync(path.join(cwd, OUT, 'facts.json'), '{"year":2026,"projects":[]}');
    fs.utimesSync(path.join(cwd, OUT, 'facts.json'), new Date('2026-12-01'), new Date('2026-12-01'));
    assert.match(fs.readFileSync(run(['render']).json.out, 'utf8'), /"displayName":"notes"/, 'render takes the newer facts');
  });
});

test('with nowhere to write, the run stops at once and says what to do', { skip }, async () => {
  await withWorkspace(({ home, cwd, run, lock }) => {
    lock(home);
    lock(cwd);
    for (const command of ['scan', 'collect']) {
      const r = run([command, '--year', '2026']);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Cannot write to .*Nothing was saved.*--out/s);
    }
    const missing = run(['render']);
    assert.match(missing.stderr, /Facts file not found: .*Run collect first/);
  });
});

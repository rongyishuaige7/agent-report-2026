import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const OPTS = { year: 2026, timeZone: 'Asia/Shanghai' };

/** Runs fn with a throwaway directory and always cleans up, also after a failed assertion. */
export async function withTmpDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-report-test-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

export function createSqliteDb(dbPath, statements) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const py = 'import sqlite3, sys\ncon = sqlite3.connect(sys.argv[1])\ncon.executescript(sys.argv[2])\ncon.commit()\ncon.close()';
  execFileSync('python3', ['-c', py, dbPath, statements], { stdio: 'inherit' });
}

/** One Claude Code session; `prompts` is a list of [timestamp, text]. */
export function claudeSession(home, id, cwd, prompts, extraRows = []) {
  writeJsonl(path.join(home, '.claude', 'projects', `-${path.basename(cwd)}`, `${id}.jsonl`), [
    ...prompts.map(([timestamp, content]) => ({ type: 'user', sessionId: id, cwd, timestamp, message: { role: 'user', content } })),
    ...extraRows.map((r) => ({ sessionId: id, cwd, ...r })),
  ]);
}

/** A DSH session that was opened but never used: scan lists it, collect drops it. */
export function blankDshSession(home, id, cwd) {
  writeJsonl(path.join(home, '.dsh', 'sessions', 'w', id, 'session.jsonl'), [
    { type: 'session', id, createdAt: '2026-08-19T15:00:00.000Z', cwd },
  ]);
}

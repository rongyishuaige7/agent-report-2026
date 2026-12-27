import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { noteDenied, pathExists } from './logfiles.mjs';

let nodeSqliteLoader = null;
let cachedPythonCmd = undefined;
const unreadableDbs = new Set();

export function resetSqliteWarnings() {
  unreadableDbs.clear();
}

export function getSqliteWarnings() {
  if (!unreadableDbs.size) return [];
  const names = Array.from(new Set(Array.from(unreadableDbs, (p) => path.basename(p)))).join(', ');
  const hint = nodeSqliteLoader || cachedPythonCmd
    ? 'The file may be locked or damaged.'
    : 'Upgrade to Node 22+ or install Python 3 / sqlite3 CLI.';
  return [`Could not read ${unreadableDbs.size} SQLite database(s): ${names}. ${hint} Their sessions are missing from this report.`];
}

async function getNodeSqlite() {
  if (nodeSqliteLoader === false) return null;
  if (nodeSqliteLoader) return nodeSqliteLoader;
  try {
    const mod = await import('node:sqlite');
    if (mod?.DatabaseSync) {
      nodeSqliteLoader = mod.DatabaseSync;
      return nodeSqliteLoader;
    }
  } catch {
    // Fall back to python/sqlite3 below
  }
  nodeSqliteLoader = false;
  return null;
}

function resolvePythonCmd() {
  if (cachedPythonCmd !== undefined) return cachedPythonCmd;
  const candidates = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];
  for (const [bin, prefix] of candidates) {
    try {
      execFileSync(bin, [...prefix, '-c', 'import sqlite3'], {
        stdio: 'ignore',
        timeout: 3000,
      });
      cachedPythonCmd = { bin, prefix };
      return cachedPythonCmd;
    } catch {
      // try next candidate
    }
  }
  cachedPythonCmd = null;
  return null;
}

/**
 * Execute a read-only SQLite SELECT query with zero external npm dependencies.
 * Handles active WAL locks gracefully via immutable fallback when needed.
 */
export async function querySqliteReadOnly(dbPath, sql, params = []) {
  if (!dbPath || !pathExists(dbPath)) return [];
  try {
    fs.accessSync(dbPath, fs.constants.R_OK);
  } catch (err) {
    noteDenied(dbPath, err);
    return [];
  }

  // 1. Native Node 22+ node:sqlite (fastest, zero child process)
  const DatabaseSync = await getNodeSqlite();
  if (DatabaseSync) {
    let db;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const stmt = db.prepare(sql);
      const rows = stmt.all(...params);
      return Array.isArray(rows) ? rows : [];
    } catch {
      // Fall through to immutable python reader if locked or busy
    } finally {
      try { db?.close(); } catch { /* ignore */ }
    }
  }

  // 2. Fallback: python stdlib sqlite3 (tries mode=ro then immutable=1 for live WAL locks)
  const pyCmd = resolvePythonCmd();
  if (pyCmd) {
    try {
      const py = [
        'import json, sqlite3, sys',
        'from urllib.parse import quote',
        'p, q, args_json = sys.argv[1], sys.argv[2], sys.argv[3]',
        'args = json.loads(args_json)',
        'qp = quote(p.replace("\\\\", "/"))',
        'rows = None',
        'for uri in (f"file:{qp}?mode=ro", f"file:{qp}?immutable=1"):',
        '    try:',
        '        con = sqlite3.connect(uri, uri=True, timeout=2.0)',
        '        con.row_factory = sqlite3.Row',
        '        rows = [dict(r) for r in con.execute(q, args).fetchall()]',
        '        con.close()',
        '        break',
        '    except Exception:',
        '        pass',
        'if rows is None: sys.exit(1)',
        'print(json.dumps(rows, ensure_ascii=False))',
      ].join('\n');
      const out = execFileSync(
        pyCmd.bin,
        [...pyCmd.prefix, '-c', py, dbPath, sql, JSON.stringify(params)],
        {
          encoding: 'utf8',
          maxBuffer: 32 * 1024 * 1024,
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 15000,
        }
      );
      return out.trim() ? JSON.parse(out) : [];
    } catch {
      // Fall through to sqlite3 CLI
    }
  }

  // 3. Fallback: sqlite3 CLI
  if (params.length === 0) {
    try {
      const out = execFileSync('sqlite3', ['-readonly', '-json', dbPath, sql], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 15000,
      });
      return out.trim() ? JSON.parse(out) : [];
    } catch {
      // Fall through
    }
  }

  unreadableDbs.add(dbPath);
  return [];
}

export async function listSqliteTables(dbPath) {
  const rows = await querySqliteReadOnly(
    dbPath,
    "SELECT name FROM sqlite_master WHERE type='table'"
  );
  return new Set(rows.map((r) => r.name));
}

export async function listSqliteColumns(dbPath, tableName) {
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) return new Set();
  const rows = await querySqliteReadOnly(dbPath, `PRAGMA table_info(${tableName})`);
  return new Set(rows.map((r) => r.name));
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { querySqliteReadOnly, listSqliteTables, listSqliteColumns } from '../sqlite.mjs';
import { safeReaddir, pathExists, readHeadUtf8, forEachLine, extractFastField, noteDenied } from '../logfiles.mjs';

export const AGENT_META = {
  id: 'codex',
  name: 'Codex',
  color: '#7aa2f7',
};

function walkJsonlShallow(rootDir, maxDepth = 4) {
  const results = [];
  if (!pathExists(rootDir)) return results;

  function visit(dir, depth) {
    if (depth > maxDepth) return;
    for (const ent of safeReaddir(dir)) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        visit(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        results.push(full);
      }
    }
  }
  visit(rootDir, 0);
  return results;
}

function discoverCodexRoots(homeDir) {
  const roots = [];
  const seen = new Set();
  const add = (p) => {
    const resolved = path.resolve(p);
    if (!seen.has(resolved) && pathExists(resolved)) {
      seen.add(resolved);
      roots.push(resolved);
    }
  };

  if (homeDir === os.homedir() && process.env.CODEX_HOME) {
    add(process.env.CODEX_HOME);
  }

  for (const e of safeReaddir(homeDir)) {
    if (
      e.isDirectory() &&
      (e.name === '.codex' || e.name.startsWith('.codex-')) &&
      !/(backup|\.bak|guard)/i.test(e.name)
    ) {
      add(path.join(homeDir, e.name));
    }
  }
  return roots;
}

async function extractDailyTokensFromCodexRollout(filePath, year, bucketer) {
  if (!filePath || !pathExists(filePath)) return null;

  const daily = {};
  let prevTotal = 0;
  let foundAny = false;
  const onLine = (line) => {
    if (!line || line[0] !== '{' || !line.includes('"token_count"')) return;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      return;
    }
    if (rec.type !== 'event_msg' || rec.payload?.type !== 'token_count') return;
    const tot = rec.payload?.info?.total_token_usage?.total_tokens;
    if (typeof tot !== 'number' || !Number.isFinite(tot) || tot < 0) return;
    const delta = tot >= prevTotal ? tot - prevTotal : tot;
    prevTotal = tot;
    if (delta <= 0) return;
    const b = bucketer.bucket(rec.timestamp ?? rec.payload?.timestamp);
    if (!b || b.year !== year) return;
    daily[b.date] = (daily[b.date] || 0) + delta;
    foundAny = true;
  };
  try {
    await forEachLine(filePath, fs.statSync(filePath).size, onLine);
  } catch (err) {
    noteDenied(filePath, err);
    return null;
  }
  return foundAny ? daily : null;
}

const ROLLOUT_ID_RE = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const META_HEAD_BYTES = 256 * 1024;

/** Scan only needs to know which project a rollout belongs to: that is its first line. */
function readRolloutMeta(filePath) {
  const [first] = readHeadUtf8(filePath, META_HEAD_BYTES).split('\n', 1);
  try {
    const rec = JSON.parse(first);
    const meta = (rec.type === 'session_meta' && rec.payload) || {};
    return { id: meta.id, cwd: meta.cwd, timestamp: rec.timestamp ?? meta.timestamp };
  } catch { // longer than the head: the fields we need come before the long instructions
    return { id: extractFastField(first, 'id'), cwd: extractFastField(first, 'cwd'), timestamp: extractFastField(first, 'timestamp') };
  }
}

export async function collectCodex({ homeDir, year, bucketer, includePrompts = false, inventoryOnly = false }) {
  const codexRoots = discoverCodexRoots(homeDir);
  if (!codexRoots.length) return { sessions: [], extraMetrics: {} };

  const sessionMap = new Map();
  const indexedRollouts = new Set(); // files whose thread is already known from SQLite

  for (const codexRoot of codexRoots) {
    // 1. Modern Codex SQLite store (state_5.sqlite + thread_history_1.sqlite)
    const stateDbCandidates = ['state_5.sqlite', 'state_4.sqlite', 'state.sqlite']
      .map((f) => path.join(codexRoot, f))
      .filter((p) => pathExists(p));

    const turnCountsByThread = new Map();
    const historyDb = path.join(codexRoot, 'thread_history_1.sqlite');
    if (pathExists(historyDb)) {
      const tables = await listSqliteTables(historyDb);
      if (tables.has('thread_turns')) {
        const turnRows = await querySqliteReadOnly(
          historyDb,
          'SELECT thread_id, COUNT(*) AS cnt FROM thread_turns GROUP BY thread_id'
        );
        for (const r of turnRows) {
          if (r.thread_id) turnCountsByThread.set(String(r.thread_id), Number(r.cnt || 0));
        }
      }
    }

    for (const stateDb of stateDbCandidates) {
      const tables = await listSqliteTables(stateDb);
      if (!tables.has('threads')) continue;
      const cols = await listSqliteColumns(stateDb, 'threads');
      const selectCols = [
        'id',
        cols.has('cwd') ? 'cwd' : "'' AS cwd",
        cols.has('created_at_ms') ? 'created_at_ms' : 'NULL AS created_at_ms',
        cols.has('created_at') ? 'created_at' : 'NULL AS created_at',
        cols.has('updated_at_ms') ? 'updated_at_ms' : 'NULL AS updated_at_ms',
        cols.has('updated_at') ? 'updated_at' : 'NULL AS updated_at',
        cols.has('rollout_path') ? 'rollout_path' : "'' AS rollout_path",
        cols.has('tokens_used') ? 'tokens_used' : 'NULL AS tokens_used',
        cols.has('model') ? 'model' : "'' AS model",
        cols.has('git_origin_url') ? 'git_origin_url' : "'' AS git_origin_url",
        includePrompts && cols.has('first_user_message') ? 'first_user_message' : "'' AS first_user_message",
      ];
      const rows = await querySqliteReadOnly(stateDb, `SELECT ${selectCols.join(', ')} FROM threads`);
      for (const r of rows) {
        const b = bucketer.bucket(r.created_at_ms ?? r.created_at);
        if (!b || b.year !== year) continue;
        const tid = String(r.id);
        if (sessionMap.has(tid)) continue;
        if (r.rollout_path) indexedRollouts.add(path.resolve(String(r.rollout_path)));

        const promptSamples = [];
        if (includePrompts && typeof r.first_user_message === 'string') {
          const clean = r.first_user_message.trim();
          if (clean && clean.length <= 200) promptSamples.push(clean);
        }

        const tokensUsed = typeof r.tokens_used === 'number' && r.tokens_used >= 0 ? r.tokens_used : null;
        let dailyTokensByDate;
        if (!inventoryOnly && tokensUsed != null && tokensUsed > 0) {
          const ub = bucketer.bucket(r.updated_at_ms ?? r.updated_at);
          if (!ub || ub.date === b.date) {
            dailyTokensByDate = { [b.date]: tokensUsed };
          } else {
            const split = await extractDailyTokensFromCodexRollout(r.rollout_path, year, bucketer);
            dailyTokensByDate = split || {};
          }
        }

        sessionMap.set(tid, {
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `codex:${tid}`,
          cwd: typeof r.cwd === 'string' ? r.cwd : '',
          gitRemote: typeof r.git_origin_url === 'string' ? r.git_origin_url : '',
          model: typeof r.model === 'string' ? r.model : '',
          startedAtMs: b.ms,
          date: b.date,
          hour: b.hour,
          turns: turnCountsByThread.get(tid) || 1,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          totalTokens: tokensUsed,
          costUsd: null,
          linesAdded: null,
          linesRemoved: null,
          promptSamples,
          ...(dailyTokensByDate !== undefined ? { dailyTokensByDate } : {}),
        });
      }
      break;
    }

    // 2. Legacy / rollout JSONL sessions
    for (const sub of ['sessions', 'archived_sessions']) {
      const jsonlFiles = walkJsonlShallow(path.join(codexRoot, sub), 4);
      for (const fp of jsonlFiles) {
        let sid = path.basename(fp, '.jsonl');
        if (indexedRollouts.has(path.resolve(fp)) || sessionMap.has(ROLLOUT_ID_RE.exec(sid)?.[0])) continue;

        let st;
        try {
          st = fs.statSync(fp);
          if (st.mtime.getFullYear() < year) continue;
        } catch (err) {
          noteDenied(fp, err);
          continue;
        }

        if (inventoryOnly) {
          const meta = readRolloutMeta(fp);
          if (meta.id) sid = String(meta.id);
          let b = bucketer.bucket(meta.timestamp || st.mtimeMs);
          // Begun in an earlier year but still written to: collect will count it, so list its project
          if (b && b.year < year) b = bucketer.bucket(st.mtimeMs);
          if (!b || b.year !== year || sessionMap.has(sid)) continue;
          sessionMap.set(sid, {
            agentId: AGENT_META.id,
            agentName: AGENT_META.name,
            sessionId: `codex:${sid}`,
            cwd: String(meta.cwd || ''),
            gitRemote: '',
            model: '',
            startedAtMs: b.ms,
            date: b.date,
            hour: b.hour,
            turns: 1,
            inputTokens: null,
            outputTokens: null,
            cacheReadTokens: null,
            totalTokens: null,
            costUsd: null,
            linesAdded: null,
            linesRemoved: null,
            promptSamples: [],
          });
          continue;
        }

        let cwd = '';
        let model = '';
        let earliest = null;
        let turns = 0;
        let totalTokens = null;
        let prevTotal = 0;
        const dailyTokensByDate = {};
        const activeDates = new Set();
        const promptSamples = [];

        const onLine = (line) => {
          if (!line || line[0] !== '{') return;
          let rec;
          try {
            rec = JSON.parse(line);
          } catch {
            return;
          }
          if (rec.type === 'session_meta' && rec.payload) {
            if (rec.payload.id) sid = String(rec.payload.id);
            if (rec.payload.cwd) cwd = String(rec.payload.cwd);
            if (rec.payload.model) model = String(rec.payload.model);
          }
          const b = bucketer.bucket(rec.timestamp ?? rec.payload?.timestamp);
          if (b && b.year === year) {
            if (!earliest || b.ms < earliest.ms) earliest = b;
            if (rec.type !== 'session_meta') activeDates.add(b.date);
          }
          if (rec.type === 'event_msg' && rec.payload?.type === 'token_count') {
            const info = rec.payload.info?.total_token_usage;
            if (info && typeof info.total_tokens === 'number' && Number.isFinite(info.total_tokens)) {
              const tot = info.total_tokens;
              const delta = tot >= prevTotal ? tot - prevTotal : tot;
              prevTotal = tot;
              totalTokens = Math.max(totalTokens || 0, tot);
              if (delta > 0 && b && b.year === year) {
                dailyTokensByDate[b.date] = (dailyTokensByDate[b.date] || 0) + delta;
              }
            }
          }
          if (rec.type === 'response_item' && rec.payload?.role === 'user') {
            turns += 1;
            if (includePrompts && Array.isArray(rec.payload.content)) {
              const txt = rec.payload.content.map((c) => c.text || '').join(' ').trim();
              if (txt && txt.length <= 200) promptSamples.push(txt);
            }
          }
        };
        try {
          await forEachLine(fp, st.size, onLine);
        } catch (err) {
          noteDenied(fp, err);
          continue;
        }

        if (!earliest || sessionMap.has(sid)) continue;
        sessionMap.set(sid, {
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `codex:${sid}`,
          cwd,
          gitRemote: '',
          model,
          startedAtMs: earliest.ms,
          date: earliest.date,
          hour: earliest.hour,
          turns: turns || 1,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          totalTokens,
          costUsd: null,
          linesAdded: null,
          linesRemoved: null,
          promptSamples,
          activeDates: Array.from(activeDates),
          ...(Object.keys(dailyTokensByDate).length ? { dailyTokensByDate } : {}),
        });
      }
    }
  }

  return { sessions: Array.from(sessionMap.values()), extraMetrics: {} };
}

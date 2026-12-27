import os from 'node:os';
import path from 'node:path';
import { querySqliteReadOnly, listSqliteTables, listSqliteColumns } from '../sqlite.mjs';
import { pathExists } from '../logfiles.mjs';

export const AGENT_META = {
  id: 'opencode',
  name: 'OpenCode',
  color: '#d89b6e',
};

function parseModelField(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (typeof obj?.id === 'string' && obj.id.trim()) return obj.id.trim();
      if (typeof obj?.model === 'string' && obj.model.trim()) return obj.model.trim();
    } catch {
      // fall through
    }
  }
  return trimmed;
}

function discoverOpenCodeDbs(homeDir) {
  const candidates = [
    path.join(homeDir, '.local', 'share', 'opencode', 'opencode.db'),
    path.join(homeDir, 'Library', 'Application Support', 'opencode', 'opencode.db'),
    path.join(homeDir, 'AppData', 'Local', 'opencode', 'opencode.db'),
  ];
  if (homeDir === os.homedir()) {
    if (process.env.XDG_DATA_HOME) {
      candidates.unshift(path.join(process.env.XDG_DATA_HOME, 'opencode', 'opencode.db'));
    }
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'opencode', 'opencode.db'));
    }
  }
  const seen = new Set();
  const found = [];
  for (const p of candidates) {
    const resolved = path.resolve(p);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (pathExists(resolved)) found.push(resolved);
  }
  return found;
}

/** Tokens of one reply; both message tables keep them in the same shape. */
function replyTokens(tokens) {
  const { input, output, reasoning, cache } = tokens || {};
  return [input, output, reasoning, cache?.read, cache?.write].reduce((sum, n) => sum + (Number(n) || 0), 0);
}

/**
 * The session row only has a grand total, so the replies decide how it is spread over the days, and
 * how much of it falls in this year. Without figures in the replies a session of several days stays
 * out of the daily totals rather than landing on the day it was opened.
 */
function spreadTokens(total, replies, dates, bucketer, year) {
  const all = replies.reduce((sum, [, n]) => sum + n, 0);
  if (!all) return { share: 1, daily: dates.size > 1 ? {} : undefined };
  const daily = {};
  let thisYear = 0;
  for (const [day, n] of replies.map(([time, n]) => [bucketer.bucket(time), n])) {
    if (day?.year !== year) continue;
    thisYear += n;
    daily[day.date] = (daily[day.date] || 0) + n;
  }
  for (const date of Object.keys(daily)) daily[date] = Math.round((total * daily[date]) / all);
  return { share: thisYear / all, daily };
}

async function readMessages(dbPath, tables, includePrompts) {
  const turnMap = new Map();
  const promptMap = new Map();
  const timeMap = new Map(); // session -> when each of its user messages was sent
  const replyMap = new Map(); // session -> [time, tokens] of each reply
  const noteReply = (sid, time, tokens) => {
    const n = replyTokens(tokens);
    if (!sid || time == null || !n) return;
    if (!replyMap.has(sid)) replyMap.set(sid, []);
    replyMap.get(sid).push([time, n]);
  };
  const noteTime = (sid, time) => {
    if (time == null) return;
    if (!timeMap.has(sid)) timeMap.set(sid, []);
    timeMap.get(sid).push(time);
  };

  if (tables.has('session_message')) {
    const cols = await listSqliteColumns(dbPath, 'session_message');
    if (cols.has('session_id') && cols.has('type')) {
      if (!includePrompts) {
        const rows = await querySqliteReadOnly(
          dbPath,
          "SELECT session_id, COUNT(*) AS cnt FROM session_message WHERE type = 'user' GROUP BY session_id"
        );
        for (const r of rows) {
          if (r.session_id) turnMap.set(String(r.session_id), Number(r.cnt || 0));
        }
      } else {
        const select = [
          'session_id',
          cols.has('data') ? 'data' : "'' AS data",
          cols.has('time_created') ? 'time_created' : 'NULL AS time_created',
        ].join(', ');
        const rows = await querySqliteReadOnly(
          dbPath,
          `SELECT ${select} FROM session_message WHERE type = 'user'`
        );
        for (const r of rows) {
          const sid = String(r.session_id || '');
          if (!sid) continue;
          turnMap.set(sid, (turnMap.get(sid) || 0) + 1);
          noteTime(sid, r.time_created);
          if (typeof r.data === 'string' && r.data.startsWith('{')) {
            try {
              const obj = JSON.parse(r.data);
              const txt = typeof obj.text === 'string' ? obj.text.trim() : '';
              if (txt && txt.length <= 200) {
                let list = promptMap.get(sid);
                if (!list) {
                  list = [];
                  promptMap.set(sid, list);
                }
                if (list.length < 30) list.push(txt);
              }
            } catch {
              // skip malformed JSON
            }
          }
        }
      }
      if (cols.has('data') && cols.has('time_created')) {
        // Replies carry whole tool outputs, so only the figures are taken out of them
        const rows = await querySqliteReadOnly(
          dbPath,
          "SELECT session_id, time_created, json_extract(data, '$.tokens') AS tokens FROM session_message WHERE type = 'assistant' AND json_valid(data)"
        );
        for (const r of rows) if (/^\{/.test(r.tokens)) noteReply(String(r.session_id || ''), r.time_created, JSON.parse(r.tokens));
      }
    }
  }

  if (tables.has('message')) {
    const cols = await listSqliteColumns(dbPath, 'message');
    if (cols.has('session_id') && cols.has('data')) {
      const time = cols.has('time_created') ? 'time_created' : 'NULL AS time_created';
      const rows = await querySqliteReadOnly(dbPath, `SELECT session_id, data, ${time} FROM message`);
      const covered = new Set(turnMap.keys()); // already counted from session_message
      const metered = new Set(replyMap.keys());
      for (const r of rows) {
        const sid = String(r.session_id || '');
        if (!sid || (covered.has(sid) && metered.has(sid))) continue;
        if (typeof r.data === 'string' && r.data.startsWith('{')) {
          try {
            const obj = JSON.parse(r.data);
            if (obj.role === 'assistant' && !metered.has(sid)) noteReply(sid, r.time_created, obj.tokens);
            if (obj.role === 'user' && !covered.has(sid)) {
              turnMap.set(sid, (turnMap.get(sid) || 0) + 1);
              noteTime(sid, r.time_created);
            }
          } catch {
            // ignore
          }
        }
      }
    }
  }

  return { turnMap, promptMap, timeMap, replyMap };
}

export async function collectOpenCode({ homeDir, year, bucketer, includePrompts = false, inventoryOnly = false }) {
  const dbPaths = discoverOpenCodeDbs(homeDir);
  if (!dbPaths.length) return { sessions: [], extraMetrics: {} };

  const sessionMap = new Map();

  for (const dbPath of dbPaths) {
    const tables = await listSqliteTables(dbPath);
    const sessionTables = ['session_v2', 'session'].filter((t) => tables.has(t));
    if (!sessionTables.length) continue;

    const { turnMap, promptMap, timeMap, replyMap } = inventoryOnly
      ? { turnMap: new Map(), promptMap: new Map(), timeMap: new Map(), replyMap: new Map() }
      : await readMessages(dbPath, tables, includePrompts);

    for (const tbl of sessionTables) {
      const cols = await listSqliteColumns(dbPath, tbl);
      const selectCols = [
        'id',
        cols.has('directory') ? 'directory' : "'' AS directory",
        cols.has('time_created') ? 'time_created' : 'NULL AS time_created',
        cols.has('model') ? 'model' : "'' AS model",
        cols.has('cost') ? 'cost' : 'NULL AS cost',
        cols.has('tokens_input') ? 'tokens_input' : 'NULL AS tokens_input',
        cols.has('tokens_output') ? 'tokens_output' : 'NULL AS tokens_output',
        cols.has('tokens_reasoning') ? 'tokens_reasoning' : 'NULL AS tokens_reasoning',
        cols.has('tokens_cache_read') ? 'tokens_cache_read' : 'NULL AS tokens_cache_read',
        cols.has('tokens_cache_write') ? 'tokens_cache_write' : 'NULL AS tokens_cache_write',
        cols.has('summary_additions') ? 'summary_additions' : 'NULL AS summary_additions',
        cols.has('summary_deletions') ? 'summary_deletions' : 'NULL AS summary_deletions',
      ];

      const rows = await querySqliteReadOnly(dbPath, `SELECT ${selectCols.join(', ')} FROM ${tbl}`);
      for (const r of rows) {
        const sid = String(r.id || '');
        if (!sid || sessionMap.has(sid)) continue;
        const b = bucketer.bucket(r.time_created);
        if (!b || b.year !== year) continue;

        const hasTok =
          r.tokens_input != null ||
          r.tokens_output != null ||
          r.tokens_reasoning != null ||
          r.tokens_cache_read != null ||
          r.tokens_cache_write != null;
        const inp = Number(r.tokens_input || 0);
        const out = Number(r.tokens_output || 0);
        const reas = Number(r.tokens_reasoning || 0);
        const cr = Number(r.tokens_cache_read || 0);
        const cw = Number(r.tokens_cache_write || 0);
        const recorded = inp + out + reas + cr + cw;
        const usedDays = (timeMap.get(sid) || []).map(bucketer.bucket).filter(Boolean);
        const { share, daily } = spreadTokens(recorded, replyMap.get(sid) || [], new Set([b, ...usedDays].map((d) => d.date)), bucketer, year);
        const part = (n) => Math.round(n * share);
        const totalTok = part(recorded);

        sessionMap.set(sid, {
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `opencode:${sid}`,
          rawSessionId: sid,
          cwd: typeof r.directory === 'string' ? r.directory : '',
          gitRemote: '',
          model: parseModelField(r.model),
          startedAtMs: b.ms,
          date: b.date,
          hour: b.hour,
          turns: turnMap.get(sid) || 1,
          inputTokens: hasTok ? part(inp) : null,
          outputTokens: hasTok ? part(out + reas) : null,
          cacheReadTokens: hasTok ? part(cr) : null,
          totalTokens: hasTok && totalTok > 0 ? totalTok : null,
          costUsd: typeof r.cost === 'number' && r.cost > 0 && share > 0 ? r.cost * share : null,
          linesAdded: typeof r.summary_additions === 'number' ? r.summary_additions : null,
          linesRemoved: typeof r.summary_deletions === 'number' ? r.summary_deletions : null,
          promptSamples: promptMap.get(sid) || [],
          activeDates: usedDays.filter((d) => d.year === year).map((d) => d.date),
          ...(daily && totalTok > 0 ? { dailyTokensByDate: daily } : {}),
        });
      }
    }
  }

  return { sessions: Array.from(sessionMap.values()), extraMetrics: {} };
}

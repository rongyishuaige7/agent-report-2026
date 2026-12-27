import os from 'node:os';
import path from 'node:path';
import { querySqliteReadOnly, listSqliteTables, listSqliteColumns } from '../sqlite.mjs';
import { pathExists } from '../logfiles.mjs';

export const AGENT_META = {
  id: 'orca',
  name: 'Orca',
  color: '#66c2ff',
};

function discoverOrcaDbs(homeDir) {
  const candidates = [
    path.join(homeDir, 'Library', 'Application Support', 'orca', 'agent-session-domain.db'),
    path.join(homeDir, '.config', 'orca', 'agent-session-domain.db'),
    path.join(homeDir, 'AppData', 'Roaming', 'orca', 'agent-session-domain.db'),
  ];
  if (homeDir === os.homedir()) {
    if (process.env.XDG_CONFIG_HOME) {
      candidates.unshift(path.join(process.env.XDG_CONFIG_HOME, 'orca', 'agent-session-domain.db'));
    }
    if (process.env.APPDATA) {
      candidates.push(path.join(process.env.APPDATA, 'orca', 'agent-session-domain.db'));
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

function extractWorkspacePath(location) {
  const raw = typeof location?.workspaceId === 'string'
    ? location.workspaceId.trim()
    : typeof location?.cwd === 'string'
      ? location.cwd.trim()
      : '';
  if (!raw) return 'orca://workspace';

  const sepIdx = raw.indexOf('::');
  if (sepIdx >= 0) {
    const tail = raw.slice(sepIdx + 2).trim();
    if (tail.startsWith('/') || /^[A-Za-z]:[\\/]/.test(tail)) return tail;
  }
  if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) return raw;
  return 'orca://workspace';
}

function extractNativeHandles(rec) {
  const handles = new Set();
  const chain = Array.isArray(rec?.providerHandleChain) ? rec.providerHandleChain : [];
  for (const item of chain) {
    const h = item?.handle;
    if (typeof h === 'string' && h.trim()) {
      handles.add(h.trim());
    } else if (h && typeof h === 'object') {
      for (const k of ['nativeId', 'id', 'sessionId', 'threadId', 'conversationId']) {
        if (typeof h[k] === 'string' && h[k].trim()) {
          handles.add(h[k].trim());
        }
      }
    }
  }
  return handles;
}

export async function collectOrca({
  homeDir,
  year,
  bucketer,
  includePrompts = false,
  inventoryOnly = false,
  seenExternalIds = new Set(),
}) {
  const dbPaths = discoverOrcaDbs(homeDir);
  if (!dbPaths.length) return { sessions: [], extraMetrics: {}, warnings: [] };

  const sessionMap = new Map();

  for (const dbPath of dbPaths) {
    const tables = await listSqliteTables(dbPath);
    if (!tables.has('agent_session_records')) continue;

    const cols = await listSqliteColumns(dbPath, 'agent_session_records');
    if (!cols.has('record_json')) continue;

    const turnMap = new Map();
    if (!inventoryOnly && tables.has('journal_ended_turn_counts')) {
      const tCols = await listSqliteColumns(dbPath, 'journal_ended_turn_counts');
      if (tCols.has('session_id') && tCols.has('count')) {
        const turnRows = await querySqliteReadOnly(
          dbPath,
          'SELECT session_id, SUM(count) AS cnt FROM journal_ended_turn_counts GROUP BY session_id'
        );
        for (const r of turnRows) {
          if (r.session_id) turnMap.set(String(r.session_id), Number(r.cnt || 0));
        }
      }
    }

    const selectCols = [
      cols.has('session_id') ? 'session_id' : "'' AS session_id",
      'record_json',
    ];
    const rows = await querySqliteReadOnly(
      dbPath,
      `SELECT ${selectCols.join(', ')} FROM agent_session_records`
    );

    for (const r of rows) {
      if (typeof r.record_json !== 'string' || !r.record_json.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(r.record_json);
      } catch {
        continue;
      }

      const sid = String(rec.sessionId || r.session_id || '').trim();
      if (!sid || sessionMap.has(sid)) continue;

      // Deterministic deduplication: skip sessions already collected by a native client
      if (seenExternalIds.has(sid)) continue;
      const handles = extractNativeHandles(rec);
      let duplicated = false;
      for (const h of handles) {
        if (seenExternalIds.has(h)) {
          duplicated = true;
          break;
        }
      }
      if (duplicated) continue;

      const b = bucketer.bucket(rec.createdAt ?? rec.updatedAt);
      if (!b || b.year !== year) continue;

      const cwd = extractWorkspacePath(rec.location);
      const rawModel = typeof rec.options?.model === 'string' ? rec.options.model.trim() : '';
      const provider = typeof rec.provider === 'string' ? rec.provider.trim() : '';
      const model = rawModel || provider || 'Orca';

      const promptSamples = [];
      if (includePrompts && typeof rec.lastTurn?.prompt === 'string') {
        const txt = rec.lastTurn.prompt.trim();
        if (txt && txt.length <= 200) promptSamples.push(txt);
      }

      sessionMap.set(sid, {
        agentId: AGENT_META.id,
        agentName: AGENT_META.name,
        sessionId: `orca:${sid}`,
        rawSessionId: sid,
        cwd,
        gitRemote: '',
        model,
        startedAtMs: b.ms,
        date: b.date,
        hour: b.hour,
        turns: turnMap.get(sid) || 1,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        totalTokens: null,
        costUsd: null,
        linesAdded: null,
        linesRemoved: null,
        promptSamples,
      });
    }
  }

  return { sessions: Array.from(sessionMap.values()), extraMetrics: {}, warnings: [] };
}

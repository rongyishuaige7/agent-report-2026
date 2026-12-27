import fs from 'node:fs';
import path from 'node:path';
import { querySqliteReadOnly, listSqliteTables, listSqliteColumns } from '../sqlite.mjs';
import { safeReaddir, pathExists, readHeadUtf8, extractFastField, noteDenied } from '../logfiles.mjs';
import { foldSubagents } from '../sessions.mjs';

export const AGENT_META = {
  id: 'antigravity',
  name: 'Antigravity',
  color: '#5cb8a8',
};

function extractFastNum(text, key) {
  const re = new RegExp(`"${key}"\\s*:\\s*([0-9]+)`);
  const m = re.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * Convert Antigravity workspace_uris JSON string (e.g. '["file:///Users/dev/app"]')
 * into a clean local filesystem path.
 */
function parseWorkspaceUri(rawUris) {
  if (!rawUris || typeof rawUris !== 'string') return '';
  let list = [];
  const trimmed = rawUris.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      // ignore malformed
    }
  } else if (trimmed.startsWith('file://')) {
    list = [trimmed];
  }

  for (const item of list) {
    if (typeof item !== 'string' || !item.startsWith('file://')) continue;
    let p = item.replace(/^file:\/\//, '');
    try {
      p = decodeURIComponent(p);
    } catch {
      // keep undecoded
    }
    // Windows drive URI: /C:/Users/... -> C:/Users/...
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
    if (p && p !== '/') return p;
  }
  return '';
}

function discoverProfiles(homeDir) {
  const geminiRoot = path.join(homeDir, '.gemini');
  if (!pathExists(geminiRoot)) return [];

  const profiles = [];
  const entries = safeReaddir(geminiRoot).filter(
    (e) => e.isDirectory() && e.name.startsWith('antigravity')
  );

  for (const ent of entries) {
    const base = path.join(geminiRoot, ent.name);
    for (const rootDir of [base, path.join(base, 'antigravity-cli')]) {
      const brainDir = path.join(rootDir, 'brain');
      const summaryDb = path.join(rootDir, 'conversation_summaries.db');
      const hasBrain = pathExists(brainDir);
      const hasSummary = pathExists(summaryDb);
      if (hasBrain || hasSummary) {
        profiles.push({
          profile: ent.name,
          brainDir: hasBrain ? brainDir : null,
          summaryDb: hasSummary ? summaryDb : null,
        });
      }
    }
  }
  return profiles;
}

async function loadSummaryIndex(summaryDb) {
  const index = new Map();
  if (!summaryDb) return index;

  const tables = await listSqliteTables(summaryDb);
  if (!tables.has('conversation_summaries')) return index;
  const cols = await listSqliteColumns(summaryDb, 'conversation_summaries');
  if (!cols.has('conversation_id')) return index;

  const selectCols = [
    'conversation_id',
    cols.has('workspace_uris') ? 'workspace_uris' : "'' AS workspace_uris",
    cols.has('last_modified_time') ? 'last_modified_time' : 'NULL AS last_modified_time',
    cols.has('step_count') ? 'step_count' : 'NULL AS step_count',
    cols.has('parent_conversation_id') ? 'parent_conversation_id' : "'' AS parent_conversation_id",
  ];

  const rows = await querySqliteReadOnly(
    summaryDb,
    `SELECT ${selectCols.join(', ')} FROM conversation_summaries`
  );

  for (const r of rows) {
    if (!r.conversation_id) continue;
    const cwd = parseWorkspaceUri(r.workspace_uris);
    index.set(String(r.conversation_id), {
      cwd,
      lastModifiedTime: r.last_modified_time,
      stepCount: typeof r.step_count === 'number' ? r.step_count : null,
      parentId: String(r.parent_conversation_id || ''),
    });
  }
  return index;
}

export async function collectAntigravity({
  homeDir,
  year,
  bucketer,
  includePrompts = false,
  inventoryOnly = false,
}) {
  const profiles = discoverProfiles(homeDir);
  if (!profiles.length) return { sessions: [], extraMetrics: {} };

  const byId = new Map();
  const parentOf = new Map(); // subagent -> the conversation that started it

  for (const { profile, brainDir, summaryDb } of profiles) {
    const summaryIndex = await loadSummaryIndex(summaryDb);
    for (const [convId, { parentId }] of summaryIndex) if (parentId) parentOf.set(convId, parentId);

    // Phase 1 fast path: if conversation_summaries.db exists, read metadata in milliseconds
    if (inventoryOnly && summaryIndex.size > 0) {
      for (const [convId, meta] of summaryIndex.entries()) {
        if (byId.has(convId)) continue;
        const b = bucketer.bucket(meta.lastModifiedTime);
        if (!b || b.year !== year) continue;
        byId.set(convId, {
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `antigravity:${convId}`,
          cwd: meta.cwd || `antigravity://${profile}`,
          gitRemote: '',
          model: '',
          startedAtMs: b.ms,
          date: b.date,
          hour: b.hour,
          turns: Math.max(1, Math.round((meta.stepCount || 2) / 2)),
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          totalTokens: null,
          costUsd: null,
          linesAdded: null,
          linesRemoved: null,
          promptSamples: [],
        });
      }
      // Continue to brainDir only for conversations missing from summaryIndex
    }

    const convDirs = brainDir ? safeReaddir(brainDir).filter((e) => e.isDirectory()) : [];

    for (const conv of convDirs) {
      const convId = conv.name;
      if (byId.has(convId)) continue;

      const summaryMeta = summaryIndex.get(convId);
      const transcriptPath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      let stat;
      try {
        stat = fs.statSync(transcriptPath);
        if (!stat.isFile() || stat.mtime.getFullYear() < year) continue;
      } catch (err) {
        noteDenied(transcriptPath, err);
        continue;
      }

      if (inventoryOnly) {
        const head = readHeadUtf8(transcriptPath, 2048);
        const created = extractFastField(head, 'created_at') || extractFastField(head, 'timestamp');
        const b = bucketer.bucket(created || summaryMeta?.lastModifiedTime || stat.mtimeMs);
        if (!b || b.year !== year) continue;
        const cwd = summaryMeta?.cwd || extractFastField(head, 'cwd') || `antigravity://${profile}`;
        byId.set(convId, {
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `antigravity:${convId}`,
          cwd,
          gitRemote: '',
          model: 'Gemini',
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

      let raw;
      try {
        raw = fs.readFileSync(transcriptPath, 'utf8');
      } catch (err) {
        noteDenied(transcriptPath, err);
        continue;
      }

      let earliest = null;
      let turns = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let hasTokenData = false;
      let cwd = summaryMeta?.cwd || '';
      const promptSamples = [];
      const modelWeights = new Map();
      const dailyTokensByDate = {};
      const activeDates = new Set();

      const lines = raw.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line || line[0] !== '{') continue;

        const isUser = line.includes('"USER_INPUT"');
        const hasTok = line.includes('"input_tokens"') || line.includes('"output_tokens"') || line.includes('"cache_read_tokens"');
        const hasModel = line.includes('"model"');
        if (!isUser && !hasTok && !hasModel && earliest) continue;

        if (line.length > 32768) {
          if (!cwd) cwd = extractFastField(line, 'cwd');
          const b = bucketer.bucket(extractFastField(line, 'created_at') || extractFastField(line, 'timestamp'));
          if (!b || b.year !== year) continue;
          if (!earliest || b.ms < earliest.ms) earliest = b;
          activeDates.add(b.date);
          if (isUser) turns += 1;
          let lineTot = 0;
          if (hasTok) {
            const inp = extractFastNum(line, 'input_tokens');
            const out = extractFastNum(line, 'output_tokens');
            const cr = extractFastNum(line, 'cache_read_tokens');
            if (inp != null || out != null || cr != null) {
              hasTokenData = true;
              const lIn = inp || 0;
              const lOut = out || 0;
              const lCr = cr || 0;
              inputTokens += lIn;
              outputTokens += lOut;
              cacheReadTokens += lCr;
              lineTot = lIn + lOut + lCr;
              if (lineTot > 0) dailyTokensByDate[b.date] = (dailyTokensByDate[b.date] || 0) + lineTot;
            }
          }
          if (hasModel) {
            const m = extractFastField(line, 'model');
            if (m) modelWeights.set(m, (modelWeights.get(m) || 0) + (lineTot || 1));
          }
          continue;
        }

        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }

        if (!cwd && typeof rec.cwd === 'string' && rec.cwd) cwd = rec.cwd;
        const b = bucketer.bucket(rec.created_at ?? rec.timestamp);
        if (!b || b.year !== year) continue;
        if (!earliest || b.ms < earliest.ms) earliest = b;
        activeDates.add(b.date);

        if (rec.type === 'USER_INPUT') {
          turns += 1;
          if (includePrompts && typeof rec.content === 'string') {
            const text = rec.content.trim();
            if (text && !text.startsWith('[') && text.length <= 200) {
              promptSamples.push(text);
            }
          }
        }

        let lineTot = 0;
        if (
          typeof rec.input_tokens === 'number' ||
          typeof rec.output_tokens === 'number' ||
          typeof rec.cache_read_tokens === 'number'
        ) {
          hasTokenData = true;
          const lIn = Number(rec.input_tokens || 0);
          const lOut = Number(rec.output_tokens || 0);
          const lCr = Number(rec.cache_read_tokens || 0);
          inputTokens += lIn;
          outputTokens += lOut;
          cacheReadTokens += lCr;
          lineTot = lIn + lOut + lCr;
          if (lineTot > 0) dailyTokensByDate[b.date] = (dailyTokensByDate[b.date] || 0) + lineTot;
        }
        if (typeof rec.model === 'string' && rec.model.trim()) {
          const m = rec.model.trim();
          modelWeights.set(m, (modelWeights.get(m) || 0) + (lineTot || 1));
        }
      }

      if (!earliest) continue;

      let topModel = '';
      let topModelW = -1;
      for (const [m, w] of modelWeights.entries()) {
        if (w > topModelW) {
          topModel = m;
          topModelW = w;
        }
      }

      byId.set(convId, {
        agentId: AGENT_META.id,
        agentName: AGENT_META.name,
        sessionId: `antigravity:${convId}`,
        cwd: cwd || `antigravity://${profile}`,
        gitRemote: '',
        model: topModel,
        startedAtMs: earliest.ms,
        date: earliest.date,
        hour: earliest.hour,
        turns: turns || 1,
        inputTokens: hasTokenData ? inputTokens : null,
        outputTokens: hasTokenData ? outputTokens : null,
        cacheReadTokens: hasTokenData ? cacheReadTokens : null,
        totalTokens: hasTokenData ? inputTokens + outputTokens + cacheReadTokens : null,
        costUsd: null,
        linesAdded: null,
        linesRemoved: null,
        promptSamples,
        activeDates: Array.from(activeDates),
        ...(hasTokenData ? { dailyTokensByDate } : {}),
      });
    }

    // Add summary-only conversations that don't have a transcript.jsonl on disk
    if (!inventoryOnly && summaryIndex.size > 0) {
      for (const [convId, meta] of summaryIndex.entries()) {
        if (byId.has(convId)) continue;
        const b = bucketer.bucket(meta.lastModifiedTime);
        if (!b || b.year !== year) continue;
        byId.set(convId, {
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `antigravity:${convId}`,
          cwd: meta.cwd || `antigravity://${profile}`,
          gitRemote: '',
          model: '',
          startedAtMs: b.ms,
          date: b.date,
          hour: b.hour,
          turns: Math.max(1, Math.round((meta.stepCount || 2) / 2)),
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          totalTokens: null,
          costUsd: null,
          linesAdded: null,
          linesRemoved: null,
          promptSamples: [],
        });
      }
    }
  }

  return { sessions: foldSubagents(byId, parentOf), extraMetrics: {}, knownIds: byId.keys() };
}

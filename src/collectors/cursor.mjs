import path from 'node:path';
import { querySqliteReadOnly, listSqliteTables, listSqliteColumns } from '../sqlite.mjs';
import { pathExists } from '../logfiles.mjs';

export const AGENT_META = {
  id: 'cursor',
  name: 'Cursor',
  color: '#b49be8',
};

export async function collectCursor({ homeDir, year, bucketer }) {
  const trackingDb = path.join(homeDir, '.cursor', 'ai-tracking', 'ai-code-tracking.db');
  if (!pathExists(trackingDb)) return { sessions: [], extraMetrics: {} };

  const tables = await listSqliteTables(trackingDb);
  const sessions = [];
  const extraMetrics = {};

  if (tables.has('conversation_summaries')) {
    const cols = await listSqliteColumns(trackingDb, 'conversation_summaries');
    const selectCols = [
      'conversationId',
      cols.has('model') ? 'model' : "'' AS model",
      cols.has('mode') ? 'mode' : "'' AS mode",
      cols.has('updatedAt') ? 'updatedAt' : 'NULL AS updatedAt',
    ];
    const rows = await querySqliteReadOnly(
      trackingDb,
      `SELECT ${selectCols.join(', ')} FROM conversation_summaries`
    );

    for (const r of rows) {
      const b = bucketer.bucket(r.updatedAt);
      if (!b || b.year !== year) continue;
      sessions.push({
        agentId: AGENT_META.id,
        agentName: AGENT_META.name,
        sessionId: `cursor:${r.conversationId}`,
        cwd: 'cursor://workspace',
        gitRemote: '',
        model: typeof r.model === 'string' ? r.model : '',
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
    }
  }

  if (tables.has('scored_commits')) {
    const cols = await listSqliteColumns(trackingDb, 'scored_commits');
    const selectCols = [
      cols.has('commitDate') ? 'commitDate' : 'NULL AS commitDate',
      cols.has('scoredAt') ? 'scoredAt' : 'NULL AS scoredAt',
      cols.has('linesAdded') ? 'linesAdded' : '0 AS linesAdded',
      cols.has('tabLinesAdded') ? 'tabLinesAdded' : '0 AS tabLinesAdded',
      cols.has('composerLinesAdded') ? 'composerLinesAdded' : '0 AS composerLinesAdded',
      cols.has('humanLinesAdded') ? 'humanLinesAdded' : '0 AS humanLinesAdded',
      cols.has('v2AiPercentage') ? 'v2AiPercentage' : 'NULL AS v2AiPercentage',
    ];
    const rows = await querySqliteReadOnly(
      trackingDb,
      `SELECT ${selectCols.join(', ')} FROM scored_commits`
    );
    let aiLines = 0;
    let totalLines = 0;
    let pctSum = 0;
    let pctCnt = 0;
    for (const r of rows) {
      const b = bucketer.bucket(r.commitDate ?? r.scoredAt);
      if (!b || b.year !== year) continue;
      const tab = Number(r.tabLinesAdded || 0);
      const comp = Number(r.composerLinesAdded || 0);
      const human = Number(r.humanLinesAdded || 0);
      aiLines += tab + comp;
      totalLines += tab + comp + human;
      if (typeof r.v2AiPercentage === 'number' && Number.isFinite(r.v2AiPercentage)) {
        pctSum += r.v2AiPercentage;
        pctCnt += 1;
      }
    }
    if (totalLines > 0) {
      extraMetrics.aiCodeRatioPct = Math.round((aiLines / totalLines) * 100);
      extraMetrics.cursorAiLinesAdded = aiLines;
    } else if (pctCnt > 0) {
      extraMetrics.aiCodeRatioPct = Math.round(pctSum / pctCnt);
    }
  }

  return { sessions, extraMetrics };
}

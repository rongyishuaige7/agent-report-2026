import fs from 'node:fs';
import path from 'node:path';
import { safeReaddir, pathExists, readHeadUtf8, forEachLine, extractFastField, noteDenied, walkJsonl } from '../logfiles.mjs';
import { mergeSession } from '../sessions.mjs';

export const AGENT_META = {
  id: 'claude',
  name: 'Claude Code',
  color: '#e07b53',
};

function isHumanUserMessage(content) {
  if (typeof content === 'string') return content.trim().length > 0;
  if (Array.isArray(content)) {
    // Claude Code wraps tool results as type="user" with tool_result blocks; exclude those from human turns
    return content.some((b) => b && b.type === 'text' && typeof b.text === 'string' && b.text.trim().length > 0);
  }
  return false;
}

function extractUserText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (block && block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text.trim());
      }
    }
    return parts.join(' ').trim();
  }
  return '';
}

function decodeClaudeProjectDir(dirName) {
  if (!dirName || !dirName.startsWith('-')) return dirName || '';
  return dirName.replace(/^-/, '/').replace(/-/g, '/');
}

function extractFastNum(line, key) {
  const re = new RegExp(`"${key}"\\s*:\\s*([0-9.]+)`);
  const m = re.exec(line);
  return m ? Number(m[1]) : null;
}

function discoverClaudeRoots(homeDir) {
  const entries = safeReaddir(homeDir).filter(
    (e) =>
      e.isDirectory() &&
      (e.name === '.claude' || e.name.startsWith('.claude-')) &&
      !/(\.bak|backup|candidates)/i.test(e.name)
  );
  const roots = [];
  for (const ent of entries) {
    const p = path.join(homeDir, ent.name, 'projects');
    if (pathExists(p)) roots.push(p);
  }
  return roots;
}

/**
 * Every log worth opening. Subagents write logs of their own, next to the session (`agent-*.jsonl`)
 * or below it (`<session>/subagents/`), so they come last, when their session is already known.
 * Older logs come first: a forked session repeats the log it came from.
 */
function listLogs(projectRoots, year) {
  const logs = [];
  for (const projectsRoot of projectRoots) {
    for (const { name: dirName } of safeReaddir(projectsRoot).filter((d) => d.isDirectory())) {
      const dirPath = path.join(projectsRoot, dirName);
      const found = [];
      for (const entry of safeReaddir(dirPath)) {
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          found.push({ filePath: path.join(dirPath, entry.name), sid: entry.name.replace(/\.jsonl$/, ''), sub: entry.name.startsWith('agent-') });
        } else if (entry.isDirectory()) {
          for (const filePath of walkJsonl(path.join(dirPath, entry.name, 'subagents'))) found.push({ filePath, sid: entry.name, sub: true });
        }
      }
      for (const log of found) {
        try {
          const stat = fs.statSync(log.filePath);
          if (stat.mtime.getFullYear() >= year) logs.push({ ...log, dirName, stat });
        } catch (err) {
          noteDenied(log.filePath, err);
        }
      }
    }
  }
  return logs.sort((a, b) => a.sub - b.sub || a.stat.mtimeMs - b.stat.mtimeMs);
}

function topOf(counts) {
  let top = '';
  for (const [name, n] of counts) if (n > (counts.get(top) || 0)) top = name;
  return top;
}

export async function collectClaude({
  homeDir,
  year,
  bucketer,
  includePrompts = false,
  inventoryOnly = false,
}) {
  const projectRoots = discoverClaudeRoots(homeDir);
  if (!projectRoots.length) return { sessions: [], extraMetrics: {} };

  const bySession = new Map();
  const knownIds = new Set();        // also sessions with nothing of their own, for whoever else refers to them
  const seenRecords = new Set();     // uuid of every line, across all logs
  const messageOwner = new Map();    // reply id -> the log that counted it

  for (const { filePath, sid, sub, dirName, stat } of listLogs(projectRoots, year)) {
    let sessionId = sid;

    // Fast path for Phase 1 inventory: only inspect file header (<= 64 KB)
    if (inventoryOnly) {
      if (sub && bySession.has(sid)) continue;
      const head = readHeadUtf8(filePath, 65536);
      const cwd = extractFastField(head, 'cwd') || decodeClaudeProjectDir(dirName);
      sessionId = extractFastField(head, 'sessionId') || sid;
      if (bySession.has(sessionId)) continue;
      const tsStr = extractFastField(head, 'timestamp');
      let b = bucketer.bucket(tsStr || stat.mtimeMs);
      // Begun in an earlier year but still written to: collect will count it, so list its project
      if (b && b.year < year) b = bucketer.bucket(stat.mtimeMs);
      if (!b || b.year !== year) continue;

      bySession.set(sessionId, {
        agentId: AGENT_META.id,
        agentName: AGENT_META.name,
        sessionId: `claude:${sessionId}`,
        cwd,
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
    let earliestBucket = null;
    let turns = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let hasTokenData = false;
    let costUsd = null;
    let linesAdded = null;
    let linesRemoved = null;
    const modelCounts = new Map();
    const promptSamples = [];
    const dailyTokensByDate = {};
    const activeDates = new Set();

    /** A line another log already accounted for: same record, or same reply under a new record. */
    const isRepeated = (uuid, msgId) => {
      if (uuid && seenRecords.has(uuid)) return true;
      if (uuid) seenRecords.add(uuid);
      return (messageOwner.get(msgId) ?? filePath) !== filePath;
    };
    const noteDay = (b) => {
      activeDates.add(b.date);
      if (!earliestBucket || b.ms < earliestBucket.ms) earliestBucket = b;
    };
    const noteReply = (b, msgId, model, usage) => {
      if (messageOwner.has(msgId)) return; // one reply is logged as several lines with the same usage
      messageOwner.set(msgId, filePath);
      if (typeof model === 'string' && model && model !== '<synthetic>') modelCounts.set(model, (modelCounts.get(model) || 0) + 1);
      if (!usage) return;
      hasTokenData = true;
      const lineIn = Number(usage.input_tokens || 0) + Number(usage.cache_creation_input_tokens || 0);
      const lineOut = Number(usage.output_tokens || 0);
      const lineCr = Number(usage.cache_read_input_tokens || 0);
      inputTokens += lineIn;
      outputTokens += lineOut;
      cacheReadTokens += lineCr;
      const lineTot = lineIn + lineOut + lineCr;
      if (lineTot > 0) dailyTokensByDate[b.date] = (dailyTokensByDate[b.date] || 0) + lineTot;
    };

    const processLine = (line, i) => {
      if (!line || line[0] !== '{') return;

      const isCost = line.includes('"type":"cost-state"') || line.includes('"totalCostUSD"');
      const isUser = line.includes('"type":"user"');
      const isAsst = line.includes('"type":"assistant"');
      if (!isCost && !isUser && !isAsst) return;

      // Avoid full JSON.parse on huge tool-result / base64 lines (> 64 KB)
      if (line.length > 65536 && !isCost) {
        if (!cwd) cwd = extractFastField(line, 'cwd');
        const b = bucketer.bucket(extractFastField(line, 'timestamp'));
        if (!b || b.year !== year) return;
        const msgId = isAsst ? extractFastField(line, 'id') || `${filePath}:${i}` : '';
        if (isRepeated(extractFastField(line, 'uuid'), msgId)) return;
        noteDay(b);
        if (!sub && isUser && !line.includes('"isSidechain":true') && !line.includes('"type":"tool_result"')) turns += 1;
        if (isAsst) {
          const usage = {};
          for (const key of ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']) usage[key] = extractFastNum(line, key);
          const measured = usage.input_tokens != null || usage.output_tokens != null || usage.cache_read_input_tokens != null;
          noteReply(b, msgId, extractFastField(line, 'model'), measured ? usage : null);
        }
        return;
      }

      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        return;
      }

      if (!cwd && typeof rec.cwd === 'string' && rec.cwd) cwd = rec.cwd;
      if (typeof rec.sessionId === 'string' && rec.sessionId) sessionId = rec.sessionId;

      if (rec.type === 'cost-state') {
        if (typeof rec.totalCostUSD === 'number') costUsd = rec.totalCostUSD;
        if (typeof rec.totalLinesAdded === 'number') linesAdded = rec.totalLinesAdded;
        if (typeof rec.totalLinesRemoved === 'number') linesRemoved = rec.totalLinesRemoved;
        return;
      }

      const b = bucketer.bucket(rec.timestamp);
      if (!b || b.year !== year) return;

      const isReply = rec.type === 'assistant' && rec.message && typeof rec.message === 'object';
      const msgId = isReply ? rec.message.id || rec.uuid || `${filePath}:${i}` : '';
      if (isRepeated(rec.uuid, msgId)) return;
      noteDay(b);

      if (!sub && rec.type === 'user' && !rec.isSidechain && rec.message && isHumanUserMessage(rec.message.content)) {
        turns += 1;
        if (includePrompts) {
          const text = extractUserText(rec.message.content);
          if (text && !text.startsWith('<') && text.length <= 200) {
            promptSamples.push(text);
          }
        }
      }

      if (isReply) {
        const { usage } = rec.message;
        noteReply(b, msgId, rec.message.model || rec.requestedModel, usage && typeof usage === 'object' ? usage : null);
      }
    };

    try {
      await forEachLine(filePath, stat.size, processLine);
    } catch (err) {
      noteDenied(filePath, err);
      continue;
    }

    knownIds.add(sessionId);
    if (!earliestBucket) continue; // nothing this year, or nothing that another log does not have

    const session = {
      agentId: AGENT_META.id,
      agentName: AGENT_META.name,
      sessionId: `claude:${sessionId}`,
      cwd: cwd || decodeClaudeProjectDir(dirName),
      gitRemote: '',
      model: topOf(modelCounts),
      startedAtMs: earliestBucket.ms,
      date: earliestBucket.date,
      hour: earliestBucket.hour,
      turns: turns || 1,
      inputTokens: hasTokenData ? inputTokens : null,
      outputTokens: hasTokenData ? outputTokens : null,
      cacheReadTokens: hasTokenData ? cacheReadTokens : null,
      totalTokens: hasTokenData ? inputTokens + outputTokens + cacheReadTokens : null,
      costUsd,
      linesAdded,
      linesRemoved,
      promptSamples,
      activeDates: Array.from(activeDates),
      ...(hasTokenData ? { dailyTokensByDate } : {}),
    };
    const known = bySession.get(sessionId);
    if (!known) {
      bySession.set(sessionId, session);
      continue;
    }
    mergeSession(known, session);
    if (sub) continue;
    // The same session kept in two places, e.g. after its project folder was renamed
    known.turns += turns;
    known.promptSamples.push(...promptSamples);
    known.costUsd = costUsd ?? known.costUsd;
    known.linesAdded = linesAdded ?? known.linesAdded;
    known.linesRemoved = linesRemoved ?? known.linesRemoved;
  }

  return { sessions: Array.from(bySession.values()), extraMetrics: {}, knownIds };
}

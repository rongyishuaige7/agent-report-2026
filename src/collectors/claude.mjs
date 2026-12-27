import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export const AGENT_META = {
  id: 'claude',
  name: 'Claude Code',
  color: '#e07b53',
};

const STREAM_THRESHOLD_BYTES = 32 * 1024 * 1024;

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function readHeadUtf8(filePath, maxBytes = 65536) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString('utf8', 0, bytesRead);
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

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

function extractFastField(line, key) {
  const re = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`);
  const m = re.exec(line);
  return m ? m[1] : '';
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
    if (fs.existsSync(p)) roots.push(p);
  }
  return roots;
}

async function forEachLine(filePath, fileSize, onLine) {
  if (fileSize <= STREAM_THRESHOLD_BYTES) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) {
      onLine(lines[i], i);
    }
    return;
  }

  // Stream huge JSONL files (> 32 MB, even > 1 GB) without hitting V8 max string length
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 256 * 1024 }),
    crlfDelay: Infinity,
  });
  let idx = 0;
  for await (const line of rl) {
    onLine(line, idx++);
  }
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

  const sessions = [];
  const seenSessions = new Set();

  for (const projectsRoot of projectRoots) {
    const projectDirs = safeReaddir(projectsRoot).filter((d) => d.isDirectory());

    for (const dirEntry of projectDirs) {
      const dirPath = path.join(projectsRoot, dirEntry.name);
      const files = safeReaddir(dirPath).filter((f) => f.isFile() && f.name.endsWith('.jsonl'));

      for (const fileEntry of files) {
        const filePath = path.join(dirPath, fileEntry.name);
        let stat;
        try {
          stat = fs.statSync(filePath);
          if (stat.mtime.getFullYear() < year) continue;
        } catch {
          continue;
        }

        let sessionId = fileEntry.name.replace(/\.jsonl$/, '');

        // Fast path for Phase 1 inventory: only inspect file header (<= 64 KB)
        if (inventoryOnly) {
          const head = readHeadUtf8(filePath, 65536);
          const cwd = extractFastField(head, 'cwd') || decodeClaudeProjectDir(dirEntry.name);
          const sid = extractFastField(head, 'sessionId') || sessionId;
          if (seenSessions.has(sid)) continue;
          const tsStr = extractFastField(head, 'timestamp');
          let b = bucketer.bucket(tsStr || stat.mtimeMs);
          // Begun in an earlier year but still written to: collect will count it, so list its project
          if (b && b.year < year) b = bucketer.bucket(stat.mtimeMs);
          if (!b || b.year !== year) continue;
          seenSessions.add(sid);

          sessions.push({
            agentId: AGENT_META.id,
            agentName: AGENT_META.name,
            sessionId: `claude:${sid}`,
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
        let hasInYearEvent = false;
        let turns = 0;
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let hasTokenData = false;
        let costUsd = null;
        let linesAdded = null;
        let linesRemoved = null;
        const modelCounts = new Map();
        const seenMsgIds = new Set();
        const promptSamples = [];
        const dailyTokensByDate = {};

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
            if (b && b.year === year) {
              hasInYearEvent = true;
              if (!earliestBucket || b.ms < earliestBucket.ms) earliestBucket = b;
              if (isUser && !line.includes('"isSidechain":true') && !line.includes('"type":"tool_result"')) {
                turns += 1;
              }
              if (isAsst) {
                const msgId = extractFastField(line, 'id') || `big-${i}`;
                if (!seenMsgIds.has(msgId)) {
                  seenMsgIds.add(msgId);
                  const inp = extractFastNum(line, 'input_tokens');
                  const out = extractFastNum(line, 'output_tokens');
                  const cr = extractFastNum(line, 'cache_read_input_tokens');
                  const cc = extractFastNum(line, 'cache_creation_input_tokens');
                  if (inp != null || out != null || cr != null) {
                    hasTokenData = true;
                    const lineIn = (inp || 0) + (cc || 0);
                    const lineOut = out || 0;
                    const lineCr = cr || 0;
                    inputTokens += lineIn;
                    outputTokens += lineOut;
                    cacheReadTokens += lineCr;
                    const lineTot = lineIn + lineOut + lineCr;
                    if (lineTot > 0) dailyTokensByDate[b.date] = (dailyTokensByDate[b.date] || 0) + lineTot;
                  }
                  const m = extractFastField(line, 'model');
                  if (m && m !== '<synthetic>') modelCounts.set(m, (modelCounts.get(m) || 0) + 1);
                }
              }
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

          hasInYearEvent = true;
          if (!earliestBucket || b.ms < earliestBucket.ms) earliestBucket = b;

          if (rec.type === 'user' && !rec.isSidechain && rec.message && isHumanUserMessage(rec.message.content)) {
            turns += 1;
            if (includePrompts) {
              const text = extractUserText(rec.message.content);
              if (text && !text.startsWith('<') && text.length <= 200) {
                promptSamples.push(text);
              }
            }
          }

          if (rec.type === 'assistant' && rec.message && typeof rec.message === 'object') {
            const msgId = rec.message.id || rec.uuid || `line-${i}`;
            if (seenMsgIds.has(msgId)) return;
            seenMsgIds.add(msgId);

            const model = rec.message.model || rec.requestedModel;
            if (typeof model === 'string' && model && model !== '<synthetic>') {
              modelCounts.set(model, (modelCounts.get(model) || 0) + 1);
            }

            const usage = rec.message.usage;
            if (usage && typeof usage === 'object') {
              hasTokenData = true;
              const lineIn = Number(usage.input_tokens || 0) + Number(usage.cache_creation_input_tokens || 0);
              const lineOut = Number(usage.output_tokens || 0);
              const lineCr = Number(usage.cache_read_input_tokens || 0);
              inputTokens += lineIn;
              outputTokens += lineOut;
              cacheReadTokens += lineCr;
              const lineTot = lineIn + lineOut + lineCr;
              if (lineTot > 0) dailyTokensByDate[b.date] = (dailyTokensByDate[b.date] || 0) + lineTot;
            }
          }
        };

        try {
          await forEachLine(filePath, stat.size, processLine);
        } catch {
          continue;
        }

        if (!hasInYearEvent || !earliestBucket || seenSessions.has(sessionId)) continue;
        seenSessions.add(sessionId);

        let topModel = '';
        let topModelN = 0;
        for (const [m, n] of modelCounts.entries()) {
          if (n > topModelN) {
            topModel = m;
            topModelN = n;
          }
        }

        sessions.push({
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `claude:${sessionId}`,
          cwd: cwd || decodeClaudeProjectDir(dirEntry.name),
          gitRemote: '',
          model: topModel,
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
          ...(hasTokenData ? { dailyTokensByDate } : {}),
        });
      }
    }
  }

  return { sessions, extraMetrics: {} };
}

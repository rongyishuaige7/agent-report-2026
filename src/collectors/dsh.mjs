import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { safeReaddir, pathExists, noteDenied } from '../logfiles.mjs';

export const AGENT_META = {
  id: 'dsh',
  name: 'DSH',
  color: '#e69f00',
};

const SESSION_FILES = [
  'session.v4.jsonl.zstd',
  'session.v4.jsonl',
  'session.v3.jsonl.zstd',
  'session.v3.jsonl',
  'session.v2.jsonl.zstd',
  'session.v2.jsonl',
  'session.v1.jsonl.zstd',
  'session.v1.jsonl',
  'session.jsonl.zstd',
  'session.jsonl',
];

const ZSTD_MAGIC = 0xFD2FB528;
const MAX_ZSTD_FILE_BYTES = 64 * 1024 * 1024;
const MAX_DECODED_BYTES = 128 * 1024 * 1024;

let cachedZstdCli = undefined;

function hasZstdCli() {
  if (cachedZstdCli !== undefined) return cachedZstdCli;
  try {
    execFileSync('zstd', ['--version'], { stdio: 'ignore', timeout: 2000 });
    cachedZstdCli = true;
  } catch {
    cachedZstdCli = false;
  }
  return cachedZstdCli;
}

function discoverDshHomes(homeDir) {
  const candidates = [path.join(homeDir, '.dsh')];
  if (homeDir === os.homedir() && process.env.DSH_HOME && process.env.DSH_HOME.trim()) {
    let custom = process.env.DSH_HOME.trim();
    if (custom === '~') custom = os.homedir();
    else if (custom.startsWith('~/') || custom.startsWith('~\\')) custom = path.join(os.homedir(), custom.slice(2));
    candidates.unshift(custom);
  }
  const seen = new Set();
  const homes = [];
  for (const p of candidates) {
    const resolved = path.resolve(p);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (pathExists(path.join(resolved, 'sessions'))) homes.push(resolved);
  }
  return homes;
}

/**
 * Load ~/.dsh/storages/workspace.json to map sessionId -> canonical workspace path.
 */
function loadWorkspaceSessionMap(dshHome) {
  const map = new Map();
  const wsFile = path.join(dshHome, 'storages', 'workspace.json');
  if (!fs.existsSync(wsFile)) return map;
  try {
    const raw = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
    const workspaces = raw?.tables?.workspaces;
    if (!workspaces || typeof workspaces !== 'object') return map;
    for (const ws of Object.values(workspaces)) {
      if (!ws || typeof ws !== 'object') continue;
      const wsPath = typeof ws.path === 'string' ? ws.path.trim() : '';
      const sessionIds = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
      for (const sid of sessionIds) {
        if (typeof sid === 'string' && sid && wsPath) {
          map.set(sid, wsPath);
        }
      }
    }
  } catch {
    // ignore malformed workspace.json
  }
  return map;
}

/**
 * Scan concatenated multi-frame Zstandard stream boundaries.
 * Node's zlib.zstdDecompressSync stops after the first frame; DSH v4 logs append
 * a new zstd frame on every flush, so we must decompress each complete frame.
 */
function scanZstdFrames(buffer, maxFrames = Infinity) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length && frames.length < maxFrames) {
    const start = offset;
    if (buffer.length - offset < 4) break;
    const magic = buffer.readUInt32LE(offset);
    if (magic !== ZSTD_MAGIC) {
      // Skippable frame: 0x184D2A50..0x184D2A5F
      if ((magic >>> 4) === 0x184D2A5) {
        if (buffer.length - offset < 8) break;
        const size = buffer.readUInt32LE(offset + 4);
        const end = offset + 8 + size;
        if (end > buffer.length) break;
        offset = end;
        continue;
      }
      break;
    }
    offset += 4;
    if (offset >= buffer.length) break;
    const descriptor = buffer.readUInt8(offset++);
    if ((descriptor & 8) !== 0) break; // reserved bit
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : (1 << contentSizeFlag);
    const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (offset + headerBytes > buffer.length) break;
    offset += headerBytes;

    let truncated = false;
    for (;;) {
      if (offset + 3 > buffer.length) {
        truncated = true;
        break;
      }
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const lastBlock = (blockHeader & 1) !== 0;
      const blockType = (blockHeader >>> 1) & 3;
      const blockSize = blockHeader >>> 3;
      if (blockType === 3) {
        truncated = true;
        break;
      }
      const storedBytes = blockType === 1 ? 1 : blockSize;
      if (offset + storedBytes > buffer.length) {
        truncated = true;
        break;
      }
      offset += storedBytes;
      if (lastBlock) break;
    }
    if (truncated) break;
    if (checksum) {
      if (offset + 4 > buffer.length) break;
      offset += 4;
    }
    frames.push([start, offset]);
  }
  return frames;
}

function forEachDecodedLine(filePath, isZstd, inventoryOnly, onLine) {
  if (!isZstd) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (onLine(lines[i], i) === false) return;
    }
    return;
  }

  if (typeof zlib.zstdDecompressSync === 'function') {
    const buf = fs.readFileSync(filePath);
    if (buf.length > MAX_ZSTD_FILE_BYTES) return;
    const frames = scanZstdFrames(buf, inventoryOnly ? 1 : Infinity);
    let totalDecoded = 0;
    let lineIdx = 0;
    for (const [start, end] of frames) {
      const remaining = MAX_DECODED_BYTES - totalDecoded;
      if (remaining <= 0) break;
      let chunk;
      try {
        chunk = zlib.zstdDecompressSync(buf.subarray(start, end), { maxOutputLength: remaining });
      } catch {
        continue;
      }
      totalDecoded += chunk.length;
      const lines = chunk.toString('utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (onLine(lines[i], lineIdx++) === false) return;
      }
    }
    return;
  }

  if (hasZstdCli()) {
    const raw = execFileSync('zstd', ['-dc', filePath], {
      encoding: 'utf8',
      maxBuffer: MAX_DECODED_BYTES,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15000,
    });
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (onLine(lines[i], i) === false) return;
    }
  }
}

function findSessionFile(sessionDir) {
  for (const name of SESSION_FILES) {
    const fp = path.join(sessionDir, name);
    if (fs.existsSync(fp)) return fp;
  }
  return null;
}

function nonNeg(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

function normalizeDshModel(raw) {
  if (typeof raw !== 'string') return '';
  let m = raw.trim();
  if (!m) return '';
  m = m.replace(/^(cn|global|us|eu|ap):/i, '');
  return m;
}

function extractUserText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block.trim());
      } else if (block && block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text.trim());
      }
    }
    return parts.join(' ').trim();
  }
  return '';
}

function isHumanUserMessage(rec) {
  const d = rec.data;
  if (!d || typeof d !== 'object') return false;
  if (d.role === 'system') return false;
  const src = d.source;
  if (src == null) return true;
  if (typeof src === 'string') return src === 'user';
  if (typeof src === 'object') return src.kind === 'user';
  return false;
}

function extractEventUsage(rec) {
  if (rec.type === 'assistant/chunk' && rec.data?.chunk?.type === 'usage') {
    return rec.data.chunk.usage || null;
  }
  if (rec.type === 'assistant/message' && rec.data?.usage && typeof rec.data.usage === 'object') {
    return rec.data.usage;
  }
  if (rec.type === 'assistant/message' || rec.type === 'assistant/attempt') {
    const stream = rec.data?.stream;
    if (Array.isArray(stream)) {
      for (let i = stream.length - 1; i >= 0; i--) {
        if (stream[i]?.type === 'chunk' && stream[i].chunk?.type === 'usage') {
          return stream[i].chunk.usage || null;
        }
      }
    }
  }
  return null;
}

export async function collectDsh({
  homeDir,
  year,
  bucketer,
  includePrompts = false,
  inventoryOnly = false,
}) {
  const dshHomes = discoverDshHomes(homeDir);
  if (!dshHomes.length) return { sessions: [], extraMetrics: {}, warnings: [] };

  const canDecompressZstd = typeof zlib.zstdDecompressSync === 'function' || hasZstdCli();
  let warnedMissingZstd = false;
  const warnings = [];
  const sessions = [];
  const seenSessions = new Set();

  for (const dshHome of dshHomes) {
    const wsSessionMap = loadWorkspaceSessionMap(dshHome);
    const rootDir = path.join(dshHome, 'sessions');
    const workspaceDirs = safeReaddir(rootDir).filter((e) => e.isDirectory());

    for (const wsEntry of workspaceDirs) {
      const wsPath = path.join(rootDir, wsEntry.name);
      const sessionDirs = safeReaddir(wsPath).filter((e) => e.isDirectory());

      for (const sEntry of sessionDirs) {
        const sDir = path.join(wsPath, sEntry.name);
        const fp = findSessionFile(sDir);
        if (!fp) continue;

        let stat;
        try {
          stat = fs.statSync(fp);
          if (!stat.isFile() || stat.size === 0 || stat.mtime.getFullYear() < year) continue;
        } catch (err) {
          noteDenied(fp, err);
          continue;
        }

        const isZstd = fp.endsWith('.zstd');
        if (isZstd && !canDecompressZstd) {
          if (!warnedMissingZstd) {
            warnedMissingZstd = true;
            warnings.push(
              'Detected DSH .zstd sessions, but Node < 22.15 and zstd CLI were not found. Upgrade to Node 22.15+ or install zstd to include DSH.'
            );
          }
          continue;
        }

        let sid = sEntry.name;
        let cwd = '';
        let headerBucket = null;
        let earliestBucket = null;
        let inheritedEventCount = 0;
        let currentModel = '';
        let turns = 0;
        let stepTurns = new Set();
        const activeDates = new Set();
        const promptSamples = [];
        // Deduplicate streaming + final usage per (turn, step), and rollback on llm/retry-started
        const usageByStep = new Map();
        const looseUsages = [];

        try {
          forEachDecodedLine(fp, isZstd, inventoryOnly, (line, idx) => {
            if (!line || line[0] !== '{') return true;
            if (inventoryOnly && idx > 0 && headerBucket) return false;

            let rec;
            try {
              rec = JSON.parse(line);
            } catch {
              return true;
            }
            if (!rec || typeof rec !== 'object') return true;

            if (rec.type === 'session') {
              if (typeof rec.id === 'string' && rec.id) sid = rec.id;
              if (typeof rec.cwd === 'string' && rec.cwd) cwd = rec.cwd;
              if (Number.isSafeInteger(rec.inheritedEventCount) && rec.inheritedEventCount >= 0) {
                inheritedEventCount = Math.max(inheritedEventCount, rec.inheritedEventCount);
              } else if (rec.parentSession && Number.isSafeInteger(rec.seedLength) && rec.seedLength >= 0) {
                inheritedEventCount = Math.max(inheritedEventCount, rec.seedLength);
              }
              const b = bucketer.bucket(rec.createdAt ?? rec.time ?? rec.timestamp ?? stat.mtimeMs);
              if (b && b.year === year) {
                headerBucket = b;
                earliestBucket = b;
              }
              if (inventoryOnly) return false;
              return true;
            }

            if (inventoryOnly) return true;

            // Skip fork/subagent inherited parent history to prevent double counting
            if (Number.isSafeInteger(rec.seq) && rec.seq < inheritedEventCount) return true;

            const evTime = rec.time ?? rec.timestamp ?? rec.createdAt;
            const b = bucketer.bucket(evTime);
            const inYear = b && b.year === year;

            if (rec.type === 'request/header') {
              const m = normalizeDshModel(rec.data?.header?.config?.model);
              if (m) currentModel = m;
              return true;
            }

            if (rec.type === 'request/context' || rec.type === 'model/switch') {
              const m = normalizeDshModel(rec.data?.model || rec.model);
              if (m && !currentModel) currentModel = m;
              return true;
            }

            if (rec.type === 'llm/retry-started') {
              if (Number.isSafeInteger(rec.data?.turn) && Number.isSafeInteger(rec.data?.step)) {
                usageByStep.delete(`${rec.data.turn}:${rec.data.step}`);
              }
              return true;
            }

            if (rec.type === 'user/message') {
              if (!isHumanUserMessage(rec)) return true;
              const mb = b || headerBucket;
              if (!mb || mb.year !== year) return true;
              if (!earliestBucket || mb.ms < earliestBucket.ms) earliestBucket = mb;
              activeDates.add(mb.date);
              turns += 1;
              if (includePrompts && promptSamples.length < 30) {
                const txt = extractUserText(rec.data?.content ?? rec.content);
                if (txt && !txt.startsWith('<') && txt.length <= 200) {
                  promptSamples.push(txt);
                }
              }
              return true;
            }

            if (rec.type === 'step/end' && inYear && Number.isSafeInteger(rec.data?.turn)) {
              stepTurns.add(rec.data.turn);
            }

            const u = extractEventUsage(rec);
            if (u) {
              const ub = b || headerBucket;
              if (!ub || ub.year !== year) return true;
              if (!earliestBucket || ub.ms < earliestBucket.ms) earliestBucket = ub;

              // DSH usage.inputTokens is already uncached input; reasoningTokens is already inside outputTokens
              const uncached = nonNeg(u.inputTokens ?? u.input_tokens);
              const output = nonNeg(u.outputTokens ?? u.output_tokens);
              const cacheRead = nonNeg(u.cacheReadTokens ?? u.cache_read_tokens);
              const cacheWrite = nonNeg(u.cacheWriteTokens ?? u.cache_write_tokens);
              const total = uncached + output + cacheRead + cacheWrite;
              if (total <= 0) return true;

              const evModel =
                normalizeDshModel(rec.data?.message?.source?.model) ||
                normalizeDshModel(rec.data?.model || rec.model) ||
                currentModel;
              if (evModel) currentModel = evModel;

              const sample = {
                uncached,
                output,
                cacheRead,
                cacheWrite,
                total,
                model: evModel,
                date: ub.date,
                costUsd: nonNeg(u.costUsd ?? u.cost_usd ?? rec.data?.costUsd),
              };

              if (Number.isSafeInteger(rec.data?.turn) && Number.isSafeInteger(rec.data?.step)) {
                usageByStep.set(`${rec.data.turn}:${rec.data.step}`, sample);
              } else {
                looseUsages.push(sample);
              }
            }
            return true;
          });
        } catch (err) {
          noteDenied(fp, err);
          continue;
        }

        if (inventoryOnly) {
          if (!headerBucket || seenSessions.has(sid)) continue;
          seenSessions.add(sid);
          sessions.push({
            agentId: AGENT_META.id,
            agentName: AGENT_META.name,
            sessionId: `dsh:${sid}`,
            rawSessionId: sid,
            cwd: cwd || wsSessionMap.get(sid) || '',
            gitRemote: '',
            model: '',
            startedAtMs: headerBucket.ms,
            date: headerBucket.date,
            hour: headerBucket.hour,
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

        const allUsage = [...usageByStep.values(), ...looseUsages];
        const effectiveTurns = turns > 0 ? turns : stepTurns.size;

        // Filter out blank sessions (zero usage and zero turns)
        if (allUsage.length === 0 && effectiveTurns === 0) continue;
        if (!earliestBucket || seenSessions.has(sid)) continue;
        seenSessions.add(sid);

        let uncachedSum = 0;
        let outputSum = 0;
        let cacheReadSum = 0;
        let cacheWriteSum = 0;
        let totalTokensSum = 0;
        let costUsdSum = 0;
        const modelWeights = new Map();
        const dailyTokensByDate = {};

        for (const s of allUsage) {
          uncachedSum += s.uncached;
          outputSum += s.output;
          cacheReadSum += s.cacheRead;
          cacheWriteSum += s.cacheWrite;
          totalTokensSum += s.total;
          costUsdSum += s.costUsd;
          if (s.model) {
            modelWeights.set(s.model, (modelWeights.get(s.model) || 0) + s.total);
          }
          if (s.date) {
            dailyTokensByDate[s.date] = (dailyTokensByDate[s.date] || 0) + s.total;
          }
        }

        let topModel = currentModel;
        let topWeight = -1;
        for (const [m, w] of modelWeights.entries()) {
          if (w > topWeight) {
            topModel = m;
            topWeight = w;
          }
        }

        const hasTokens = totalTokensSum > 0;
        sessions.push({
          agentId: AGENT_META.id,
          agentName: AGENT_META.name,
          sessionId: `dsh:${sid}`,
          rawSessionId: sid,
          cwd: cwd || wsSessionMap.get(sid) || '',
          gitRemote: '',
          model: topModel,
          startedAtMs: earliestBucket.ms,
          date: earliestBucket.date,
          hour: earliestBucket.hour,
          turns: effectiveTurns || 1,
          // inputTokens holds non-cacheRead input so index.mjs computes cacheHit = cacheRead / (inputTokens + cacheRead)
          inputTokens: hasTokens ? uncachedSum + cacheWriteSum : null,
          outputTokens: hasTokens ? outputSum : null,
          cacheReadTokens: hasTokens ? cacheReadSum : null,
          totalTokens: hasTokens ? totalTokensSum : null,
          costUsd: costUsdSum > 0 ? Number(costUsdSum.toFixed(4)) : null,
          linesAdded: null,
          linesRemoved: null,
          promptSamples,
          activeDates: Array.from(activeDates),
          ...(hasTokens ? { dailyTokensByDate } : {}),
        });
      }
    }
  }

  return { sessions, extraMetrics: {}, warnings };
}

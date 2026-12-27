import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

/**
 * Read-only access to client logs, shared by the collectors. "Not there" is normal and stays
 * silent; "not allowed" is remembered, because a report that quietly misses a client is wrong.
 */
const denied = new Set();

export function noteDenied(target, err) {
  if (err?.code === 'EACCES' || err?.code === 'EPERM') denied.add(target);
}

/** Paths refused since the last call. */
export function takeDenied() {
  const list = Array.from(denied);
  denied.clear();
  return list;
}

const DATA_ROOT = /^(?:\.(?:claude|codex|gemini|dsh|cursor)[^/]*|\.local\/share\/opencode|\.config\/orca|(?:Library\/Application Support|AppData\/(?:Local|Roaming))\/(?:orca|opencode))/;

/** Names only the client's own folder: anything deeper can spell out a project name. */
export function deniedWarning(clientName, paths, homeDir) {
  const roots = new Set();
  for (const p of paths) {
    const rel = path.relative(homeDir, p).replace(/\\/g, '/');
    if (!rel) roots.add('~');
    else if (DATA_ROOT.test(rel)) roots.add(`~/${DATA_ROOT.exec(rel)[0]}`);
  }
  const where = roots.size ? Array.from(roots).join(', ') : 'its data folder';
  return `${clientName}: permission denied for ${paths.length} path(s) in ${where}. Its sessions are missing or incomplete.`;
}

export function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    noteDenied(dir, err);
    return [];
  }
}

export function pathExists(target) {
  try {
    fs.statSync(target);
    return true;
  } catch (err) {
    noteDenied(target, err);
    return false;
  }
}

/** All .jsonl files below a folder, a few levels deep. */
export function walkJsonl(rootDir, maxDepth = 4) {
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

export function readHeadUtf8(filePath, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.toString('utf8', 0, bytesRead);
  } catch (err) {
    noteDenied(filePath, err);
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

const STREAM_THRESHOLD_BYTES = 32 * 1024 * 1024;

export async function forEachLine(filePath, fileSize, onLine) {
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

/** Pulls one string field out of JSON text without parsing it. */
export function extractFastField(text, key) {
  const m = new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`).exec(text);
  return m ? m[1] : '';
}

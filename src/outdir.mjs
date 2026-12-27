import fs from 'node:fs';
import path from 'node:path';

const NAME = 'agent-report-2026-output';
const DENIED = new Set(['EPERM', 'EACCES', 'EROFS']);

/** The usual folder, then the one used when a sandbox only lets the agent write where it was started. */
const candidates = (homeDir, cwd) => Array.from(new Set([homeDir, cwd].map((dir) => path.join(path.resolve(dir), NAME))));

/** Tries a real write: permission bits say nothing about what a sandbox allows. */
function canWrite(dir) {
  const probe = path.join(dir, `.write-test-${process.pid}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch (err) {
    if (DENIED.has(err.code)) return false;
    throw err;
  }
}

/** Where files go when no --out is given. `note` is set when that is not the usual folder. */
export function pickOutDir(homeDir, cwd = process.cwd()) {
  const [usual, local] = candidates(homeDir, cwd);
  if (canWrite(usual)) return { dir: usual };
  if (!local || !canWrite(local)) {
    throw new Error(`Cannot write to ${[usual, local].filter(Boolean).join(' or ')}. Nothing was saved. Run again from a folder you may write to, or pass --out <file>.`);
  }
  // The current folder may be somebody's repository: keep the report's data out of its commits
  const ignore = path.join(local, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n', 'utf8');
  return { dir: local, note: `${usual} is not writable here, so files are saved in ${local}. Run the next steps from the same folder.` };
}

/** The same file from both folders, latest first: steps may run inside a sandbox and outside of it. */
export function findOutputs(homeDir, fileName, cwd = process.cwd()) {
  return candidates(homeDir, cwd)
    .map((dir) => path.join(dir, fileName))
    .flatMap((file) => {
      try {
        return [{ file, at: fs.statSync(file).mtimeMs }];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at)
    .map(({ file }) => file);
}

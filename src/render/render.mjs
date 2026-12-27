import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeInsights } from '../insights.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = path.join(__dirname, 'template.html');

function safeInlineJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Never overwrite an existing rendered report by default: auto-increment suffix (-v2, -v3...).
 */
export function resolveSafeOutputPath(targetPath, { overwrite = false } = {}) {
  const abs = path.resolve(targetPath);
  if (overwrite || !fs.existsSync(abs)) return abs;

  const dir = path.dirname(abs);
  const ext = path.extname(abs) || '.html';
  const base = path.basename(abs, ext).replace(/-v\d+$/, '');
  for (let v = 2; v < 1000; v++) {
    const candidate = path.join(dir, `${base}-v${v}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  return path.join(dir, `${base}-${Date.now()}${ext}`);
}

export function renderReportHtml({ facts, insights }) {
  const template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const mergedInsights = mergeInsights(facts, insights);
  const { warnings, ...shown } = facts; // notes about this machine, not for whoever receives the file
  const payload = { facts: shown, insights: mergedInsights };
  const serialized = safeInlineJson(payload);
  return template.replace('__AGENT_WRAPPED_PAYLOAD__', () => serialized);
}

export function writeReportFile({
  facts,
  insights,
  outPath,
  overwrite = false,
}) {
  const finalPath = resolveSafeOutputPath(outPath, { overwrite });
  fs.mkdirSync(path.dirname(finalPath), { recursive: true });
  const html = renderReportHtml({ facts, insights });
  fs.writeFileSync(finalPath, html, 'utf8');
  return finalPath;
}

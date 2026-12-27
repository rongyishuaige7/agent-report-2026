import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withTmpDir } from './helpers.mjs';
import { loadPage } from './page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAYLOAD = /const PAYLOAD = (\{.*\});\n/;

const demo = () => withTmpDir((dir) => {
  const out = path.join(dir, 'demo.html');
  execFileSync('node', [path.join(ROOT, 'bin/cli.mjs'), 'demo', '--year', '2026', '--out', out]);
  const html = fs.readFileSync(out, 'utf8');
  return { html, ...JSON.parse(PAYLOAD.exec(html)[1]) };
});

/** Reads a 29x29 QR code (version 3, level L) that has no damage to repair. */
function readCode(hex) {
  const dots = hex.match(/.{8}/g).map((row) => Array.from({ length: 29 }, (_, i) => (parseInt(row, 16) >> (28 - i)) & 1));
  assert.equal(dots.length, 29);
  const format = [0, 1, 2, 3, 4].reduce((v, i) => (v << 1) | dots[8][i], 0) ^ 0b10101;
  assert.equal(format >> 3, 1, 'level L');
  const flip = [
    (r, c) => (r + c) % 2, (r) => r % 2, (r, c) => c % 3, (r, c) => (r + c) % 3,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2, (r, c) => ((r * c) % 2) + ((r * c) % 3),
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2,
  ][format & 7];
  const fixed = (r, c) => (r < 9 && (c < 9 || c > 20)) || (r > 20 && c < 9) || r === 6 || c === 6 || (Math.abs(r - 22) < 3 && Math.abs(c - 22) < 3);
  let bits = '';
  let up = true;
  for (let right = 28; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < 29; i++) {
      const r = up ? 28 - i : i;
      for (const c of [right, right - 1]) if (!fixed(r, c)) bits += dots[r][c] ^ (flip(r, c) === 0 ? 1 : 0);
    }
  }
  let at = 0;
  const take = (n) => parseInt(bits.slice(at, (at += n)), 2);
  let text = '';
  for (let mode = take(4); mode; mode = take(4)) {
    assert.ok(mode === 4 || mode === 1, 'plain bytes or digits');
    if (mode === 4) for (let left = take(8); left > 0; left--) text += String.fromCharCode(take(8));
    else for (let left = take(10); left > 0; left -= 3) text += String(take([0, 4, 7, 10][Math.min(3, left)])).padStart(Math.min(3, left), '0');
  }
  return text;
}

test('both posters print the address, and their code leads to the same one', async () => {
  const { facts, insights } = await demo();
  const page = loadPage(facts, insights);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(pkg.repository.url.includes(page.REPO), 'the address must be this repository');
  assert.equal(readCode(page.REPO_CODE), `https://${page.REPO}`);
  for (const style of ['panorama', 'card']) assert.ok(page.poster(style).split('\n').includes(page.REPO), style);
});

test('the demo says it is one, and in December it does not run ahead of the calendar', async () => {
  const { facts } = await demo();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: facts.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  assert.equal(facts.demo, true);
  if (today >= '2026-12-01') assert.deepEqual(facts.heatmap.filter((d) => d.total && d.date > today), []);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/collectors/index.mjs'), 'utf8'), /\bdemo\b/, 'a real report must never carry the mark');
});

test('the online demo is the current page', async () => {
  const shell = (html) => html.replace(PAYLOAD, '');
  const online = fs.readFileSync(path.join(ROOT, 'docs/index.html'), 'utf8');
  assert.equal(JSON.parse(PAYLOAD.exec(online)[1]).facts.demo, true, 'docs/index.html may only ever hold made-up data');
  assert.ok(shell(online) === shell((await demo()).html), 'docs/index.html is out of date: run npm run pages');
});

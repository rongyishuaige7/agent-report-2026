import test from 'node:test';
import assert from 'node:assert/strict';
import { buildYearCalendarDates } from '../src/time.mjs';
import { loadPage } from './page.mjs';

const SCREENS = [[1440, 900], [390, 844], [360, 640], [844, 390]];
const names = ['Claude Code', 'Codex', 'Antigravity', 'Cursor', 'DSH', 'OpenCode'];
const facts = {
  year: 2026,
  timeZone: 'Asia/Shanghai',
  generatedAt: '2026-12-27T00:00:00.000Z',
  privacySummary: {},
  summary: { totalSessions: 660, totalTokens: 6e9, peakHour: 22 },
  agents: names.map((name, i) => ({ id: `a${i}`, name, color: '#e07b53', model: 'x', sessions: 160 - i * 20, tokens: 1e9 / (i + 1) })),
  projects: [1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, action: 'public', displayName: `app-${n}`, displayPath: `~/app-${n}`, sessions: 200 / n, tokens: 1e8, primaryAgent: 'Codex' })),
  hourly: Array.from({ length: 24 }, (_, h) => 10 + h),
  heatmap: buildYearCalendarDates(2026).map((date) => ({ date, total: date > '2026-06' ? 3 : 0, byAgent: date > '2026-06' ? { a0: 3 } : {} })), // five empty months first
  topPhrases: [{ text: '继续', count: 333 }, { text: '没问题', count: 68 }],
};
const insights = { moments: [1, 2, 3].map((n) => ({ date: `2026-0${n}-01`, title: '全年最忙的一天', desc: '当天开了很多次会话。' })) };

/** Every card that has rows, on every screen, at a smooth and at a poor frame rate. */
function onEveryCard(check) {
  for (const [width, height] of SCREENS) {
    const page = loadPage(facts, insights, { width, height });
    const geo = page.Deck.measure();
    const kinds = page.KINDS.filter((kind) => page.CARDS[kind].build(geo).rows.length);
    assert.deepEqual([...kinds], ['year', 'hours', 'clients', 'projects', 'phrases', 'moments']);
    for (const kind of kinds) for (const fps of [60, 25]) check({ page, geo, kind, b: page.CARDS[kind].build(geo), dt: 1 / fps, where: `${kind} at ${width}x${height}, ${fps} fps` });
  }
}
const newRuler = () => ({ x: -6, v: 0, t: -6, h: 0, lift: 0 });
const rowOf = (page, b, progress) => b.rows[Math.min(b.rows.length - 1, Math.floor(page.rowAt(b, progress)))];

test('the red line stays in the row being read, never backs up and never leaves the card', () => {
  onEveryCard(({ page, geo, b, dt, where }) => {
    const rule = newRuler();
    let progress = 0;
    let arrived = false;
    for (let t = 0; t < page.readSeconds(b) + 2; t += dt) {
      const from = rule.x;
      progress = Math.min(1, progress + dt / page.readSeconds(b));
      page.stepRuler(rule, b, progress, geo, dt);
      assert.ok(rule.x >= from - .01, `${where}: moves back up at ${progress.toFixed(2)}`);
      assert.ok(rule.x <= geo.LH - 5.9, `${where}: runs off the card`);
      arrived ||= Math.abs(rule.x - rule.t) < 1;
      if (!arrived || progress >= 1) continue;
      const row = rowOf(page, b, progress);
      if (rule.lift < .5) assert.ok(rule.x > row.y - 1.5 && rule.x < row.y + row.h + 1.5, `${where}: line at ${rule.x.toFixed(1)}, row ${row.y.toFixed(1)}+${row.h.toFixed(1)}`);
    }
    assert.ok(arrived, where);
    assert.ok(Math.abs(rule.x - (geo.LH - 6)) < .5 && rule.lift === 0, `${where}: ends below the holes`);
  });
});

test('the sweep over holes is even, and every row gets time to be read', () => {
  onEveryCard(({ page, geo, kind, b, dt, where }) => {
    const seconds = page.readSeconds(b);
    const total = b.rows.reduce((t, r) => t + r.weight, 0);
    for (const r of b.rows) assert.ok((seconds * r.weight) / total >= .2, `${where}: a row lasts ${((seconds * r.weight) / total).toFixed(2)}s`);
    if (kind !== 'hours' && kind !== 'phrases') return;
    const rule = newRuler();
    const steady = (b.rows[0].h * b.rows.length) / seconds;
    for (let progress = 0; progress < 1 - dt / seconds;) {
      const from = rule.x;
      progress += dt / seconds;
      page.stepRuler(rule, b, progress, geo, dt);
      const speed = (rule.x - from) / dt;
      if (progress > .3) assert.ok(Math.abs(speed / steady - 1) < .1, `${where}: ${speed.toFixed(0)} units/s instead of ${steady.toFixed(0)}`);
    }
  });
});

test('rows with words: the line waits clear of the text and is lifted while it crosses', () => {
  onEveryCard(({ page, geo, kind, b, dt, where }) => {
    const words = ['clients', 'projects', 'moments'].includes(kind);
    assert.equal(b.rows.every((r) => r.stop != null), words, where);
    if (!words) return;
    b.rows.forEach((r, i) => {
      const holes = b.cells.filter((c) => c.row === i);
      const next = b.rows[i + 1];
      if (kind === 'moments') {
        assert.ok(r.stop > r.y + r.h - 8 && r.stop < r.y + r.h, where); // fitText keeps the words 8 units off the end
      } else {
        assert.ok(r.stop > Math.max(...holes.map((c) => c.y + c.h)), `${where}: line under the holes`);
        if (next) assert.ok(r.stop < next.y + next.h * .5 - 27, `${where}: line above the next name`);
      }
    });
    const rule = newRuler();
    const seconds = page.readSeconds(b);
    let resting = 0;
    let frames = 0;
    for (let progress = dt / seconds; progress < 1; progress += dt / seconds) {
      page.stepRuler(rule, b, progress, geo, dt);
      frames++;
      if (rule.lift < .1) resting++;
      if (rule.lift < .9) assert.ok(Math.abs(rule.x - rowOf(page, b, progress).stop) < 16, `${where}: visible while crossing words`);
    }
    assert.ok(resting / frames > .6, `${where}: at rest ${(resting / frames * 100).toFixed(0)}% of the time`);
  });
});

test('letting go of a row leaves the line where it was', () => {
  onEveryCard(({ page, geo, b, dt, where }) => {
    const rule = newRuler();
    const row = Math.floor(b.rows.length / 2);
    const total = b.rows.reduce((t, r) => t + r.weight, 0);
    const progress = page.startOf(b, row) + (b.rows[row].weight / total) * .998; // what a hand on a row sets
    for (let t = 0; t < 1; t += dt) page.stepRuler(rule, b, progress, geo, dt, { held: true });
    const held = rule.x;
    for (let t = 0; t < 1; t += dt) page.stepRuler(rule, b, progress, geo, dt);
    assert.ok(Math.abs(rule.x - held) < .5, `${where}: jumps ${(rule.x - held).toFixed(1)}`);
    assert.ok(rule.x > b.rows[row].y && rule.x <= b.rows[row].y + b.rows[row].h, where);
  });
});

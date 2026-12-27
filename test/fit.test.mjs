import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { INSIGHT_LIMITS, buildDefaultInsights, findLongInsights, textWidth } from '../src/insights.mjs';
import { buildYearCalendarDates } from '../src/time.mjs';
import { withTmpDir } from './helpers.mjs';
import { loadPage } from './page.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'cli.mjs');
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'src', 'render', 'template.html'), 'utf8');

const SCREENS = [[1440, 900], [1280, 720], [800, 600], [390, 844], [360, 640], [844, 390]];
const SENTENCE = '这一年里你把任务拆得很细，先交代背景再动手，遇到卡点就让它换个思路继续往前走。';
const chars = (n) => Array.from(SENTENCE.repeat(20)).slice(0, n).join('');
const written = (n) => ({
  personaTitle: '晚间多端总调度',
  verdict: chars(n ?? INSIGHT_LIMITS.verdict),
  promptStyleHeadline: chars(INSIGHT_LIMITS.promptStyleHeadline),
  promptStyleNote: chars(n ?? INSIGHT_LIMITS.promptStyleNote),
  moments: [1, 2, 3].map((i) => ({ date: `2026-0${i}-01`, title: '全年最忙的一天', desc: chars(n ?? INSIGHT_LIMITS['moments[].desc']) })),
  nextYearTip: chars(n ?? INSIGHT_LIMITS.nextYearTip),
});

const facts = {
  year: 2026,
  timeZone: 'Asia/Shanghai',
  generatedAt: '2026-12-27T00:00:00.000Z',
  privacySummary: {},
  summary: { totalSessions: 93, totalTokens: 6.5e10, peakHour: 3, avgPromptLength: 92, longestStreak: 31, streakRange: { start: '2026-07-01', end: '2026-07-31' }, busiestDay: { date: '2026-07-02', sessions: 9, tokens: 1e9 }, heaviestTokenDay: { date: '2026-07-03', sessions: 8, tokens: 2e9 } },
  agents: [{ id: 'claude', name: 'Claude Code', color: '#e07b53', model: 'x', sessions: 93, tokens: 1000 }],
  projects: [{ id: 'p1', action: 'public', displayName: 'notes', displayPath: '~/notes', sessions: 93, tokens: 1000, primaryAgent: 'Claude Code' }],
  hourly: Array.from({ length: 24 }, (_, h) => (h === 3 ? 93 : 0)),
  heatmap: buildYearCalendarDates(2026).map((date) => ({ date, total: date.startsWith('2026-07') ? 3 : 0, byAgent: date.startsWith('2026-07') ? { claude: 3 } : {} })),
  topPhrases: [['继续', 333], ['没问题', 68], ['你好', 50], ['hi', 42]].map(([text, count]) => ({ text, count })),
};

// ---------- a stand-in for the browser's text layout; sizes come from the page's own style sheet ----------
const rule = (selector) => {
  const at = TEMPLATE.indexOf(`    ${selector} {`);
  assert.ok(at > 0, `style rule not found: ${selector}`);
  return TEMPLATE.slice(at, TEMPLATE.indexOf('}', at));
};
const SMALL = ':is([data-shape="tall"], [data-shape="low"])';
const unitsOf = (css) => {
  const m = /(?:max\(([\d.]+)px, )?calc\(([\d.]+) \* var\(--u\)/.exec(css.slice(css.search(/font(-size)?:/)));
  return (u, fit = 1) => Math.max(Number(m[1] || 0), Number(m[2]) * u * fit);
};
const SIZE = {
  wide: { note: unitsOf(rule('.note')), tip: unitsOf(rule('.fin .note')), desc: unitsOf(rule('.mitem .mdesc')), tag: 14.5, tagPad: 7, tagGap: 6, cap: 19, lh: 1.75, descLh: 1.55, gap: 8, tipGap: 24, padTop: 14, title: 17, tabs: 13.5, tabsGap: 14 },
  small: { note: unitsOf(rule(`${SMALL} .note`)), tip: unitsOf(rule(`${SMALL} .fin .note`)), desc: unitsOf(rule(`${SMALL} .mitem .mdesc`)), tag: 13, tagPad: 6, tagGap: 4, cap: 17.4, lh: 1.66, descLh: 1.48, gap: 5, tipGap: 13, padTop: 10, title: 14.5, tabs: 12, tabsGap: 8 },
};
const plain = (html) => html.replace(/<[^>]+>/g, '');

class Box {
  constructor({ html = '', width = 0, font = () => 0, lh = 1, extra = 0, children = {}, ...rest }) {
    Object.assign(this, { html, width, font, lh, extra, children, hidden: false, ...rest });
    const props = {};
    const classes = new Set();
    this.props = props;
    this.classes = classes;
    this.style = { setProperty: (k, v) => { props[k] = Number(v); } };
    this.classList = { add: (c) => classes.add(c), remove: (c) => classes.delete(c) };
  }

  get lineHeight() { return this.font() * this.lh; }
  get text() { return plain(this.also?.hidden ? this.html.replace(/<span class="also">.*$/, '') : this.html); }
  get wanted() { return this.text ? Math.ceil((textWidth(this.text) * this.font()) / (this.width - this.font())) : 0; } // a line can end one character early
  get lines() { return this.classes.has('cut') ? Math.min(this.wanted, this.props['--lines']) : this.wanted; }
  get offsetHeight() { return this.lines ? this.lines * this.lineHeight + this.extra : 0; }
  querySelector(sel) { return this.children[sel] ?? null; }
  querySelectorAll(sel) { return [this.children[sel] ?? []].flat(); }
}

/** Builds one card the way the page does and lets the page's own fitText loose on it. */
function fitCard(page, kind) {
  const geo = page.Deck.measure();
  const { u, name } = geo;
  const S = SIZE[name === 'wide' ? 'wide' : 'small'];
  const b = page.CARDS[kind].build(geo);
  const q = page.CARDS[kind].copy(b, geo);
  const txt = new Box({});
  const fit = () => txt.props['--fit'] ?? 1;
  const items = [];

  if (kind === 'finale') {
    const { fin, title } = geo;
    const head = page.setPhrase(page.persona, fin.w * .96, title.h, title.cap, { most: 2, gain: 1.4 });
    const note = new Box({ html: page.freeText('tip'), width: Math.min(fin.w * u, 30 * S.tip(u)), font: () => S.tip(u, fit()), lh: S.lh });
    const heights = () => [name === 'wide' ? 20 * u : 0, head.lines.length * head.size * 1.16 * u, note.offsetHeight + S.tipGap * u, Math.max(11, S.tabs * u) * 1.2 + (10 + S.tabsGap) * u, Math.max(40, 44 * u)];
    const kids = [0, 1, 2, 3, 4].map((i) => ({
      get offsetHeight() { return heights()[i]; },
      get offsetTop() { return fin.h * u - heights().slice(i).reduce((x, y) => x + y, 0); },
    }));
    Object.assign(txt.children, { '.note': note, '.fin': { offsetTop: fin.y * u, children: kids } });
    page.fitText({ txt, b, kind }, geo);
    const top = fin.y + Math.min(...kids.filter((k) => k.offsetHeight).map((k) => k.offsetTop)) / u;
    return { note, items, fit: fit(), room: top - Math.max(...b.cells.map((c) => c.y + c.h)) };
  }

  const at = kind === 'phrases' ? { ...geo.text, ...geo.quote, w: geo.text.w } : geo.text;
  const width = at.w * u;
  const also = q.rest?.includes('class="also"') ? { hidden: false } : null;
  const text = { width, font: () => S.note(u, fit()), lh: S.lh };
  const note = new Box({ html: q.note, ...text, extra: S.gap * u });
  const rest = new Box({ html: q.rest || '', ...text, also });
  const tag = q.tag ? new Box({ html: q.tag, width: width - 20 * u, font: () => Math.max(11.5, S.tag * u), lh: 1.25, extra: S.tagPad * u + 3 }) : null;
  const cap = new Box({ html: q.cap, width, font: () => S.cap * u, lh: 1.45 });
  const say = { offsetTop: at.say * u, get offsetHeight() { return (tag ? tag.offsetHeight + S.tagGap * u : 0) + cap.offsetHeight + note.offsetHeight + rest.offsetHeight; } };
  if (kind === 'moments') {
    for (const row of b.rows) {
      const above = S.padTop * u + Math.max(10, 12.5 * u) * 1.2 + 3 * u + Math.max(12, S.title * u) * 1.35 + 4 * u;
      const desc = new Box({ html: page.freeText(`desc${row.ix}`), width: (geo.R || geo.F).w * u - 4 * u, font: () => S.desc(u), lh: S.descLh });
      desc.classes.add('cut'); // this one always carries a line limit
      desc.offsetTop = above;
      items.push(Object.assign(new Box({ children: { '.mdesc': desc } }), { clientHeight: row.h * u, desc }));
    }
  }
  Object.assign(txt.children, { '.note': note, '.say': say, '.tag': tag, '.also': also, '.mitem': items });
  page.fitText({ txt, b, kind }, geo);
  const limit = name === 'tall' ? Math.min(...b.cells.map((c) => c.y)) : geo.LH;
  return { note, items, also, fit: fit(), room: limit - (say.offsetTop + say.offsetHeight) / u };
}

function onEveryScreen(insights, check) {
  for (const [width, height] of SCREENS) {
    const page = loadPage(facts, insights, { width, height, getComputedStyle: (el) => ({ lineHeight: `${el.lineHeight}px` }) });
    page.persona = insights.personaTitle;
    for (const kind of ['phrases', 'moments', 'finale']) {
      const card = fitCard(page, kind);
      check(card, `${kind} at ${width}x${height}`);
      for (const { clientHeight, desc } of card.items) assert.ok(desc.offsetTop + desc.offsetHeight <= clientHeight, `milestone at ${width}x${height} stays in its band`);
    }
  }
}

test('text of any length stays inside its card and off the holes, on every screen', () => {
  for (const n of [60, 130, 270, 600]) {
    onEveryScreen(written(n), ({ room }, where) => assert.ok(room > 0, `${where}, ${n} characters: ${room.toFixed(1)} units left`));
  }
});

test('text within the published limits is shown whole, and the built-in text is not even shrunk on a desktop', () => {
  const cramped = /800x600|360x640/; // too small for whole sentences: an ellipsis is fine there
  onEveryScreen(written(), ({ note, items }, where) => {
    if (cramped.test(where)) return;
    assert.ok(note.lines >= note.wanted, `${where} cuts a text that respects the limit (${note.lines} of ${note.wanted} lines)`);
    for (const { desc } of items) assert.ok(desc.lines >= desc.wanted, `${where} cuts a milestone that respects the limit (${desc.lines} of ${desc.wanted} lines)`);
  });
  onEveryScreen(buildDefaultInsights(facts), ({ note, fit }, where) => {
    if (!cramped.test(where)) assert.ok(note.lines >= note.wanted, where);
    if (/1440|1280/.test(where)) assert.equal(fit, 1, where);
  });
});

test('collect tells the agent the limits, and render names the texts that break them', async () => {
  assert.equal(textWidth('你好 ab12'), 5);
  assert.deepEqual(findLongInsights(buildDefaultInsights(facts)), []);
  assert.deepEqual(findLongInsights({ moments: [null, { desc: 7 }], verdict: null }), []);

  await withTmpDir((dir) => {
    const run = (args, input) => JSON.parse(execFileSync(process.execPath, [CLI, ...args, '--home', dir], { input, encoding: 'utf8' }));
    const collected = run(['collect', '--year', '2026', '--no-git']);
    assert.deepEqual(collected.brief.insightLimits, INSIGHT_LIMITS);

    const render = (insights) => run(['render', '--insights-stdin'], JSON.stringify(insights));
    assert.equal('warnings' in render(written()), false);

    const long = render({ ...written(), verdict: chars(270), moments: [{ date: 'x', title: 'y', desc: chars(129) }] });
    assert.match(long.warnings[0], /^verdict: 270 characters, the card has room for 80$/);
    assert.match(long.warnings[1], /^moments\[0\]\.desc: 129 characters/);
    assert.ok(long.warnings.at(-1).includes(`--out "${long.out}" --overwrite`));
    assert.match(fs.readFileSync(long.out, 'utf8'), new RegExp(chars(270)), 'the file keeps the full text');

    const demo = run(['demo', '--year', '2026']);
    const { insights } = JSON.parse(/const PAYLOAD = (\{.*\});\n/.exec(fs.readFileSync(demo.out, 'utf8'))[1]);
    assert.deepEqual(findLongInsights(insights), [], 'the demo must follow its own advice');
  });
});

test('the prompts and the skill quote the same limits as the code', () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const [key, limit] of Object.entries(INSIGHT_LIMITS)) {
    const field = key.replace('moments[].', '');
    for (const file of ['prompt/PROMPT.zh-CN.md', 'prompt/PROMPT.quick.zh-CN.md']) assert.ok(read(file).includes(`${field} ≤${limit}字`), `${file}: ${key}`);
    assert.ok(read('skills/agent-report-2026/SKILL.md').includes(`\`${key}\` ${limit}`), `SKILL.md: ${key}`);
  }
  for (const file of ['prompt/PROMPT.short.zh-CN.md', 'prompt/PROMPT.en.md']) assert.match(read(file), /insightLimits/, file);
  for (const file of fs.readdirSync(path.join(ROOT, 'prompt'))) assert.ok(read('README.md').includes(read(`prompt/${file}`).trim()), `README.md must carry ${file} unchanged`);
});

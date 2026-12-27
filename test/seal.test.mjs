import test from 'node:test';
import assert from 'node:assert/strict';
import { buildYearCalendarDates } from '../src/time.mjs';
import { loadPage } from './page.mjs';

const heatmap = buildYearCalendarDates(2026).map((date) => {
  const total = date.startsWith('2026-07') ? 3 : 0;
  return { date, total, byAgent: total ? { claude: total } : {} };
});
const project = (id, action, displayName) => ({
  id, action, displayName, displayPath: `~/${displayName}`, isRedacted: false, sensitive: false,
  sessions: 40, tokens: 1000, costUsd: null, primaryAgent: 'Claude Code',
});
const facts = {
  year: 2026,
  timeZone: 'Asia/Shanghai',
  generatedAt: '2026-12-27T00:00:00.000Z',
  privacySummary: {},
  summary: { totalSessions: 93, peakHour: 3 },
  agents: [{ id: 'claude', name: 'Claude Code', color: '#e07b53', model: 'x', sessions: 93, tokens: 1000 }],
  projects: [project('p1', 'public', 'zeus-core'), project('p2', 'public', 'notes')],
  hourly: Array.from({ length: 24 }, (_, h) => (h === 3 ? 93 : 0)),
  heatmap,
  topPhrases: [
    { text: '看看 zeus-core', count: 50 },
    { text: '再试试', count: 40 },
    { text: '跑zeus-core', count: 20 },
  ],
};
const insights = { personaTitle: '守着 zeus-core 的人', promptStyleNote: '三句话不离 zeus-core。' };

test('the seal switch covers project names inside catchphrases, on the page and in both posters', () => {
  const page = loadPage(facts, insights);
  const quote = () => page.CARDS.phrases.text(null, null, page.SHAPES.wide).replace(/<[^>]+>/g, '');
  const note = () => { const q = page.CARDS.phrases.copy({ unit: 1 }); return q.note + q.rest; };

  // Untaped, the names are there: this proves the recorder sees what the posters print
  assert.match(quote(), /「看看 zeus-core」/);
  assert.match(note(), /跑zeus-core/);
  for (const style of ['panorama', 'card']) assert.match(page.poster(style), /「看看 zeus-core」/, style);

  page.setShareSafe(true);
  assert.equal(quote(), '「看看 ██」');
  assert.doesNotMatch(note(), /zeus/);
  assert.match(note(), /再试试/);
  for (const style of ['panorama', 'card']) {
    const text = page.poster(style);
    assert.doesNotMatch(text, /zeus/, style);
    assert.match(text, /「看看 ██」/, style);
  }

  page.setShareSafe(false);
  assert.match(quote(), /zeus-core/);
});

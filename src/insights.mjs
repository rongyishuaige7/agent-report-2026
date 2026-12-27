/**
 * Deterministic fallback insights generator.
 * Used when rendering without an LLM step, or merged as defaults under Agent-authored insights.json.
 * Never fabricates missing metrics.
 */

/**
 * How long each sentence can be and still fit its card, phones included. Counted in Chinese
 * characters; Latin letters, digits and spaces are half as wide and count as half.
 */
export const INSIGHT_LIMITS = {
  personaTitle: 14,
  verdict: 80,
  promptStyleHeadline: 14,
  promptStyleNote: 40,
  'moments[].title': 18,
  'moments[].desc': 55,
  nextYearTip: 50,
};

export function textWidth(text) {
  let halves = 0;
  for (const ch of String(text ?? '')) halves += ch.codePointAt(0) < 0x2e80 && !/[\u2010-\u2027]/.test(ch) ? 1 : 2;
  return Math.ceil(halves / 2);
}

/** One line per sentence that its card will have to shrink or cut short. */
export function findLongInsights(insights) {
  if (!insights || typeof insights !== 'object') return [];
  const out = [];
  const check = (name, limit, text) => {
    const width = textWidth(text);
    if (width > limit) out.push(`${name}: ${width} characters, the card has room for ${limit}`);
  };
  for (const [key, limit] of Object.entries(INSIGHT_LIMITS)) {
    const [list, field] = key.split('[].');
    if (!field) check(key, limit, insights[key]);
    else if (Array.isArray(insights[list])) insights[list].forEach((item, i) => check(`${list}[${i}].${field}`, limit, item?.[field]));
  }
  return out;
}

export function buildDefaultInsights(facts) {
  const s = facts.summary || {};
  const agents = facts.agents || [];
  const topAgent = agents[0];
  const peakHour = typeof s.peakHour === 'number' ? s.peakHour : null;
  const nightPct = typeof s.nightRatioPct === 'number' ? s.nightRatioPct : 0;

  let personaTitle = '稳健交付的本地工程指挥官';
  if (nightPct >= 30 && agents.length >= 2) {
    personaTitle = '凌晨档多兵种指挥官';
  } else if (nightPct >= 30) {
    personaTitle = '深夜静默重构手';
  } else if (agents.length >= 3) {
    personaTitle = '跨终端多兵种调度者';
  } else if ((s.longestStreak || 0) >= 21) {
    personaTitle = '高连击长期主义开发者';
  }

  const parts = [];
  if (agents.length > 1) {
    parts.push(`全年在 ${agents.length} 个本地 Coding Agent 间协同推进`);
  } else if (topAgent) {
    parts.push(`全年以 ${topAgent.name} 为主力推进研发`);
  }
  if (s.totalSessions != null) {
    parts.push(`共完成 ${s.totalSessions.toLocaleString()} 次会话`);
  }
  if (s.totalTokens != null && s.totalTokens > 0) {
    parts.push(`吞吐 ${(s.totalTokens / 1e6).toFixed(1)}M tokens`);
  }
  const verdict = parts.length
    ? `${parts.join('，')}。${peakHour != null ? `产出高峰集中在 ${String(peakHour).padStart(2, '0')}:00 前后。` : ''}`
    : '本地日志统计已完成，所有敏感信息均按你的规则处理。';

  const fmtTok = (t) => (t >= 1e8 ? `${(t / 1e8).toFixed(2)} 亿` : `${(t / 1e6).toFixed(1)}M`);
  const moments = [];
  if (s.heaviestTokenDay && s.heaviestTokenDay.date && s.heaviestTokenDay.tokens > 0) {
    moments.push({
      date: s.heaviestTokenDay.date,
      title: `单日吞吐 ${fmtTok(s.heaviestTokenDay.tokens)} token`,
      desc: `全年算力最猛的一天${s.heaviestTokenDay.sessions ? `，当天跑了 ${s.heaviestTokenDay.sessions} 次会话` : ''}，集中打出一波高密度算力交付。`,
    });
  }
  if (s.busiestDay && s.busiestDay.date && s.busiestDay.date !== s.heaviestTokenDay?.date) {
    moments.push({
      date: s.busiestDay.date,
      title: `单日最高频 ${s.busiestDay.sessions} 次会话`,
      desc: `当天有 ${s.busiestDay.sessions} 次会话在推进${s.busiestDay.tokens ? `，吞吐 ${fmtTok(s.busiestDay.tokens)} token` : ''}，是全年最密集的多线调度日。`,
    });
  }
  if ((s.longestStreak || 0) >= 3 && s.streakRange) {
    moments.push({
      date: `${s.streakRange.start} 至 ${s.streakRange.end.slice(5)}`,
      title: `连续 ${s.longestStreak} 天不断档`,
      desc: '全年最长的一段连续协作，这些天每天都有会话。',
    });
  }
  if (facts.projects && facts.projects.length > 0) {
    const topP = facts.projects[0];
    moments.push({
      date: `${facts.year} 年度主力`,
      title: `投入最多的工作区`,
      desc: `你在 ${topP.displayName} 上累计推进了 ${topP.sessions} 次会话${topP.primaryAgent ? `，主力搭档是 ${topP.primaryAgent}` : ''}。`,
    });
  }

  return {
    personaTitle,
    verdict,
    promptStyleHeadline: s.avgPromptLength != null
      ? (s.avgPromptLength <= 45 ? '惜字如金，结果导向' : '上下文给足，指令清晰')
      : '节奏稳定，按需协作',
    promptStyleNote: s.avgPromptLength != null
      ? `你的平均单条指令长度为 ${s.avgPromptLength} 字符${topAgent ? `，最常调用 ${topAgent.name}` : ''}。`
      : '所有文本样本均在本地脱敏处理后汇总。',
    moments: moments.slice(0, 3), // as many as the card shows
    nextYearTip: agents.length >= 2
      ? '继续保持按任务复杂度分派不同 Agent 的习惯，把重复检查交给确定性脚本。'
      : '可以把高频项目规范沉淀为本地 Skill，进一步减少重复交代背景的开销。',
  };
}

export function mergeInsights(facts, customInsights) {
  const base = buildDefaultInsights(facts);
  if (!customInsights || typeof customInsights !== 'object') return base;
  const moments = Array.isArray(customInsights.moments) ? customInsights.moments.filter((m) => m && typeof m === 'object') : [];
  return {
    personaTitle: customInsights.personaTitle || base.personaTitle,
    verdict: customInsights.verdict || base.verdict,
    promptStyleHeadline: customInsights.promptStyleHeadline || base.promptStyleHeadline,
    promptStyleNote: customInsights.promptStyleNote || base.promptStyleNote,
    moments: moments.length ? moments : base.moments,
    nextYearTip: customInsights.nextYearTip || base.nextYearTip,
  };
}

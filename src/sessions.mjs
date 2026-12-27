/**
 * Clients keep some work in logs of its own although it belongs to one session: subagents above all.
 * Their tokens and days are real and must be counted, but nobody sat down for an extra session.
 */

const tokensByDay = (s) => s.dailyTokensByDate ?? (s.totalTokens ? { [s.date]: s.totalTokens } : null);

/** Adds the tokens and days of one log to the session it belongs to. Turns and prompts stay as they are. */
export function mergeSession(into, from) {
  const daily = tokensByDay(into);
  const more = tokensByDay(from);
  if (daily || more) {
    into.dailyTokensByDate = { ...daily };
    for (const [date, n] of Object.entries(more || {})) into.dailyTokensByDate[date] = (into.dailyTokensByDate[date] || 0) + n;
  }
  into.activeDates = Array.from(new Set([into, from].flatMap((s) => [s.date, ...(s.activeDates || [])])));
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'totalTokens']) {
    if (from[key] != null) into[key] = (into[key] || 0) + from[key];
  }
  if (from.startedAtMs < into.startedAtMs) {
    into.startedAtMs = from.startedAtMs;
    into.date = from.date;
    into.hour = from.hour;
  }
  into.model ||= from.model;
}

/**
 * Folds subagents into the conversation that started them, however deep they are nested.
 * One whose parent is gone stays, as the only trace of that session, but its prompts were
 * written by an agent and say nothing about the user.
 */
export function foldSubagents(byId, parentOf) {
  const kept = [];
  for (const [id, session] of byId) {
    const seen = new Set([id]);
    let root = id;
    let parent = parentOf.get(id);
    for (; parent && !seen.has(parent); parent = parentOf.get(parent)) {
      seen.add(parent);
      if (byId.has(parent)) root = parent;
    }
    if (parent) root = id; // the records point at each other: better one too many than none
    if (root !== id) {
      mergeSession(byId.get(root), session);
      continue;
    }
    if (parentOf.get(id)) Object.assign(session, { turns: 1, promptSamples: [] });
    kept.push(session);
  }
  return kept;
}

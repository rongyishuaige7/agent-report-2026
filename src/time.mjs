/**
 * Timezone-aware date/hour bucketing helpers.
 * Ensures day boundaries and 24-hour distribution align with the user's chosen IANA timezone.
 */

export function resolveTimeZone(tzOption) {
  if (tzOption) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tzOption }).format(new Date());
      return tzOption;
    } catch {
      // Fallback to system timezone if invalid
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function createTimeBucketer(timeZone) {
  const tz = resolveTimeZone(timeZone);
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  });

  function parseToMs(raw) {
    if (raw == null) return null;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      // Distinguish seconds (10 digits) vs milliseconds (13 digits)
      if (raw > 1e11) return raw;
      if (raw > 1e8) return raw * 1000;
      return null;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (/^\d{10,13}$/.test(trimmed)) {
        const num = Number(trimmed);
        return num > 1e11 ? num : num * 1000;
      }
      const ms = Date.parse(trimmed);
      return Number.isFinite(ms) ? ms : null;
    }
    return null;
  }

  function bucket(raw) {
    const ms = parseToMs(raw);
    if (ms == null) return null;
    const parts = dtf.formatToParts(new Date(ms));
    let year = 0;
    let month = '01';
    let day = '01';
    let hour = 0;
    for (const p of parts) {
      if (p.type === 'year') year = Number(p.value);
      else if (p.type === 'month') month = p.value;
      else if (p.type === 'day') day = p.value;
      else if (p.type === 'hour') hour = Number(p.value) % 24;
    }
    return {
      ms,
      year,
      date: `${year}-${month}-${day}`,
      hour,
    };
  }

  return { timeZone: tz, parseToMs, bucket };
}

/** The longest run of consecutive days, the earliest one if there are several. Dates must be sorted. */
export function findLongestStreak(sortedDates) {
  let best = null;
  let run = null;
  for (const date of sortedDates) {
    const gap = run ? Math.round((Date.parse(date) - Date.parse(run.end)) / 86400000) : 0;
    run = gap === 1 ? { days: run.days + 1, start: run.start, end: date } : { days: 1, start: date, end: date };
    if (!best || run.days > best.days) best = run;
  }
  return best;
}

export function buildYearCalendarDates(year) {
  const dates = [];
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  for (let t = start; t < end; t += 86400000) {
    dates.push(new Date(t).toISOString().slice(0, 10));
  }
  return dates;
}

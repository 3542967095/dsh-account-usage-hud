/**
 * DeepSeek peak / valley (高峰 / 空闲) billing periods.
 *
 * The clock is always Beijing time (UTC+8, no daylight saving). Weekdays
 * 09:00–12:00 and 14:00–18:00 are peak unless the whole day is a statutory
 * holiday; weekends and holidays are valley all day. Adjusted working
 * weekends remain weekends for DeepSeek's rule and therefore stay valley.
 *
 * Holiday dates come from the State Council notices:
 *   2026: https://www.gov.cn/zhengce/content/202511/content_7047090.htm
 *   2027: https://www.gov.cn/gongbao/2026/issue_13106/202611/content_7086651.html
 * Update HOLIDAYS when the next year's notice is published.
 */

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** All official days off that fall on a weekday (weekend dates are harmlessly included too). */
export const HOLIDAYS = new Set([
  // 2026
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
  '2026-10-06', '2026-10-07',
  // 2027
  '2027-01-01', '2027-01-02', '2027-01-03',
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
  '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
  '2027-04-03', '2027-04-04', '2027-04-05',
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
  '2027-06-09',
  '2027-09-15',
  '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
  '2027-10-06', '2027-10-07',
])

/** Years for which a State Council holiday table is bundled. */
export const HOLIDAY_YEARS = Object.freeze([2026, 2027])

/** Beijing wall-clock components for an epoch-millisecond timestamp. */
export function beijingParts(ts) {
  const d = new Date((ts == null ? Date.now() : ts) + BEIJING_OFFSET_MS)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
    weekday: d.getUTCDay(),
  }
}

/** YYYY-MM-DD in Beijing time. */
export function beijingDayKey(ts) {
  const p = beijingParts(ts)
  const pad = value => String(value).padStart(2, '0')
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`
}

/** Epoch milliseconds of 00:00 Beijing time on the date containing ts. */
function beijingDayStart(ts) {
  const p = beijingParts(ts)
  return Date.UTC(p.year, p.month - 1, p.day) - BEIJING_OFFSET_MS
}

/** Whether DeepSeek bills this instant at the peak rate. */
export function isPeakAt(ts) {
  const p = beijingParts(ts)
  if (p.weekday === 0 || p.weekday === 6) return false
  if (HOLIDAYS.has(beijingDayKey(ts))) return false
  return (p.hour >= 9 && p.hour < 12) || (p.hour >= 14 && p.hour < 18)
}

/** Billing period name used in projection data. */
export function periodAt(ts) {
  return isPeakAt(ts) ? 'peak' : 'valley'
}

/**
 * First instant after ts at which the billing period changes.
 * Scans enough days to bridge the longest statutory holiday.
 */
export function nextTransition(ts) {
  const now = ts == null ? Date.now() : ts
  const start = beijingDayStart(now)
  for (let day = 0; day <= 20; day += 1) {
    for (const hour of [9, 12, 14, 18]) {
      const candidate = start + day * DAY_MS + hour * HOUR_MS
      if (candidate <= now) continue
      if (isPeakAt(candidate) !== isPeakAt(candidate - 1)) return candidate
    }
  }
  // The bundled calendar cannot produce a valley stretch this long, but keep
  // a deterministic fallback rather than making the UI wait forever.
  return start + 21 * DAY_MS + 9 * HOUR_MS
}

/** Everything the sidebar needs for its current peak/valley display. */
export function periodInfo(ts) {
  const now = ts == null ? Date.now() : ts
  const peak = isPeakAt(now)
  const nextAt = nextTransition(now)
  return {
    peak,
    nextAt,
    nextPeak: isPeakAt(nextAt),
    now,
  }
}

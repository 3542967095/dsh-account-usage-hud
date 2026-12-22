/**
 * Pure token accounting and pricing helpers for the account-usage-hud
 * projection. Kept free of Zod and Cordis so the rules can be unit tested.
 */

/** Number of per-call rows retained in projection state; also the maximum setting value. */
export const MAX_STORED_ROWS = 20

/**
 * DeepSeek's published CNY prices in yuan per million tokens.
 * Verified 2026-12-22:
 * https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
 *
 * hit = cached input, miss = uncached input, out = completion.
 * Valley is half of peak. cacheWriteTokens has no separate published rate;
 * it is priced with the uncached-input (cache miss) rate, which also covers
 * a provider reporting cache_creation_input_tokens for the Messages API.
 */
export const PRICE_TABLE = Object.freeze({
  flash: Object.freeze({
    label: 'deepseek-flash',
    hit: Object.freeze({ valley: 0.02, peak: 0.04 }),
    miss: Object.freeze({ valley: 1, peak: 2 }),
    out: Object.freeze({ valley: 4, peak: 8 }),
  }),
  pro: Object.freeze({
    label: 'deepseek-v4-pro',
    hit: Object.freeze({ valley: 0.15, peak: 0.30 }),
    miss: Object.freeze({ valley: 4.5, peak: 9.0 }),
    out: Object.freeze({ valley: 13.5, peak: 27.0 }),
  }),
})

/** The two billing periods. */
export const PERIODS = Object.freeze(['valley', 'peak'])

/** Round a tiny currency amount to eight decimals to avoid float noise in cached state. */
export function round8(value) {
  return Math.round(value * 1e8) / 1e8
}

/** Price tier for a model identifier, or null when no verified price exists. */
export function resolveTier(model) {
  const name = String(model || '').trim().toLowerCase()
  if (!name.includes('deepseek')) return null
  if (name.includes('flash')) return 'flash'
  if (name.includes('pro') || name.includes('reasoner') || /(?:^|[-_/])r1(?:$|[-_/])/.test(name)) return 'pro'
  return null
}

/** Providers whose prices are the published DeepSeek CNY rates. */
export function isOfficialProvider(provider) {
  return provider === 'deepseek-account' || provider === 'deepseek-official'
}

/** Empty four-bucket token vector. */
export function emptyBuckets() {
  return {
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
}

/** Total tokens represented by the four disjoint buckets. */
export function tokenTotal(buckets) {
  return buckets.uncachedInputTokens + buckets.outputTokens
    + buckets.cacheReadTokens + buckets.cacheWriteTokens
}

/** Add two bucket vectors, returning a new plain object. */
export function addBuckets(left, right) {
  return {
    uncachedInputTokens: left.uncachedInputTokens + right.uncachedInputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
  }
}

/** Subtract an already-accounted attempt's buckets; callers only subtract what was added. */
export function subtractBuckets(left, right) {
  return {
    uncachedInputTokens: left.uncachedInputTokens - right.uncachedInputTokens,
    outputTokens: left.outputTokens - right.outputTokens,
    cacheReadTokens: left.cacheReadTokens - right.cacheReadTokens,
    cacheWriteTokens: left.cacheWriteTokens - right.cacheWriteTokens,
  }
}

/**
 * Estimated CNY cost of one call.
 * @returns {{tier: 'flash'|'pro', amount: number}|{tier: null, amount: null}}
 */
export function costOf(model, period, buckets, provider = 'deepseek-account') {
  if (!isOfficialProvider(provider)) return { tier: null, amount: null }
  const tier = resolveTier(model)
  if (tier === null) return { tier: null, amount: null }
  const price = PRICE_TABLE[tier]
  const slot = period === 'peak' ? 'peak' : 'valley'
  const amount = (
    buckets.cacheReadTokens * price.hit[slot]
    + (buckets.uncachedInputTokens + buckets.cacheWriteTokens) * price.miss[slot]
    + buckets.outputTokens * price.out[slot]
  ) / 1_000_000
  return { tier, amount: round8(amount) }
}

/**
 * Validate and normalize a provider TokenUsage object. Returns null when the
 * required counts are not non-negative safe integers. Missing optional cache
 * buckets are zero; the four returned buckets are always disjoint.
 */
export function normalizeUsage(usage) {
  if (usage === null || typeof usage !== 'object' || Array.isArray(usage)) return null
  const count = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  if (!count(usage.inputTokens) || !count(usage.outputTokens)) return null
  const read = usage.cacheReadTokens === undefined ? 0 : usage.cacheReadTokens
  const write = usage.cacheWriteTokens === undefined ? 0 : usage.cacheWriteTokens
  if (!count(read) || !count(write)) return null
  return {
    uncachedInputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: read,
    cacheWriteTokens: write,
  }
}

/** Locate the last durable usage sample embedded in an assistant attempt stream. */
export function usageFromStream(stream) {
  if (!Array.isArray(stream)) return null
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record?.chunk?.type === 'usage' && record.chunk.usage !== undefined) {
      return normalizeUsage(record.chunk.usage)
    }
  }
  return null
}

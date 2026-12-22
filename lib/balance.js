/**
 * Official DeepSeek account balance access for the Host half.
 *
 * Uses DSH's signed-in deepseekAccount service (方案一), never an API key.
 * The service has no cache of its own, so this module adds a short response
 * cache, in-flight request coalescing, manual-refresh throttling and a bounded
 * timeout. Only sanitized wallet strings reach the browser.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Read our package version for DSH's account client metadata. */
export function packageVersion() {
  try {
    return JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function round8(value) {
  return Math.round(value * 1e8) / 1e8
}

function amount(value) {
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) && number >= 0 ? number : 0
}

function walletSum(wallets, currency) {
  if (!Array.isArray(wallets)) return 0
  let total = 0
  for (const wallet of wallets) {
    if (wallet === null || typeof wallet !== 'object') continue
    if (String(wallet.currency || '').toUpperCase() !== currency) continue
    total += amount(wallet.balance)
  }
  return round8(total)
}

/**
 * Convert deepseekAccount.getBalance's result into a small safe wire payload.
 * Never turns unavailable data into a zero balance.
 */
export function normalizeAccountBalance(result) {
  if (result === null || result === undefined) {
    return { ok: false, code: 'not-signed-in' }
  }
  if (typeof result !== 'object') return { ok: false, code: 'balance-invalid' }
  if (result.status === 'failed') return { ok: false, code: 'balance-failed' }
  if (result.status !== 'ready' || !Array.isArray(result.value)) {
    return { ok: false, code: 'balance-invalid' }
  }
  const bonusWallets = Array.isArray(result.bonusWallets) ? result.bonusWallets : []
  const currencies = []
  for (const wallet of [...result.value, ...bonusWallets]) {
    const currency = String(wallet?.currency || '').toUpperCase()
    if (currency && !currencies.includes(currency)) currencies.push(currency)
  }
  const currency = currencies.includes('CNY') ? 'CNY' : (currencies[0] || 'CNY')
  const topUp = walletSum(result.value, currency)
  const bonus = walletSum(bonusWallets, currency)
  return {
    ok: true,
    balance: {
      currency,
      total: String(round8(topUp + bonus)),
      topUp: String(topUp),
      bonus: String(bonus),
    },
  }
}

const DEFAULT_MAX_AGE = 60_000
const DEFAULT_MIN_INTERVAL = 5_000
const DEFAULT_TIMEOUT = 15_000

/**
 * Create the balance reader used by the Host route.
 * @param {{getAccount: () => any, now?: () => number, version?: string, timeoutMs?: number, minIntervalMs?: number}} options
 */
export function createBalanceReader(options) {
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL
  const version = options.version ?? packageVersion()
  let cache = null
  let inflight = null
  let lastAttempt = 0

  async function fetchOfficial() {
    let account
    try {
      account = options.getAccount()
    } catch {
      account = undefined
    }
    if (!account || typeof account.getBalance !== 'function') {
      return { ok: false, code: 'account-service-unavailable' }
    }
    const metadata = {
      version,
      locale: 'zh',
      timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    }
    let timer
    try {
      const call = Promise.resolve().then(() => account.getBalance(metadata))
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve({ __hudTimeout: true }), timeoutMs)
      })
      const result = await Promise.race([call, timeout])
      if (result && result.__hudTimeout === true) return { ok: false, code: 'balance-timeout' }
      return normalizeAccountBalance(result)
    } catch {
      return { ok: false, code: 'balance-error' }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  async function refresh() {
    lastAttempt = now()
    const outcome = await fetchOfficial()
    const fetchedAt = now()
    if (outcome.ok) cache = { payload: outcome, fetchedAt }
    return { ...outcome, fetchedAt }
  }

  /**
   * Read cached data when it is young enough, otherwise query the official
   * service. Multiple callers share one in-flight request.
   * @param {{force?: boolean, maxAgeMs?: number}} [request]
   */
  async function read(request = {}) {
    const force = request.force === true
    const requestedAge = Number(request.maxAgeMs)
    const maxAge = Number.isFinite(requestedAge) && requestedAge >= 0
      ? Math.min(Math.max(requestedAge, 1_000), 3_600_000)
      : DEFAULT_MAX_AGE
    const stamp = now()
    if (!force && cache !== null && stamp - cache.fetchedAt < maxAge) {
      return { ...cache.payload, fetchedAt: cache.fetchedAt, cached: true }
    }
    if (inflight !== null) return inflight
    if (force && lastAttempt > 0 && stamp - lastAttempt < minIntervalMs) {
      if (cache !== null) {
        return { ...cache.payload, fetchedAt: cache.fetchedAt, cached: true, throttled: true }
      }
      return { ok: false, code: 'refresh-throttled', fetchedAt: lastAttempt }
    }
    inflight = refresh().finally(() => { inflight = null })
    return inflight
  }

  return { read }
}

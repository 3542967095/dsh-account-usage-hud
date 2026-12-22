import assert from 'node:assert/strict'
import {
  HOLIDAYS, beijingDayKey, beijingParts, isPeakAt, nextTransition, periodAt, periodInfo,
} from './lib/periods.js'
import {
  PRICE_TABLE, costOf, isOfficialProvider, normalizeUsage, resolveTier, round8, tokenTotal, usageFromStream,
} from './lib/ledger.js'

const at = (iso) => Date.parse(iso)

// Clock boundaries in Beijing time (UTC+8).
assert.equal(isPeakAt(at('2026-12-22T08:59:59+08:00')), false)
assert.equal(isPeakAt(at('2026-12-22T09:00:00+08:00')), true)
assert.equal(isPeakAt(at('2026-12-22T11:59:59.999+08:00')), true)
assert.equal(isPeakAt(at('2026-12-22T12:00:00+08:00')), false)
assert.equal(isPeakAt(at('2026-12-22T13:59:59+08:00')), false)
assert.equal(isPeakAt(at('2026-12-22T14:00:00+08:00')), true)
assert.equal(isPeakAt(at('2026-12-22T17:59:59.999+08:00')), true)
assert.equal(isPeakAt(at('2026-12-22T18:00:00+08:00')), false)
assert.equal(isPeakAt(at('2026-12-22T19:00:00+08:00')), false)
assert.equal(periodAt(at('2026-12-22T19:00:00+08:00')), 'valley')
assert.equal(periodAt(at('2026-12-22T10:00:00+08:00')), 'peak')

// Weekends are valley even on an adjusted working weekend.
assert.equal(isPeakAt(at('2026-12-26T10:00:00+08:00')), false)
assert.equal(isPeakAt(at('2026-12-27T10:00:00+08:00')), false)
assert.equal(HOLIDAYS.has('2026-10-10'), false, 'adjusted working Saturday is not a holiday')
assert.equal(isPeakAt(at('2026-10-10T10:00:00+08:00')), false, 'Saturday still uses the weekend rule')

// Weekday statutory holidays are valley all day.
assert.equal(isPeakAt(at('2026-10-02T10:00:00+08:00')), false)
assert.equal(isPeakAt(at('2026-02-23T10:00:00+08:00')), false)
assert.equal(isPeakAt(at('2027-06-09T10:00:00+08:00')), false)
assert.equal(isPeakAt(at('2027-09-15T16:00:00+08:00')), false)
assert.equal(isPeakAt(at('2027-10-07T10:00:00+08:00')), false)

// Next switch handles lunch break, weekend and a whole holiday stretch.
assert.equal(nextTransition(at('2026-12-22T19:00:00+08:00')), at('2026-12-23T09:00:00+08:00'))
assert.equal(nextTransition(at('2026-12-22T10:00:00+08:00')), at('2026-12-22T12:00:00+08:00'))
assert.equal(nextTransition(at('2026-12-22T12:30:00+08:00')), at('2026-12-22T14:00:00+08:00'))
assert.equal(nextTransition(at('2026-12-25T18:00:00+08:00')), at('2026-12-28T09:00:00+08:00'))
assert.equal(nextTransition(at('2026-09-30T18:00:00+08:00')), at('2026-10-08T09:00:00+08:00'))
assert.equal(nextTransition(at('2027-02-04T18:00:00+08:00')), at('2027-02-15T09:00:00+08:00'))
const sample = periodInfo(at('2026-12-22T19:00:00+08:00'))
assert.deepEqual([sample.peak, sample.nextPeak, sample.nextAt],
  [false, true, at('2026-12-23T09:00:00+08:00')])
assert.equal(beijingDayKey(at('2026-12-22T23:30:00+08:00')), '2026-12-22')
assert.equal(beijingDayKey(at('2026-12-22T16:30:00Z')), '2026-12-23')
assert.equal(beijingParts(at('2026-12-22T19:00:00+08:00')).weekday, 2)

// Published CNY rates: yuan per million tokens.
assert.deepEqual(PRICE_TABLE.flash.hit, { valley: 0.02, peak: 0.04 })
assert.deepEqual(PRICE_TABLE.flash.miss, { valley: 1, peak: 2 })
assert.deepEqual(PRICE_TABLE.flash.out, { valley: 4, peak: 8 })
assert.deepEqual(PRICE_TABLE.pro.hit, { valley: 0.15, peak: 0.30 })
assert.deepEqual(PRICE_TABLE.pro.miss, { valley: 4.5, peak: 9.0 })
assert.deepEqual(PRICE_TABLE.pro.out, { valley: 13.5, peak: 27.0 })
assert.equal(resolveTier('deepseek-flash'), 'flash')
assert.equal(resolveTier('deepseek-v4-flash-vision-exp'), 'flash')
assert.equal(resolveTier('deepseek-v4-pro'), 'pro')
assert.equal(resolveTier('deepseek-reasoner'), 'pro')
assert.equal(resolveTier('gpt-5'), null)
assert.equal(resolveTier('deepseek-unknown'), null)

const millionHit = { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 }
const millionMiss = { uncachedInputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
const millionOut = { uncachedInputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 }
assert.equal(costOf('deepseek-flash', 'valley', millionHit).amount, 0.02)
assert.equal(costOf('deepseek-flash', 'peak', millionHit).amount, 0.04)
assert.equal(costOf('deepseek-flash', 'valley', millionMiss).amount, 1)
assert.equal(costOf('deepseek-flash', 'peak', millionMiss).amount, 2)
assert.equal(costOf('deepseek-flash', 'valley', millionOut).amount, 4)
assert.equal(costOf('deepseek-flash', 'peak', millionOut).amount, 8)
assert.equal(costOf('deepseek-v4-pro', 'valley', millionMiss).amount, 4.5)
assert.equal(costOf('deepseek-v4-pro', 'peak', millionOut).amount, 27)
assert.equal(costOf('deepseek-v4-pro', 'valley', millionHit).amount, 0.15)
assert.equal(costOf('deepseek-unknown', 'valley', millionHit).amount, null)
assert.equal(isOfficialProvider('deepseek-account'), true)
assert.equal(isOfficialProvider('deepseek-official'), true)
assert.equal(isOfficialProvider('some-proxy'), false)
assert.equal(costOf('deepseek-flash', 'valley', millionHit, 'deepseek-official').amount, 0.02)
assert.equal(costOf('deepseek-flash', 'valley', millionHit, 'some-proxy').amount, null, 'third-party rates are not assumed official')
// There is no separately published cache-write price; it is charged as uncached input.
assert.equal(costOf('deepseek-flash', 'valley', { ...millionHit, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 }).amount, 1)
const mixed = costOf('deepseek-flash', 'valley', {
  uncachedInputTokens: 52_100, outputTokens: 8_100, cacheReadTokens: 68_200, cacheWriteTokens: 0,
})
assert.equal(mixed.amount, 0.085864)
assert.equal(tokenTotal({ uncachedInputTokens: 52_100, outputTokens: 8_100, cacheReadTokens: 68_200, cacheWriteTokens: 0 }), 128_400)
assert.equal(round8(0.1 + 0.2), 0.3)

assert.deepEqual(normalizeUsage({ inputTokens: 10, outputTokens: 20 }), {
  uncachedInputTokens: 10, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0,
})
assert.equal(normalizeUsage({ inputTokens: -1, outputTokens: 2 }), null)
assert.equal(normalizeUsage({ inputTokens: 1.5, outputTokens: 2 }), null)
assert.equal(normalizeUsage({ inputTokens: 1, outputTokens: 2, cacheReadTokens: -1 }), null)
assert.deepEqual(usageFromStream([
  { chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } } },
  { type: 'text-chunks', texts: ['ignored'] },
  { chunk: { type: 'usage', usage: { inputTokens: 3, outputTokens: 4, cacheReadTokens: 5 } } },
  { chunk: { type: 'finish', reason: { kind: 'stop' } } },
]), { uncachedInputTokens: 3, outputTokens: 4, cacheReadTokens: 5, cacheWriteTokens: 0 })
assert.equal(usageFromStream([{ chunk: { type: 'usage', usage: { inputTokens: -1, outputTokens: 0 } } }]), null)

console.log('test-core: ok')

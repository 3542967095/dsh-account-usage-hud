import assert from 'node:assert/strict'
import {
  accountUsageProjection, applyAccountUsage, initialState, viewAccountUsage,
} from './lib/projection.js'

const at = iso => Date.parse(iso)
const usage = (input, output, read = 0, write = 0) => ({
  inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write,
})
const message = (turn, step, time, model, sample, provider = 'deepseek-account') => ({
  type: 'assistant/message',
  time,
  data: {
    turn, step,
    message: { source: { provider, model } },
    usage: sample,
    stream: [],
  },
})
const attempt = (turn, step, time, sample) => ({
  type: 'assistant/attempt',
  time,
  data: {
    turn, step,
    stream: [{ type: 'chunk', time, chunk: { type: 'usage', usage: sample } }],
  },
})

let state = initialState()
assert.equal(applyAccountUsage(state, { type: 'tool/call', time: 1, data: {} }), state, 'unrelated returns same reference')
state = applyAccountUsage(state, {
  type: 'request/header', time: at('2026-12-22T09:50:00+08:00'),
  data: { header: { config: { provider: 'deepseek-account', model: 'deepseek-flash' } } },
})
assert.deepEqual(state.route, { provider: 'deepseek-account', model: 'deepseek-flash' })

// Peak then valley are separate rows; the newest is first in the view.
state = applyAccountUsage(state, message(1, 1, at('2026-12-22T10:00:00+08:00'), 'deepseek-flash', usage(1_000_000, 0)))
state = applyAccountUsage(state, message(1, 2, at('2026-12-22T19:00:00+08:00'), 'deepseek-flash', usage(0, 1_000_000)))
let view = viewAccountUsage(state)
assert.equal(view.totalTokens, 2_000_000)
assert.equal(view.totalCost, 6)
assert.equal(view.rows.length, 2)
assert.deepEqual(view.rows.map(row => [row.period, row.cost]),
  [['valley', 4], ['peak', 2]], 'newest first, each row carries only its own estimate')
assert.equal(view.rows[0].outputTokens, 1_000_000)
assert.equal(view.rows[1].uncachedInputTokens, 1_000_000)

// A failed attempt with usage is billable; retry-started opens another slot and
// the following success adds rather than replaces the prior attempt.
state = applyAccountUsage(state, attempt(2, 1, at('2026-12-22T19:10:00+08:00'), usage(1_000_000, 0)))
view = viewAccountUsage(state)
assert.equal(view.totalCost, 7)
assert.deepEqual(view.rows.map(row => row.period).slice(0, 2), ['valley', 'valley'])
state = applyAccountUsage(state, { type: 'llm/retry-started', time: at('2026-12-22T19:10:01+08:00'), data: { turn: 2, step: 1, retry: 1 } })
assert.equal(state.last, null)
state = applyAccountUsage(state, message(2, 1, at('2026-12-22T19:10:05+08:00'), 'deepseek-flash', usage(0, 1_000_000)))
view = viewAccountUsage(state)
assert.equal(view.totalCost, 11)
assert.equal(view.rows.length, 4)
assert.equal(view.rows.filter(row => row.period === 'peak').length, 1)
assert.equal(view.rows.filter(row => row.period === 'valley').length, 3)

// Replacing the same in-flight attempt's sample must replace, not double count.
state = applyAccountUsage(state, attempt(3, 1, at('2026-12-22T19:20:00+08:00'), usage(1_000_000, 0)))
state = applyAccountUsage(state, message(3, 1, at('2026-12-22T19:20:01+08:00'), 'deepseek-flash', usage(0, 1_000_000)))
view = viewAccountUsage(state)
assert.equal(view.totalCost, 15, '1 + 4 replaced by 4')
assert.equal(view.rows.length, 5)
assert.equal(state.totals.uncachedInputTokens, 2_000_000)

// Model switch: request header updates the route used by the next call.
state = applyAccountUsage(state, {
  type: 'request/header', time: at('2026-12-22T10:05:00+08:00'),
  data: { header: { config: { provider: 'deepseek-account', model: 'deepseek-v4-pro' } } },
})
state = applyAccountUsage(state, message(4, 1, at('2026-12-22T10:06:00+08:00'), 'deepseek-v4-pro', usage(0, 0, 1_000_000)))
view = viewAccountUsage(state)
assert.equal(view.totalCost, 15.3, 'pro peak cache-hit costs 0.30')
assert.equal(view.rows[0].period, 'peak')
assert.equal(view.rows[0].model, 'deepseek-v4-pro')

// Retained rows are bounded; whole-conversation totals keep counting beyond the bound.
for (let turn = 5; turn < 30; turn += 1) {
  state = applyAccountUsage(state, message(turn, 1, at('2026-12-22T19:30:00+08:00'), 'deepseek-flash', usage(1000, 0)))
}
view = viewAccountUsage(state)
assert.equal(view.rows.length, 20)
assert.equal(state.entries.length, 20)
assert.equal(view.rows[0].id > view.rows[19].id, true)
assert.equal(view.totalTokens, 6_000_000 + 25_000)
assert.equal(view.totalCost, 15.325)

// Persisted-cache preconditions: plain JSON accepted by both schemas.
const serialized = JSON.parse(JSON.stringify(state))
assert.doesNotThrow(() => accountUsageProjection.stateSchema.parse(serialized))
const parsedView = accountUsageProjection.wire.viewSchema.parse(view)
assert.deepEqual(parsedView, JSON.parse(JSON.stringify(view)))
assert.equal(applyAccountUsage(state, { type: 'assistant/message', time: 1, data: { stream: [] } }), state)
assert.equal(viewAccountUsage(state), viewAccountUsage(state), 'same state keeps the view reference')

// Unknown models still contribute tokens, but never pretend to have a price.
let unknown = initialState()
unknown = applyAccountUsage(unknown, {
  type: 'assistant/message', time: at('2026-12-22T19:40:00+08:00'),
  data: { turn: 1, step: 1, message: { source: { provider: 'other', model: 'other-model' } }, usage: usage(100, 50), stream: [] },
})
const unknownView = viewAccountUsage(unknown)
assert.equal(unknownView.totalTokens, 150)
assert.equal(unknownView.hasUnknownPricing, true)
assert.equal(unknownView.totalCost, null)
assert.equal(unknownView.rows[0].cost, null)
assert.doesNotThrow(() => accountUsageProjection.wire.viewSchema.parse(unknownView))

assert.equal(accountUsageProjection.key, 'accountUsageHud')
assert.equal(accountUsageProjection.wire.summary, false)
assert.equal(accountUsageProjection.stateVersion, 1)
console.log('test-projection: ok')

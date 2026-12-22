import assert from 'node:assert/strict'
import { createBalanceReader, normalizeAccountBalance } from './lib/balance.js'

const ready = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '10.00' }],
  bonusWallets: [{ currency: 'CNY', balance: '2.34' }],
}
assert.deepEqual(normalizeAccountBalance(ready), {
  ok: true,
  balance: { currency: 'CNY', total: '12.34', topUp: '10', bonus: '2.34' },
})
assert.deepEqual(normalizeAccountBalance({ status: 'ready', value: [], bonusWallets: [] }),
  { ok: true, balance: { currency: 'CNY', total: '0', topUp: '0', bonus: '0' } })
assert.equal(normalizeAccountBalance(null).ok, false)
assert.equal(normalizeAccountBalance(null).code, 'not-signed-in')
assert.equal(normalizeAccountBalance({ status: 'failed' }).code, 'balance-failed')
assert.equal(normalizeAccountBalance({ status: 'unexpected' }).code, 'balance-invalid')

let clock = 1_000_000
let calls = 0
let response = ready
const account = {
  async getBalance(metadata) {
    calls += 1
    assert.equal(metadata.version, '0.2.2')
    assert.equal(typeof metadata.timezoneOffsetSeconds, 'number')
    return response
  },
}
const reader = createBalanceReader({ getAccount: () => account, now: () => clock, version: '0.2.2' })
let result = await reader.read({ maxAgeMs: 60_000 })
assert.equal(result.ok, true)
assert.equal(result.balance.total, '12.34')
assert.equal(calls, 1)
result = await reader.read({ maxAgeMs: 60_000 })
assert.equal(result.cached, true)
assert.equal(calls, 1, 'fresh cache avoids another official request')
clock += 60_001
result = await reader.read({ maxAgeMs: 60_000 })
assert.equal(calls, 2, 'expired cache refreshes')

// Two simultaneous readers share one in-flight account query.
let release
let gate = new Promise(resolve => { release = resolve })
const original = account.getBalance
account.getBalance = async () => { await gate; return original() }
clock += 61_000
const first = reader.read({ maxAgeMs: 1000 })
const second = reader.read({ maxAgeMs: 1000 })
release()
const both = await Promise.all([first, second])
assert.deepEqual(both[0], both[1])
assert.equal(calls, 3, 'coalesced: two concurrent reads caused one account request')
account.getBalance = original

// Manual refresh is throttled for five seconds and can reuse the last good value.
result = await reader.read({ force: true, maxAgeMs: 60_000 })
assert.equal(result.throttled, true)
assert.equal(result.balance.total, '12.34')
clock += 5_001
result = await reader.read({ force: true })
assert.equal(result.throttled, undefined)
assert.equal(calls, 4)

// Signed out never turns into a zero balance.
response = null
clock += 61_000
result = await reader.read({ maxAgeMs: 1000 })
assert.equal(result.ok, false)
assert.equal(result.code, 'not-signed-in')

// Failure outcome and missing service are explicit failures.
response = { status: 'failed' }
clock += 6_000
result = await reader.read({ force: true })
assert.equal(result.code, 'balance-failed')
const noService = createBalanceReader({ getAccount: () => undefined, version: '0.2.2' })
assert.equal((await noService.read()).code, 'account-service-unavailable')

// A hung account call times out cleanly instead of blocking the popover forever.
const hung = createBalanceReader({
  getAccount: () => ({ getBalance: () => new Promise(() => {}) }),
  timeoutMs: 12,
  version: '0.2.2',
})
const timed = await hung.read()
assert.equal(timed.ok, false)
assert.equal(timed.code, 'balance-timeout')

// Throwing account service is caught.
const broken = createBalanceReader({
  getAccount: () => ({ getBalance: async () => { throw new Error('network') } }),
  version: '0.2.2',
})
assert.equal((await broken.read()).code, 'balance-error')

console.log('test-balance: ok')

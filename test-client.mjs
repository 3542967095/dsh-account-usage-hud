import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

// The browser file is a classic script for window.__ModuleLoader__. Load it in
// a VM with tiny React stubs and expose its private pure helpers for testing.
const source = await readFile(new URL('./lib/client.js', import.meta.url), 'utf8')
const marker = "return { inject: ['slots'], apply }"
assert.equal(source.split(marker).length, 2, 'client return marker is unique')
const instrumented = source.replace(marker,
  "return { inject: ['slots'], apply, __test: { formatUpdatedAt, formatNextSwitch, normalizeSettings, isPeakAt, nextTransition } }")
let definition
const sandbox = {
  window: {
    __ModuleLoader__: { load(value) { definition = value } },
  },
}
vm.runInNewContext(instrumented, sandbox, { filename: 'account-usage-hud/client.js' })
assert.equal(definition.id, 'dsh-plugin-account-usage-hud')
const exported = definition.factory(name => {
  if (name === 'react') return {}
  if (name === 'react-dom') return { createPortal() {} }
  throw new Error(`unexpected browser module: ${name}`)
})
const t = exported.__test

const at = iso => Date.parse(iso)
const now = at('2026-12-22T20:30:00+08:00')
assert.equal(t.formatUpdatedAt(at('2026-12-22T20:05:19+08:00'), now), '2026-12-22 20:05:19')
assert.equal(t.formatUpdatedAt(at('2026-12-22T00:00:00+08:00'), now), '2026-12-22 00:00:00')
assert.equal(t.formatUpdatedAt(at('2026-12-21T23:59:59+08:00'), now), '2026-12-21 23:59:59 (1天前)')
assert.equal(t.formatUpdatedAt(at('2026-12-19T09:00:00+08:00'), now), '2026-12-19 09:00:00 (3天前)')
assert.equal(t.formatUpdatedAt(at('2026-12-22T16:30:00Z'), now), '2026-12-23 00:30:00')
assert.equal(t.formatUpdatedAt(0, now), '—')
assert.equal(t.formatNextSwitch(at('2026-12-23T09:00:00+08:00'), now), '明天 09:00')
assert.equal(t.formatNextSwitch(at('2026-12-22T21:00:00+08:00'), now), '今天 21:00')
assert.equal(t.formatNextSwitch(at('2026-12-28T09:00:00+08:00'), now), '12月28日 09:00')
assert.equal(t.formatNextSwitch(at('2026-12-23T09:00:00+08:00'), now).includes('（'), false)

const defaults = t.normalizeSettings({})
assert.equal(defaults.backgroundMode, 'default')
assert.equal(defaults.refreshSeconds, 60)
assert.equal(defaults.keepRows, 5)
assert.equal(defaults.pauseWhenHidden, true)
assert.equal(t.normalizeSettings({ backgroundMode: 'dark' }).backgroundMode, 'dark')
assert.equal(t.normalizeSettings({ backgroundMode: 'light' }).backgroundMode, 'light')
assert.equal(t.normalizeSettings({ backgroundMode: 'purple' }).backgroundMode, 'default')
assert.equal(t.normalizeSettings({ keepRows: 99 }).keepRows, 5)
assert.equal(t.normalizeSettings({ refreshSeconds: 75, customRefreshSeconds: 75 }).refreshSeconds, 75)
assert.equal(t.normalizeSettings({ customRefreshSeconds: 14 }).customRefreshSeconds, 300)
assert.equal(t.normalizeSettings({ keepRows: 20 }).keepRows, 20)

// The browser copy of the holiday boundary logic must remain consistent.
assert.equal(t.isPeakAt(at('2026-12-22T10:00:00+08:00')), true)
assert.equal(t.isPeakAt(at('2026-10-02T10:00:00+08:00')), false)
assert.equal(t.isPeakAt(at('2027-06-09T10:00:00+08:00')), false)
assert.equal(t.nextTransition(at('2026-12-22T19:00:00+08:00')), at('2026-12-23T09:00:00+08:00'))
assert.equal(t.nextTransition(at('2026-09-30T18:00:00+08:00')), at('2026-10-08T09:00:00+08:00'))

// Styling contract for the new surface controls and retitled row.
assert.match(source, /order: -20/)
assert.match(source, /data-hud-bg/)
assert.match(source, /\.hud-popover\[data-hud-bg="dark"\]/)
assert.match(source, /\.hud-popover\[data-hud-bg="light"\]/)
assert.match(source, /background: var\(--dsw-alias-bg-layer-2, #2c2c2e\)/)
assert.match(source, /下次切换 · 北京时间/)
assert.match(source, /onClick: onBack \}, '返回'/)
assert.match(source, /onClick: onClose \}, '关闭'/)
assert.match(source, /SettingsPanel, \{ origin: 'balance'/)
assert.match(source, /SettingsPanel, \{ origin: 'usage'/)
assert.match(source, /origin === 'balance' \? \[h\('div', \{ className: 'hud-divider' \}\),/)
assert.match(source, /origin === 'usage' \? \[h\('div', \{ className: 'hud-divider' \}\),/)
assert.equal(source.includes('（北京时间）'), false)
assert.equal(source.includes('formatClock'), false)

// Only clickable controls receive frames; display rows stay plain.
const cssRule = (name) => {
  const match = source.match(new RegExp(`\\.${name} \\{([^}]*)\\}`))
  assert.ok(match, `missing CSS rule .${name}`)
  return match[1]
}
assert.match(cssRule('hud-btn'), /border: 1px solid var\(--hud-choice-line/)
assert.match(cssRule('hud-choice'), /border: 1px solid var\(--hud-choice-line/)
assert.match(cssRule('hud-input'), /border: 1px solid var\(--hud-choice-line/)
for (const row of ['hud-kv', 'hud-token-row', 'hud-est-row', 'hud-setting-row']) {
  assert.equal(cssRule(row).includes('border'), false, `.${row} must remain unframed`)
  assert.equal(cssRule(row).includes('background'), false, `.${row} must remain transparent`)
}

// Settings header: [恢复默认] --2x gap-- [返回] --1x gap-- [关闭], no bottom actions.
const settingsSource = source.slice(
  source.indexOf('function SettingsPanel('),
  source.indexOf('/* --------------------------- sidebar component'),
)
assert.ok(settingsSource.length > 1000)
assert.equal(settingsSource.includes("'完成'"), false)
assert.equal(source.includes('hud-settings-footer'), false)
assert.ok(settingsSource.includes("h('div', { className: 'hud-title' }, '设置')"))
const resetAt = settingsSource.indexOf("onClick: restore }, '恢复默认'")
const backAt = settingsSource.indexOf("onClick: onBack }, '返回'")
const closeAt = settingsSource.indexOf("onClick: onClose }, '关闭'")
assert.ok(resetAt > 0 && resetAt < backAt && backAt < closeAt, 'top action order must be 恢复默认 → 返回 → 关闭')
assert.ok(settingsSource.indexOf("hud-settings-actions") < resetAt)
assert.ok(settingsSource.indexOf("hud-settings-nav") > resetAt && settingsSource.indexOf("hud-settings-nav") < backAt)
const px = (name) => Number(cssRule(name).match(/gap:\s*([\d.]+)px/)[1])
assert.equal(px('hud-settings-actions'), 16)
assert.equal(px('hud-settings-nav'), 8)
assert.equal(px('hud-settings-actions'), px('hud-settings-nav') * 2)

console.log('test-client: ok')

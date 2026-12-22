/**
 * Browser half of account-usage-hud.
 *
 * UI:
 *   - sidebar.footer.action (after session-delete's 回收站): balance on the
 *     left, 梁文峰 / 梁文谷 on the right — only 峰 / 谷 is coloured and bold;
 *   - conversation.session.header.utilities: this conversation's tokens and
 *     estimated cost. All details open by click only; the only hover help is
 *     the circled question mark beside 估算明细 and beside 保留条数.
 */
window.__ModuleLoader__.load({
  id: 'dsh-plugin-account-usage-hud',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useLayoutEffect } = React

    const API = '/api/account-usage-hud'
    const PROJECTION_KEY = 'accountUsageHud'
    const SETTINGS_KEY = 'account-usage-hud:settings:v1'
    const STYLE_ID = 'dsh-plugin-account-usage-hud/styles'
    const MAX_ROWS = 20
    const REFRESH_PRESETS = [30, 60, 120]
    const BACKGROUND_MODES = [['default', '默认'], ['dark', '深色'], ['light', '浅色']]
    const DEFAULT_SETTINGS = Object.freeze({
      refreshSeconds: 60,
      customRefreshSeconds: 300,
      pauseWhenHidden: true,
      keepRows: 5,
      backgroundMode: 'default',
    })

    // The projection classifies historical calls with the same Beijing holiday
    // table as lib/periods.js. Kept here because the client factory is a single
    // browser module loaded from window.__ModuleLoader__.
    const HOLIDAYS = new Set([
      '2026-01-01', '2026-01-02', '2026-01-03',
      '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
      '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
      '2026-04-04', '2026-04-05', '2026-04-06',
      '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
      '2026-06-19', '2026-06-20', '2026-06-21',
      '2026-09-25', '2026-09-26', '2026-09-27',
      '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
      '2026-10-06', '2026-10-07',
      '2027-01-01', '2027-01-02', '2027-01-03',
      '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
      '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
      '2027-04-03', '2027-04-04', '2027-04-05',
      '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
      '2027-06-09', '2027-09-15',
      '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04', '2027-10-05',
      '2027-10-06', '2027-10-07',
    ])
    const BEIJING_OFFSET = 8 * 60 * 60 * 1000
    const HOUR = 60 * 60 * 1000
    const DAY = 24 * HOUR

    function beijingParts(ts) {
      const d = new Date(ts + BEIJING_OFFSET)
      return {
        year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
        hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), weekday: d.getUTCDay(),
      }
    }
    const pad2 = value => String(value).padStart(2, '0')
    function beijingKey(ts) {
      const p = beijingParts(ts)
      return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`
    }
    function isPeakAt(ts) {
      const p = beijingParts(ts)
      if (p.weekday === 0 || p.weekday === 6 || HOLIDAYS.has(beijingKey(ts))) return false
      return (p.hour >= 9 && p.hour < 12) || (p.hour >= 14 && p.hour < 18)
    }
    function nextTransition(ts) {
      const p = beijingParts(ts)
      const start = Date.UTC(p.year, p.month - 1, p.day) - BEIJING_OFFSET
      for (let day = 0; day <= 20; day += 1) {
        for (const hour of [9, 12, 14, 18]) {
          const candidate = start + day * DAY + hour * HOUR
          if (candidate <= ts) continue
          if (isPeakAt(candidate) !== isPeakAt(candidate - 1)) return candidate
        }
      }
      return start + 21 * DAY + 9 * HOUR
    }
    function usePeriodInfo() {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        let timer
        const schedule = () => {
          const current = Date.now()
          setNow(current)
          const delay = Math.max(1000, Math.min(nextTransition(current) - current + 100, 60 * 60 * 1000))
          timer = setTimeout(schedule, delay)
        }
        schedule()
        return () => clearTimeout(timer)
      }, [])
      const peak = isPeakAt(now)
      const nextAt = nextTransition(now)
      return { now, peak, nextAt, nextPeak: isPeakAt(nextAt) }
    }

    /* ----------------------------- formatting ----------------------------- */
    function formatTokens(value) {
      if (!Number.isFinite(value) || value < 0) return '—'
      if (value < 1000) return String(Math.round(value))
      if (value < 1_000_000) return `${(value / 1000).toFixed(1)}K`
      return `${(value / 1_000_000).toFixed(2)}M`
    }
    function formatMoney4(value) {
      return Number.isFinite(value) ? `¥${value.toFixed(4)}` : '费用未知'
    }
    function formatCostShort(value) {
      if (!Number.isFinite(value)) return '费用未知'
      if (value === 0) return '约 ¥0.00'
      if (value < 0.01) return `约 ¥${value.toFixed(4)}`
      return `约 ¥${value.toFixed(2)}`
    }
    function currencySymbol(currency) {
      if (currency === 'CNY') return '¥'
      if (currency === 'USD') return '$'
      return `${currency || ''} `
    }
    function formatBalance(value, currency) {
      const n = Number(value)
      if (!Number.isFinite(n)) return '—'
      const symbol = currencySymbol(currency)
      if (n > 0 && n < 0.01) return `<${symbol}0.01`
      return `${symbol}${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    }
    function formatUpdatedAt(ts, now) {
      if (!Number.isFinite(ts) || ts <= 0) return '—'
      const a = beijingParts(ts)
      const b = beijingParts(now == null ? Date.now() : now)
      const date = `${a.year}-${pad2(a.month)}-${pad2(a.day)}`
      const time = `${pad2(a.hour)}:${pad2(a.minute)}:${pad2(a.second)}`
      const dayA = Date.UTC(a.year, a.month - 1, a.day)
      const dayB = Date.UTC(b.year, b.month - 1, b.day)
      const daysAgo = Math.round((dayB - dayA) / DAY)
      return `${date} ${time}${daysAgo > 0 ? ` (${daysAgo}天前)` : ''}`
    }
    function formatNextSwitch(ts, now) {
      const a = beijingParts(ts)
      const b = beijingParts(now)
      const dayA = Date.UTC(a.year, a.month - 1, a.day)
      const dayB = Date.UTC(b.year, b.month - 1, b.day)
      const diff = Math.round((dayA - dayB) / DAY)
      const day = diff === 0 ? '今天' : diff === 1 ? '明天' : `${a.month}月${a.day}日`
      return `${day} ${pad2(a.hour)}:${pad2(a.minute)}`
    }
    function formatRowTime(ts, now) {
      const a = beijingParts(ts)
      const same = beijingKey(ts) === beijingKey(now)
      return `${same ? '' : `${a.month}月${a.day}日 `}${pad2(a.hour)}:${pad2(a.minute)}:${pad2(a.second)}`
    }

    /* ------------------------------ settings ------------------------------ */
    function normalizeSettings(input) {
      const source = input !== null && typeof input === 'object' ? input : {}
      const integer = (value, min, max) =>
        typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      const customRefreshSeconds = integer(source.customRefreshSeconds, 15, 3600)
        ? source.customRefreshSeconds : DEFAULT_SETTINGS.customRefreshSeconds
      let refreshSeconds = DEFAULT_SETTINGS.refreshSeconds
      if (REFRESH_PRESETS.includes(source.refreshSeconds) || integer(source.refreshSeconds, 15, 3600)) {
        refreshSeconds = source.refreshSeconds
      }
      const keepRows = integer(source.keepRows, 1, MAX_ROWS) ? source.keepRows : DEFAULT_SETTINGS.keepRows
      return {
        refreshSeconds,
        customRefreshSeconds,
        pauseWhenHidden: typeof source.pauseWhenHidden === 'boolean'
          ? source.pauseWhenHidden : DEFAULT_SETTINGS.pauseWhenHidden,
        keepRows,
        backgroundMode: ['default', 'dark', 'light'].includes(source.backgroundMode)
          ? source.backgroundMode : DEFAULT_SETTINGS.backgroundMode,
      }
    }
    function loadSettings() {
      try {
        const raw = window.localStorage.getItem(SETTINGS_KEY)
        return normalizeSettings(raw === null ? {} : JSON.parse(raw))
      } catch {
        return { ...DEFAULT_SETTINGS }
      }
    }
    let currentSettings = loadSettings()
    const settingsListeners = new Set()
    function updateSettings(patch) {
      currentSettings = normalizeSettings({ ...currentSettings, ...patch })
      try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(currentSettings)) } catch {}
      for (const listener of [...settingsListeners]) listener()
    }
    function useSettings() {
      const [value, setValue] = useState(currentSettings)
      useEffect(() => {
        const listener = () => setValue(currentSettings)
        settingsListeners.add(listener)
        listener()
        return () => { settingsListeners.delete(listener) }
      }, [])
      return value
    }

    /* ------------------------------- balance ------------------------------ */
    function balanceErrorText(code) {
      switch (code) {
        case 'not-signed-in': return '未登录 DeepSeek 或登录已失效'
        case 'account-service-unavailable': return '当前未启用 DeepSeek 账号服务'
        case 'refresh-throttled': return '刷新太频繁，请稍后再试'
        case 'balance-timeout': return '查询超时，请稍后重试'
        default: return '余额查询失败，请稍后重试'
      }
    }
    function useBalance(refreshSeconds, pauseWhenHidden) {
      const [state, setState] = useState({ data: null, fetchedAt: 0, error: null, loading: true })
      const inflight = useRef(false)
      const failures = useRef(0)
      const nextRetryAt = useRef(0)
      const load = useCallback(async (force) => {
        if (inflight.current) return
        if (!force && Date.now() < nextRetryAt.current) return
        inflight.current = true
        setState(previous => ({ ...previous, loading: true }))
        try {
          const query = `maxAgeMs=${Math.max(1000, Math.round(refreshSeconds * 1000))}${force ? '&refresh=1' : ''}`
          const response = await fetch(`${API}/balance?${query}`, { method: 'GET', cache: 'no-store' })
          let payload
          try { payload = await response.json() } catch { payload = undefined }
          if (response.ok && payload?.ok === true && payload.balance) {
            failures.current = 0
            nextRetryAt.current = 0
            setState({
              data: payload.balance,
              fetchedAt: Number(payload.fetchedAt) || Date.now(),
              error: null,
              loading: false,
            })
          } else {
            failures.current += 1
            nextRetryAt.current = Date.now() + Math.min(300_000, 30_000 * 2 ** Math.min(failures.current - 1, 4))
            setState(previous => ({
              ...previous,
              loading: false,
              error: balanceErrorText(payload?.code),
              fetchedAt: previous.fetchedAt || (Number(payload?.fetchedAt) || 0),
            }))
          }
        } catch {
          failures.current += 1
          nextRetryAt.current = Date.now() + Math.min(300_000, 30_000 * 2 ** Math.min(failures.current - 1, 4))
          setState(previous => ({ ...previous, loading: false, error: balanceErrorText('network') }))
        } finally {
          inflight.current = false
        }
      }, [refreshSeconds])

      useEffect(() => {
        failures.current = 0
        nextRetryAt.current = 0
        void load(false)
        const interval = setInterval(() => {
          if (pauseWhenHidden && document.visibilityState !== 'visible') return
          void load(false)
        }, Math.max(15, refreshSeconds) * 1000)
        const onVisibility = () => { if (document.visibilityState === 'visible') void load(false) }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          clearInterval(interval)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [load, pauseWhenHidden, refreshSeconds])

      const refresh = useCallback(() => {
        nextRetryAt.current = 0
        return load(true)
      }, [load])
      return { ...state, refresh }
    }

    /* ---------------------------- shared UI bits -------------------------- */
    const CSS = `
      /* The shipped footer.action list is a horizontal flex row. Adding our
         row makes that list vertical so 回收站 stays above the balance row. */
      :has(> [data-slot="sidebar.footer.action"] .hud-sidebar-row) { flex-direction: column; }
      .hud-sidebar-row {
        position: relative; display: flex; align-items: center; justify-content: space-between;
        gap: 8px; flex: none; width: 100%; min-height: 36px; margin: 0; padding: 7px 8px;
        box-sizing: border-box; border: 0; border-radius: var(--dsw-radius-md, 8px);
        background: transparent; color: var(--dsw-alias-label-primary, #e6e6e6);
        font: inherit; font-size: 14px; line-height: 22px; text-align: left; cursor: pointer;
      }
      .hud-sidebar-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
      .hud-sidebar-row:focus-visible, .hud-usage-trigger:focus-visible, .hud-btn:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe); outline-offset: -2px;
      }
      .hud-sidebar-balance { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
      .hud-period { flex: none; white-space: nowrap; color: var(--dsw-alias-label-primary, #e6e6e6); font-weight: 400; }
      .hud-period-char--peak { color: var(--dsw-alias-state-error-primary, #e5484d); font-weight: 700; }
      .hud-period-char--valley { color: var(--dsw-alias-state-success-primary, #1f9d72); font-weight: 700; }
      .hud-usage-trigger {
        display: inline-flex; align-items: center; flex: none; height: 28px; padding: 0 8px;
        border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary, #aaa);
        font: inherit; font-size: 12px; line-height: 18px; white-space: nowrap; font-variant-numeric: tabular-nums; cursor: pointer;
      }
      .hud-usage-trigger:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); color: var(--dsw-alias-label-primary, #eee); }
      .hud-popover {
        box-sizing: border-box; background: var(--dsw-alias-bg-layer-2, #2c2c2e);
        color: var(--dsw-alias-label-primary, #e6e6e6); border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3));
        border-radius: 12px; box-shadow: 0 10px 36px rgba(0,0,0,.28); padding: 14px 16px 12px;
        font-family: inherit; font-size: 13px; line-height: 20px; font-weight: 400; text-align: left;
        --hud-choice-line: color-mix(in srgb, var(--dsw-alias-label-secondary, #aaa) 62%, transparent);
        --hud-control-fill: color-mix(in srgb, var(--dsw-alias-label-primary, #fff) 4%, transparent);
      }
      /* Explicit dark/light use DSH's raised secondary-surface (menu) palette.
         "default" adds no overrides at all, so every alias follows the active
         DSH theme. Overriding the alias variables locally also themes nested
         tooltips, inputs and buttons without affecting the rest of DSH. */
      .hud-popover[data-hud-bg="dark"] {
        color-scheme: dark;
        --dsw-alias-bg-base: rgb(21,21,23);
        --dsw-alias-bg-layer-1: rgb(35,35,36);
        --dsw-alias-bg-layer-2: rgb(44,44,46);
        --dsw-alias-label-primary: rgb(249,250,251);
        --dsw-alias-label-secondary: rgb(207,211,214);
        --dsw-alias-border-l1: rgba(255,255,255,.08);
        --dsw-alias-border-l2: rgba(255,255,255,.14);
        --dsw-alias-brand-primary: rgb(249,250,251);
        --dsw-alias-state-error-primary: rgb(242,90,90);
        --dsw-alias-state-success-primary: rgb(34,197,94);
        --dsw-alias-interactive-bg-hover: rgba(255,255,255,.08);
        --dsw-alias-link: rgb(122,170,255);
      }
      .hud-popover[data-hud-bg="light"] {
        color-scheme: light;
        --dsw-alias-bg-base: rgb(255,255,255);
        --dsw-alias-bg-layer-1: rgb(255,255,255);
        --dsw-alias-bg-layer-2: rgb(255,255,255);
        --dsw-alias-label-primary: rgb(15,17,21);
        --dsw-alias-label-secondary: rgb(97,102,107);
        --dsw-alias-border-l1: rgba(0,0,0,.07);
        --dsw-alias-border-l2: rgba(0,0,0,.14);
        --dsw-alias-brand-primary: rgb(15,17,21);
        --dsw-alias-state-error-primary: rgb(236,19,19);
        --dsw-alias-state-success-primary: rgb(34,197,94);
        --dsw-alias-interactive-bg-hover: rgba(38,49,72,.06);
        --dsw-alias-link: rgb(65,118,230);
        box-shadow: 0 10px 36px rgba(0,0,0,.2);
      }
      .hud-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 8px; }
      .hud-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 600; }
      .hud-head-actions { display: flex; align-items: center; gap: 4px; flex: none; }
      .hud-btn {
        display: inline-flex; align-items: center; justify-content: center; height: 27px; padding: 0 8px;
        box-sizing: border-box; border: 1px solid var(--hud-choice-line, rgba(127,127,127,.5));
        border-radius: 7px; background: var(--hud-control-fill, transparent); color: var(--dsw-alias-brand-primary, #6f9bff);
        font: inherit; font-size: 12px; line-height: 18px; white-space: nowrap; cursor: pointer;
      }
      .hud-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.14)); }
      .hud-btn:disabled { color: var(--dsw-alias-label-secondary, #888); opacity: .7; cursor: default; }
      .hud-kv { display: flex; align-items: baseline; justify-content: space-between; gap: 20px; padding: 4px 0; }
      .hud-kv-label { color: var(--dsw-alias-label-secondary, #aaa); white-space: nowrap; }
      .hud-kv-value { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .hud-divider { height: 1px; margin: 10px 0; background: var(--dsw-alias-border-l1, rgba(127,127,127,.24)); }
      .hud-section-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0 0 6px; font-weight: 600; }
      .hud-section-head-left { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
      .hud-total { color: var(--dsw-alias-label-secondary, #bbb); font-weight: 400; white-space: nowrap; font-variant-numeric: tabular-nums; font-size: 12px; }
      .hud-token-row { display: flex; justify-content: space-between; gap: 16px; padding: 3px 0; color: var(--dsw-alias-label-secondary, #bbb); font-size: 12px; }
      .hud-token-value { color: var(--dsw-alias-label-primary, #e6e6e6); font-variant-numeric: tabular-nums; white-space: nowrap; }
      .hud-est-row { display: grid; grid-template-columns: 74px minmax(92px, 1fr) 142px 68px; align-items: center; column-gap: 10px; padding: 4px 0; font-size: 12px; font-variant-numeric: tabular-nums; }
      .hud-est-head { color: var(--dsw-alias-label-secondary, #aaa); font-size: 11px; }
      .hud-est-model { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .hud-est-cost { text-align: right; white-space: nowrap; }
      .hud-empty { padding: 8px 0 4px; color: var(--dsw-alias-label-secondary, #999); font-size: 12px; }
      .hud-note { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24)); color: var(--dsw-alias-label-secondary, #aaa); font-size: 11px; line-height: 17px; }
      .hud-error { margin-top: 8px; color: var(--dsw-alias-state-error-primary, #e5484d); font-size: 12px; line-height: 18px; }
      .hud-refreshing { color: var(--dsw-alias-label-secondary, #aaa); font-size: 11px; }
      .hud-settings-section { padding-top: 10px; }
      .hud-settings-label { margin-bottom: 7px; font-weight: 600; color: var(--dsw-alias-label-primary, #eee); }
      .hud-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 5px 0; }
      .hud-setting-name { color: var(--dsw-alias-label-primary, #e6e6e6); white-space: nowrap; }
      .hud-choice-group { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: 4px; }
      .hud-choice {
        height: 26px; padding: 0 7px; box-sizing: border-box; border: 1px solid var(--hud-choice-line, rgba(127,127,127,.5));
        border-radius: 6px; background: var(--hud-control-fill, transparent); color: var(--dsw-alias-label-secondary, #bbb);
        font: inherit; font-size: 11px; line-height: 23px; white-space: nowrap; cursor: pointer;
      }
      .hud-choice:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.12)); }
      .hud-choice[aria-pressed="true"] { color: var(--dsw-alias-label-primary, #fff); border-color: var(--dsw-alias-brand-primary, #4d6bfe); background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 16%, transparent); }
      .hud-input { width: 64px; height: 26px; box-sizing: border-box; padding: 0 6px; border: 1px solid var(--hud-choice-line, rgba(127,127,127,.5)); border-radius: 6px; background: var(--hud-control-fill, transparent); color: var(--dsw-alias-label-primary, #eee); font: inherit; font-size: 12px; text-align: right; color-scheme: inherit; }
      .hud-range { color: var(--dsw-alias-label-secondary, #999); font-size: 11px; white-space: nowrap; }
      .hud-help { position: relative; display: inline-flex; align-items: center; justify-content: center; flex: none; width: 15px; height: 15px; box-sizing: border-box; border: 1px solid var(--dsw-alias-label-secondary, #999); border-radius: 50%; color: var(--dsw-alias-label-secondary, #999); font-size: 10px; line-height: 1; font-weight: 600; cursor: help; user-select: none; }
      .hud-help:hover, .hud-help:focus-visible { color: var(--dsw-alias-label-primary, #eee); border-color: var(--dsw-alias-label-primary, #eee); outline: none; }
      .hud-tooltip { display: none; position: absolute; left: -4px; top: calc(100% + 8px); z-index: 5; box-sizing: border-box; width: max-content; max-width: 280px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.35)); background: var(--dsw-alias-bg-layer-1, #303030); color: var(--dsw-alias-label-primary, #eee); font-size: 12px; line-height: 18px; font-weight: 400; text-align: left; white-space: normal; box-shadow: 0 6px 22px rgba(0,0,0,.25); pointer-events: none; }
      .hud-help:hover .hud-tooltip, .hud-help:focus-visible .hud-tooltip { display: block; }
      .hud-tooltip--nowrap { max-width: none; white-space: nowrap; }
      .hud-settings-footer { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
      .hud-settings-footer .hud-btn[data-primary="true"] { background: var(--dsw-alias-label-primary, #e6e6e6); color: var(--dsw-alias-bg-base, #171717); font-weight: 600; }
      .hud-settings-footer .hud-btn[data-primary="true"]:hover { opacity: .86; }
    `

    function PeriodName({ period }) {
      return h(
        'span',
        { className: 'hud-period-name' },
        '梁文',
        h('span', { className: period === 'peak' ? 'hud-period-char--peak' : 'hud-period-char--valley' },
          period === 'peak' ? '峰' : '谷'),
      )
    }

    function HelpIcon({ text, nowrap, label }) {
      const className = nowrap ? 'hud-help' : 'hud-help'
      return h(
        'span',
        { className, tabIndex: 0, role: 'img', 'aria-label': label || text },
        '?',
        h('span', { className: nowrap ? 'hud-tooltip hud-tooltip--nowrap' : 'hud-tooltip', role: 'tooltip' }, text),
      )
    }

    function FloatingPanel({ anchorRef, side, align, width, panelRef, label, children }) {
      const [position, setPosition] = useState(null)
      const settings = useSettings()
      const update = useCallback(() => {
        const anchor = anchorRef.current
        const panel = panelRef.current
        if (!anchor) return
        const rect = anchor.getBoundingClientRect()
        const pw = panel?.offsetWidth || width
        const ph = panel?.offsetHeight || 0
        const vw = window.innerWidth
        const vh = window.innerHeight
        const margin = 8
        let left = align === 'right' ? rect.right - pw : rect.left
        left = Math.max(margin, Math.min(left, vw - pw - margin))
        let top = side === 'above' ? rect.top - ph - 8 : rect.bottom + 8
        if (ph > 0) {
          if (top < margin) top = rect.bottom + 8
          if (top + ph > vh - margin) top = Math.max(margin, rect.top - ph - 8)
        }
        setPosition(previous => {
          if (previous && previous.left === left && previous.top === top) return previous
          return { left, top }
        })
      }, [anchorRef, panelRef, side, align, width])
      useLayoutEffect(() => { update() })
      useEffect(() => {
        const raf = requestAnimationFrame(update)
        window.addEventListener('resize', update)
        window.addEventListener('scroll', update, true)
        return () => {
          cancelAnimationFrame(raf)
          window.removeEventListener('resize', update)
          window.removeEventListener('scroll', update, true)
        }
      }, [update])
      return createPortal(
        h('div', {
          ref: panelRef,
          className: 'hud-popover',
          role: 'dialog',
          'aria-label': label,
          'data-hud-bg': settings.backgroundMode,
          style: {
            position: 'fixed',
            left: position ? position.left : -9999,
            top: position ? position.top : -9999,
            width,
            maxWidth: 'calc(100vw - 16px)',
            zIndex: 10000,
            visibility: position ? 'visible' : 'hidden',
          },
        }, children),
        document.body,
      )
    }

    function useDismiss(open, close, triggerRef, panelRef) {
      useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return
          close()
        }
        const onKeyDown = (event) => { if (event.key === 'Escape') close() }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, [open, close, triggerRef, panelRef])
    }

    /* ------------------------------- settings ----------------------------- */
    function SettingsPanel({ origin, onBack, onClose }) {
      const settings = useSettings()
      const [customText, setCustomText] = useState(String(settings.customRefreshSeconds))
      useEffect(() => { setCustomText(String(settings.customRefreshSeconds)) }, [settings.customRefreshSeconds])
      const isCustom = !REFRESH_PRESETS.includes(settings.refreshSeconds)
      const choose = (seconds) => updateSettings({ refreshSeconds: seconds })
      const customChanged = (raw) => {
        setCustomText(raw)
        if (!/^\d{1,4}$/.test(raw)) return
        const seconds = Number(raw)
        if (seconds >= 15 && seconds <= 3600) updateSettings({ refreshSeconds: seconds, customRefreshSeconds: seconds })
      }
      const restore = () => {
        if (origin === 'usage') {
          updateSettings({
            backgroundMode: DEFAULT_SETTINGS.backgroundMode,
            keepRows: DEFAULT_SETTINGS.keepRows,
          })
        } else {
          updateSettings({
            backgroundMode: DEFAULT_SETTINGS.backgroundMode,
            refreshSeconds: DEFAULT_SETTINGS.refreshSeconds,
            customRefreshSeconds: DEFAULT_SETTINGS.customRefreshSeconds,
            pauseWhenHidden: DEFAULT_SETTINGS.pauseWhenHidden,
          })
          setCustomText(String(DEFAULT_SETTINGS.customRefreshSeconds))
        }
      }
      const helpText = '新记录排在最上面，每个对话分别计算。只影响明细列表，不影响整个对话的 tokens 和估算总金额。'
      return h(
        React.Fragment,
        null,
        h('div', { className: 'hud-head' },
          h('div', { className: 'hud-title' }, '设置'),
          h('div', { className: 'hud-head-actions' },
            h('button', { type: 'button', className: 'hud-btn', onClick: onBack }, '返回'),
            h('button', { type: 'button', className: 'hud-btn', onClick: onClose }, '关闭'),
          ),
        ),
        h('div', { className: 'hud-divider' }),
        h('div', { className: 'hud-settings-section' },
          h('div', { className: 'hud-setting-row' },
            h('span', { className: 'hud-setting-name' }, '背景颜色'),
            h('div', { className: 'hud-choice-group' },
              ...BACKGROUND_MODES.map(([value, label]) => h('button', {
                key: value, type: 'button', className: 'hud-choice',
                'aria-pressed': settings.backgroundMode === value,
                onClick: () => updateSettings({ backgroundMode: value }),
              }, label)),
            ),
          ),
        ),
        ...(origin === 'balance' ? [h('div', { className: 'hud-divider' }),
        h('div', { className: 'hud-settings-section' },
          h('div', { className: 'hud-settings-label' }, '余额'),
          h('div', { className: 'hud-setting-row' },
            h('span', { className: 'hud-setting-name' }, '自动刷新间隔'),
            h('div', { className: 'hud-choice-group' },
              ...REFRESH_PRESETS.map(seconds => h('button', {
                key: seconds, type: 'button', className: 'hud-choice', 'aria-pressed': settings.refreshSeconds === seconds,
                onClick: () => choose(seconds),
              }, `${seconds} 秒`)),
              h('button', {
                type: 'button', className: 'hud-choice', 'aria-pressed': isCustom,
                onClick: () => choose(isCustom ? settings.refreshSeconds : settings.customRefreshSeconds),
              }, '自定义'),
            ),
          ),
          isCustom ? h('div', { className: 'hud-setting-row' },
            h('span', { className: 'hud-setting-name' }, '自定义间隔'),
            h('div', { className: 'hud-choice-group' },
              h('input', {
                className: 'hud-input', type: 'number', min: 15, max: 3600, step: 1, inputMode: 'numeric',
                value: customText, 'aria-label': '自定义刷新间隔（秒）',
                onChange: event => customChanged(event.target.value),
                onBlur: () => {
                  if (!(Number(customText) >= 15 && Number(customText) <= 3600 && /^\d+$/.test(customText))) {
                    setCustomText(String(settings.customRefreshSeconds))
                  }
                },
              }),
              h('span', null, '秒'),
              h('span', { className: 'hud-range' }, '（15–3600 秒）'),
            ),
          ) : null,
          h('div', { className: 'hud-setting-row' },
            h('span', { className: 'hud-setting-name' }, '窗口隐藏时暂停'),
            h('button', {
              type: 'button', className: 'hud-choice', 'aria-pressed': settings.pauseWhenHidden,
              onClick: () => updateSettings({ pauseWhenHidden: !settings.pauseWhenHidden }),
            }, settings.pauseWhenHidden ? '开' : '关'),
          ),
        )] : []),
        ...(origin === 'usage' ? [h('div', { className: 'hud-divider' }),
        h('div', { className: 'hud-settings-section' },
          h('div', { className: 'hud-settings-label' }, '本对话估算明细'),
          h('div', { className: 'hud-setting-row' },
            h('span', { className: 'hud-setting-name', style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
              '保留条数',
              h(HelpIcon, { text: helpText, label: helpText }),
            ),
            h('div', { className: 'hud-choice-group' },
              h('button', {
                type: 'button', className: 'hud-choice', 'aria-label': '减少保留条数',
                disabled: settings.keepRows <= 1,
                onClick: () => updateSettings({ keepRows: Math.max(1, settings.keepRows - 1) }),
              }, '−'),
              h('span', { 'aria-live': 'polite', style: { minWidth: '38px', textAlign: 'center' } }, `${settings.keepRows} 条`),
              h('button', {
                type: 'button', className: 'hud-choice', 'aria-label': '增加保留条数',
                disabled: settings.keepRows >= MAX_ROWS,
                onClick: () => updateSettings({ keepRows: Math.min(MAX_ROWS, settings.keepRows + 1) }),
              }, '+'),
              h('span', { className: 'hud-range' }, `（1–${MAX_ROWS}，默认 5）`),
            ),
          ),
        )] : []),
        h('div', { className: 'hud-settings-footer' },
          h('button', { type: 'button', className: 'hud-btn', onClick: restore }, '恢复默认'),
          h('button', { type: 'button', className: 'hud-btn', 'data-primary': 'true', onClick: onClose }, '完成'),
        ),
      )
    }

    /* --------------------------- sidebar component ------------------------ */
    function BalanceDetails({ info, balance, onRefresh, onOpenSettings }) {
      const data = balance.data
      const currency = data?.currency || 'CNY'
      const current = info.peak ? 'peak' : 'valley'
      const next = info.nextPeak ? 'peak' : 'valley'
      return h(
        React.Fragment,
        null,
        h('div', { className: 'hud-head' },
          h('div', { className: 'hud-title' }, '账户余额'),
          h('div', { className: 'hud-head-actions' },
            h('button', { type: 'button', className: 'hud-btn', disabled: balance.loading, onClick: onRefresh }, balance.loading ? '刷新中…' : '刷新'),
            h('button', { type: 'button', className: 'hud-btn', onClick: onOpenSettings }, '设置'),
          ),
        ),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '可用余额'), h('span', { className: 'hud-kv-value' }, data ? formatBalance(data.total, currency) : '—')),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '充值余额'), h('span', { className: 'hud-kv-value' }, data ? formatBalance(data.topUp, currency) : '—')),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '赠送余额'), h('span', { className: 'hud-kv-value' }, data ? formatBalance(data.bonus, currency) : '—')),
        h('div', { className: 'hud-divider' }),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '当前状态'), h('span', { className: 'hud-kv-value' }, h(PeriodName, { period: current }))),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '当前计费'), h('span', { className: 'hud-kv-value' }, info.peak ? '全价' : '5 折')),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '下一个状态'), h('span', { className: 'hud-kv-value' }, h(PeriodName, { period: next }))),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '下次切换 · 北京时间'), h('span', { className: 'hud-kv-value' }, formatNextSwitch(info.nextAt, info.now))),
        h('div', { className: 'hud-kv' }, h('span', { className: 'hud-kv-label' }, '最后更新'), h('span', { className: 'hud-kv-value' }, formatUpdatedAt(balance.fetchedAt, Date.now()))),
        balance.error ? h('div', { className: 'hud-error', role: 'alert' }, data ? `刷新失败：${balance.error}（显示上次结果）` : balance.error) : null,
      )
    }

    function BalanceFooter({ wide }) {
      const settings = useSettings()
      const info = usePeriodInfo()
      const balance = useBalance(settings.refreshSeconds, settings.pauseWhenHidden)
      const [open, setOpen] = useState(false)
      const [view, setView] = useState('details')
      const triggerRef = useRef(null)
      const panelRef = useRef(null)
      const close = useCallback(() => { setOpen(false); setView('details') }, [])
      useDismiss(open, close, triggerRef, panelRef)
      if (!wide) return null
      const currency = balance.data?.currency || 'CNY'
      const left = balance.data
        ? `余额 ${formatBalance(balance.data.total, currency)}`
        : (balance.loading ? '余额 查询中…' : '余额 暂不可用')
      return h(
        React.Fragment,
        null,
        h('button', {
          type: 'button', ref: triggerRef, className: 'hud-sidebar-row',
          'aria-haspopup': 'dialog', 'aria-expanded': open,
          'aria-label': `${left}，当前${info.peak ? '峰' : '谷'}时，点击查看余额详情`,
          onClick: () => {
            if (open) close()
            else { setView('details'); setOpen(true) }
          },
        },
        h('span', { className: 'hud-sidebar-balance' }, left),
        h(PeriodName, { period: info.peak ? 'peak' : 'valley' }),
        ),
        open ? h(FloatingPanel, {
          anchorRef: triggerRef, side: 'above', align: 'left', width: 392, panelRef, label: view === 'settings' ? '账户用量设置' : '账户余额详情',
        }, view === 'settings'
          ? h(SettingsPanel, { origin: 'balance', onBack: () => setView('details'), onClose: close })
          : h(BalanceDetails, { info, balance, onRefresh: balance.refresh, onOpenSettings: () => setView('settings') })) : null,
      )
    }

    /* ------------------------- conversation usage UI ---------------------- */
    function UsageDetails({ usage, keepRows, onOpenSettings }) {
      const tokens = usage.tokens
      const keep = Math.max(1, Math.min(keepRows, MAX_ROWS))
      const rows = usage.rows.slice(0, keep)
      const tip = `仅显示最近 ${keepRows} 条；总金额按整个对话累计，不是这 ${keepRows} 条相加。`
      const totalText = usage.hasUnknownPricing ? '估算总金额 费用未知' : `整个对话估算总金额 ${formatMoney4(usage.totalCost)}`
      return h(
        React.Fragment,
        null,
        h('div', { className: 'hud-head' },
          h('div', { className: 'hud-title' }, '本对话用量与估算花费'),
          h('div', { className: 'hud-head-actions' }, h('button', { type: 'button', className: 'hud-btn', onClick: onOpenSettings }, '设置')),
        ),
        h('div', { className: 'hud-section-head' },
          h('span', null, 'Token 构成'),
          h('span', { className: 'hud-total' }, `合计 ${formatTokens(usage.totalTokens)} tokens`),
        ),
        h('div', { className: 'hud-token-row' }, h('span', null, '输入 · 缓存未命中'), h('span', { className: 'hud-token-value' }, `${formatTokens(tokens.uncachedInputTokens)} tokens`)),
        h('div', { className: 'hud-token-row' }, h('span', null, '输入 · 缓存命中'), h('span', { className: 'hud-token-value' }, `${formatTokens(tokens.cacheReadTokens)} tokens`)),
        h('div', { className: 'hud-token-row' }, h('span', null, '输入 · 缓存写入'), h('span', { className: 'hud-token-value' }, `${formatTokens(tokens.cacheWriteTokens)} tokens`)),
        h('div', { className: 'hud-token-row' }, h('span', null, '输出'), h('span', { className: 'hud-token-value' }, `${formatTokens(tokens.outputTokens)} tokens`)),
        h('div', { className: 'hud-divider' }),
        h('div', { className: 'hud-section-head' },
          h('span', { className: 'hud-section-head-left' },
            h('span', null, '估算明细'),
            h(HelpIcon, { text: tip, nowrap: true, label: tip }),
          ),
          h('span', { className: 'hud-total' }, totalText),
        ),
        rows.length === 0
          ? h('div', { className: 'hud-empty' }, '暂无已计价的主模型调用。')
          : h(React.Fragment, null,
            h('div', { className: 'hud-est-row hud-est-head' },
              h('span', null, '时间'), h('span', null, '模型'), h('span', null, '时段'), h('span', { className: 'hud-est-cost' }, '本笔估算'),
            ),
            ...rows.map(row => h('div', { className: 'hud-est-row', key: row.id },
              h('span', null, formatRowTime(row.at, Date.now())),
              h('span', { className: 'hud-est-model' }, row.model || '未知模型'),
              h('span', null, h(PeriodName, { period: row.period }), row.period === 'peak' ? '（全价）' : '（5 折）'),
              h('span', { className: 'hud-est-cost' }, row.cost === null ? '未知' : formatMoney4(row.cost)),
            )),
          ),
        usage.hasUnknownPricing ? h('div', { className: 'hud-error' }, '部分模型没有内置价表，相关费用未计入。') : null,
        h('div', { className: 'hud-note' }, '金额为本地估算，并非官方账单，以官方账单为准。'),
      )
    }

    function UsageHeader(props) {
      const usage = props.useProjection(PROJECTION_KEY)
      const settings = useSettings()
      const [open, setOpen] = useState(false)
      const [view, setView] = useState('details')
      const triggerRef = useRef(null)
      const panelRef = useRef(null)
      const close = useCallback(() => { setOpen(false); setView('details') }, [])
      useDismiss(open, close, triggerRef, panelRef)
      useEffect(() => { setOpen(false); setView('details') }, [props.sessionId])
      if (!usage) return null
      const costText = usage.hasUnknownPricing ? '费用未知' : formatCostShort(usage.totalCost)
      const summary = `本对话 ${formatTokens(usage.totalTokens)} tokens · ${costText}`
      return h(
        React.Fragment,
        null,
        h('button', {
          type: 'button', ref: triggerRef, className: 'hud-usage-trigger',
          'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-label': `${summary}，点击查看明细`,
          onClick: () => { if (open) close(); else { setView('details'); setOpen(true) } },
        }, summary),
        open ? h(FloatingPanel, {
          anchorRef: triggerRef, side: 'below', align: 'right', width: 592, panelRef,
          label: view === 'settings' ? '账户用量设置' : '本对话用量与估算花费',
        }, view === 'settings'
          ? h(SettingsPanel, { origin: 'usage', onBack: () => setView('details'), onClose: close })
          : h(UsageDetails, { usage, keepRows: settings.keepRows, onOpenSettings: () => setView('settings') })) : null,
      )
    }

    function apply(ctx) {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => {
          const style = document.createElement('style')
          style.dataset.plugin = 'dsh-plugin-account-usage-hud'
          style.dataset.pluginCss = STYLE_ID
          style.textContent = CSS
          document.head.append(style)
          return () => { style.remove() }
        }, 'account-usage-hud: styles')
      } else {
        const style = document.createElement('style')
        style.dataset.plugin = 'dsh-plugin-account-usage-hud'
        style.textContent = CSS
        document.head.append(style)
      }
      ctx.slots.inject('sidebar.footer.action', () =>
        ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'account-usage-hud.balance',
          order: 110,
        }, BalanceFooter),
      )
      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'account-usage-hud.usage',
          order: -20,
        }, UsageHeader),
      )
    }

    return { inject: ['slots'], apply }
  },
})

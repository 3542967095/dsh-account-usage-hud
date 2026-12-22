/**
 * Host-side session projection for one conversation's model-call usage.
 *
 * The fold follows DSH's own tokenUsage projection: a step's usage is the
 * provider sample on its assistant/message, or the last usage sample inside an
 * assistant/attempt stream. A retry-started event opens a new billed attempt.
 * We additionally keep the model route, event time, peak/valley period, and a
 * short newest-last ledger so each completed/attempted model call can receive
 * its own estimate while totals always cover the full conversation log.
 */

import { z } from 'zod'
import {
  MAX_STORED_ROWS, addBuckets, costOf, emptyBuckets, normalizeUsage,
  round8, subtractBuckets, tokenTotal, usageFromStream,
} from './ledger.js'
import { periodAt } from './periods.js'

/** Projection key addressed by the client through useProjection(). */
export const PROJECTION_KEY = 'accountUsageHud'

const bucketShape = {
  uncachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
}
const bucketSchema = z.object(bucketShape).strict()
const routeSchema = z.object({
  provider: z.string(),
  model: z.string(),
}).strict()
const entrySchema = z.object({
  id: z.number().int().nonnegative(),
  at: z.number().nonnegative(),
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  provider: z.string(),
  model: z.string(),
  period: z.enum(['peak', 'valley']),
  ...bucketShape,
}).strict()
const groupSchema = z.object({
  provider: z.string(),
  model: z.string(),
  period: z.enum(['peak', 'valley']),
  ...bucketShape,
}).strict()
const stateSchema = z.object({
  last: entrySchema.nullable(),
  route: routeSchema.nullable(),
  totals: bucketSchema,
  groups: z.array(groupSchema),
  entries: z.array(entrySchema).max(MAX_STORED_ROWS),
  nextId: z.number().int().nonnegative(),
}).strict()

const viewRowSchema = z.object({
  id: z.number().int().nonnegative(),
  at: z.number().nonnegative(),
  provider: z.string(),
  model: z.string(),
  period: z.enum(['peak', 'valley']),
  ...bucketShape,
  cost: z.number().nonnegative().nullable(),
}).strict()
const viewSchema = z.object({
  totalTokens: z.number().int().nonnegative(),
  tokens: bucketSchema,
  totalCost: z.number().nonnegative().nullable(),
  hasUnknownPricing: z.boolean(),
  rows: z.array(viewRowSchema),
}).strict()

/** Empty projection state for a session. */
export function initialState() {
  return {
    last: null,
    route: null,
    totals: emptyBuckets(),
    groups: [],
    entries: [],
    nextId: 0,
  }
}

/** Pick the provider/model route from a request/header event when present. */
function routeFromHeader(event) {
  const config = event?.data?.header?.config
  const provider = config?.provider
  const model = config?.model
  if (typeof provider !== 'string' || provider.length === 0) return null
  if (typeof model !== 'string' || model.length === 0) return null
  return { provider, model }
}

/** Route for this assistant event, preferring its own message.source over the current header route. */
function routeFor(state, event) {
  if (event.type === 'assistant/message') {
    const source = event.data?.message?.source
    if (typeof source?.provider === 'string' && source.provider.length > 0
      && typeof source?.model === 'string' && source.model.length > 0) {
      return { provider: source.provider, model: source.model }
    }
  }
  return state.route ?? { provider: '', model: '' }
}

/** Remove the contribution previously attributed to the same turn/step before replacing it. */
function removeContribution(state, previous) {
  const groups = []
  for (const group of state.groups) {
    if (group.provider !== previous.provider || group.model !== previous.model || group.period !== previous.period) {
      groups.push(group)
      continue
    }
    const buckets = subtractBuckets(group, previous)
    if (tokenTotal(buckets) > 0) groups.push({ ...group, ...buckets })
  }
  return {
    ...state,
    last: null,
    totals: subtractBuckets(state.totals, previous),
    groups,
    entries: state.entries.filter(entry => entry.id !== previous.id),
  }
}

/** Fold one assistant/message or assistant/attempt event. */
function foldAssistant(state, event) {
  const data = event.data
  if (data === null || typeof data !== 'object') return state
  const fromMessage = event.type === 'assistant/message' && data.usage !== undefined
    ? normalizeUsage(data.usage)
    : null
  const buckets = fromMessage ?? usageFromStream(data.stream)
  if (buckets === null) return state

  let base = state
  const turn = Number.isSafeInteger(data.turn) && data.turn >= 0 ? data.turn : 0
  const step = Number.isSafeInteger(data.step) && data.step >= 0 ? data.step : 0
  if (state.last !== null && state.last.turn === turn && state.last.step === step) {
    base = removeContribution(state, state.last)
  }

  const route = routeFor(state, event)
  const at = typeof event.time === 'number' && Number.isFinite(event.time) && event.time > 0 ? event.time : 0
  const period = periodAt(at)
  const id = base.nextId + 1
  const entry = {
    id,
    at,
    turn,
    step,
    provider: route.provider,
    model: route.model,
    period,
    ...buckets,
  }

  let groups = base.groups
  const existing = groups.findIndex(group =>
    group.provider === entry.provider && group.model === entry.model && group.period === entry.period)
  if (existing >= 0) {
    groups = groups.map((group, index) =>
      index === existing ? { ...group, ...addBuckets(group, buckets) } : group)
  } else {
    groups = [...groups, {
      provider: entry.provider,
      model: entry.model,
      period: entry.period,
      ...buckets,
    }]
  }

  return {
    ...base,
    last: entry,
    route,
    totals: addBuckets(base.totals, buckets),
    groups,
    entries: [...base.entries, entry].slice(-MAX_STORED_ROWS),
    nextId: id,
  }
}

/**
 * Pure synchronous fold. Every unrelated event returns the same state
 * reference, which keeps projection cache work and client publications low.
 */
export function applyAccountUsage(state, event) {
  if (event === null || typeof event !== 'object') return state
  switch (event.type) {
    case 'request/header': {
      const route = routeFromHeader(event)
      if (route === null) return state
      if (state.route !== null && state.route.provider === route.provider && state.route.model === route.model) {
        return state
      }
      return { ...state, route }
    }
    case 'llm/retry-started':
      return state.last !== null
        && state.last.turn === event.data?.turn
        && state.last.step === event.data?.step
        ? { ...state, last: null }
        : state
    case 'assistant/message':
    case 'assistant/attempt':
      return foldAssistant(state, event)
    default:
      return state
  }
}

const viewCache = new WeakMap()

/** Derive the complete client view: whole-conversation totals plus newest-first recent rows. */
export function viewAccountUsage(state) {
  const cached = viewCache.get(state)
  if (cached !== undefined) return cached
  let totalCost = 0
  let hasUnknownPricing = false
  for (const group of state.groups) {
    const priced = costOf(group.model, group.period, group, group.provider)
    if (priced.amount === null) hasUnknownPricing = true
    else totalCost += priced.amount
  }
  const rows = []
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index]
    const priced = costOf(entry.model, entry.period, entry, entry.provider)
    rows.push({
      id: entry.id,
      at: entry.at,
      provider: entry.provider,
      model: entry.model,
      period: entry.period,
      uncachedInputTokens: entry.uncachedInputTokens,
      outputTokens: entry.outputTokens,
      cacheReadTokens: entry.cacheReadTokens,
      cacheWriteTokens: entry.cacheWriteTokens,
      cost: priced.amount,
    })
  }
  const view = {
    totalTokens: tokenTotal(state.totals),
    tokens: { ...state.totals },
    totalCost: hasUnknownPricing ? null : round8(totalCost),
    hasUnknownPricing,
    rows,
  }
  viewCache.set(state, view)
  return view
}

/** DSH session-projection definition registered by the Host half. */
export const accountUsageProjection = {
  key: PROJECTION_KEY,
  stateVersion: 1,
  stateSchema,
  init: initialState,
  apply: applyAccountUsage,
  wire: {
    viewSchema,
    view: viewAccountUsage,
    summary: false,
  },
}

export const __schemas = { stateSchema, viewSchema }

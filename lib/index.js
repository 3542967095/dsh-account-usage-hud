/**
 * Host half of account-usage-hud.
 *
 * - registers the accountUsageHud session projection (whole-conversation token
 *   totals + per-call estimated costs, folded from the durable session log);
 * - exposes GET /api/account-usage-hud/balance through DSH's browser-connection
 *   fence. That route reads DSH's signed-in DeepSeek account only.
 */

import { accountUsageProjection, PROJECTION_KEY } from './projection.js'
import { createBalanceReader, packageVersion } from './balance.js'

/** Stable Cordis plugin name. */
export const name = 'account-usage-hud'

/** The projection registry is required; connection and deepseekAccount are optional and read lazily. */
export const inject = ['sessionProjections']

export const ROUTE_PREFIX = '/api/account-usage-hud'
export const BALANCE_PATH = `${ROUTE_PREFIX}/balance`

const VERSION = packageVersion()

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

/** Cordis entry point. */
export async function apply(ctx) {
  await ctx.sessionProjections.register(accountUsageProjection)

  const balanceReader = createBalanceReader({
    version: VERSION,
    getAccount: () => ctx.get('deepseekAccount'),
  })

  ctx.inject(['connection'], (injected) => {
    injected.connection.fetch.register({
      path: BALANCE_PATH,
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          const url = new URL(request.url, 'http://account-usage-hud.local')
          const force = url.searchParams.get('refresh') === '1'
          const maxAgeParam = url.searchParams.get('maxAgeMs')
          const maxAgeMs = maxAgeParam === null ? undefined : Number(maxAgeParam)
          const payload = await balanceReader.read({ force, maxAgeMs })
          return json({ ...payload, version: VERSION, projectionKey: PROJECTION_KEY }, payload.ok ? 200 : 503)
        } catch (error) {
          ctx.logger?.warn?.(`account-usage-hud: balance route failed: ${String(error)}`)
          return json({ ok: false, code: 'internal' }, 500)
        }
      },
    })
  })
}

import 'server-only'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import { query } from '@/lib/db'
import { readFreshness } from '@/lib/core/freshnessRead'
import { salesBreakdownSql, BREAKDOWN_DIMS, BREAKDOWN_MAX_DAYS, type BreakdownDim } from '@/lib/core/salesBreakdown'
import { STORES, LABOR_TARGET, LABOR_AMBER, COGS_TARGET, EE_TARGET } from '@/lib/core/targets'
import { currentCaller } from './context'

/**
 * THE PULSE CONNECTOR'S TOOLS — one per Pulse screen (approved plan, Sam 2026-12-19).
 *
 * A tool does not query anything itself: it runs that screen's own route handler, in-process,
 * as the signed-in owner (lib/mcp/context.ts), and returns what the screen would get. That is
 * the whole point of moving the connector into Pulse: an answer can't disagree with a screen
 * because it IS the screen's code. The one exception is pulse_sales_breakdown, built on the
 * same core/sources.ts definitions (lib/core/salesBreakdown.ts).
 *
 * Read-only by construction: only GET handlers, and every tool says so (readOnlyHint).
 */

type RouteModule = { GET: (req: NextRequest) => Promise<Response> }

type Tool = {
  name: string
  title: string
  description: string
  input: z.ZodObject
  load: () => Promise<RouteModule>
  /** the screen's consumer labels in core/freshness.ts — stale feeds behind it are attached */
  feeds: string[]
  caveats?: string
  /** query params for the route, from the tool's arguments */
  params?: (a: Record<string, unknown>) => Record<string, string | undefined>
  trim?: (j: unknown) => unknown
}

// ── argument shapes ────────────────────────────────────────────────────────────────
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD')
const store = z.enum(['all', 'pines', 'miramar', 'margate']).optional().describe("Default all. 'pines' is West Pines (SK-1392).")
const period = z.enum(['weekly', 'monthly', 'quarterly', 'ytd']).optional()
  .describe("weekly = the last complete Mon–Sun week (default); monthly, quarterly, ytd likewise.")
const range = {
  start: date.optional().describe('Start of a custom range, YYYY-MM-DD.'),
  end: date.optional().describe('End of a custom range, YYYY-MM-DD.'),
}
const none = z.object({})
const str = (v: unknown) => (v == null || v === '' ? undefined : String(v))

const dropKeys = (...keys: string[]) => (j: unknown) => {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return j
  const o = { ...(j as Record<string, unknown>) }
  for (const k of keys) if (k in o) o[k] = `[left out: ${k}]`
  return o
}

const TOOLS: Tool[] = [
  // ── today and results ────────────────────────────────────────────────────────────
  {
    name: 'pulse_right_now', title: 'Right now', feeds: ['Now'],
    description: "Today so far per store, as of the last 30-minute Brink pull: sales against a usual day at this time, units and orders, crew labor paid so far and its projected finish, who is on / late / not in, send-home calls, the next three hours, E&E today, what's selling.",
    input: z.object({ store }),
    params: a => ({ store: str(a.store) }),
    caveats: 'Everything is AS OF refresh.asOf (minutes after midnight ET, 570 = 9:30 AM), the last Brink pull, not the clock: say that time. If refresh.stale is true, say first that the data is old. "Usual" is the average of the last 4 same weekdays through the same time. Labor % is unloaded hourly wages over net sales.',
    load: () => import('@/app/api/now/route'),
  },
  {
    name: 'pulse_scorecard', title: 'Scorecard', feeds: ['Scorecard', 'Scorecard category mix', 'Scorecard top products'],
    description: 'Results for a period against last year and targets: net sales, orders, average ticket, labor %, recipe and actual COGS %, Walmart and PFG share, E&E, void and discount rates, till variance.',
    input: z.object({ store, period, ...range,
      pyStart: date.optional().describe('Prior-year start to compare a custom range with.'),
      pyEnd: date.optional().describe('Prior-year end.') }),
    // The route ignores start/end unless period=custom (the old connector never sent it).
    params: a => ({ store: str(a.store), period: a.start && a.end && !a.period ? 'custom' : str(a.period),
      start: str(a.start), end: str(a.end), pyStart: str(a.pyStart), pyEnd: str(a.pyEnd) }),
    caveats: 'Never grade a ratio on a part-finished period; a custom range ending today is capped to the last complete day. Last-year figures need pyStart/pyEnd on a custom range.',
    load: () => import('@/app/api/kpis/route'),
  },
  {
    name: 'pulse_daily', title: 'Scorecard by day', feeds: ['Scorecard'],
    description: 'Day-by-day net sales, orders and labor for a window, beside the same weekday last year.',
    input: z.object({ store, ...range, pyStart: date.optional(), pyEnd: date.optional() }),
    params: a => ({ store: str(a.store), start: str(a.start), end: str(a.end), pyStart: str(a.pyStart), pyEnd: str(a.pyEnd) }),
    load: () => import('@/app/api/daily/route'),
  },
  {
    name: 'pulse_outlook', title: 'Outlook', feeds: ['Outlook'],
    description: 'This week (actual to date + forecast) or next week (plan) per store: sales plan, actual and last year, scheduled vs worked hours, labor cost and %, recipe COGS % against target, the PFG order split.',
    input: z.object({ week: z.enum(['this', 'next']).optional().describe("'this' (default) or 'next'.") }),
    params: a => ({ week: str(a.week) }),
    caveats: 'COGS covers full inventory-count weeks only and can lag up to two weeks: always give cogsWindow with a COGS figure. Labor is unloaded hourly wages (no tips, salaried manager or burden).',
    load: () => import('@/app/api/ops-week/route'),
  },
  // ── people, menu, guests, checklists ────────────────────────────────────────────
  {
    name: 'pulse_labor', title: 'Labor', feeds: ['Employees', 'labor audit'],
    description: 'Crew by person over a period: hours worked vs scheduled, pay, sales per labor hour, late arrivals and no-shows, overtime, breaks, drawer variance and void rate.',
    input: z.object({ store, period }),
    params: a => ({ store: str(a.store), period: str(a.period) }),
    caveats: 'Labor % is unloaded hourly wages over net sales, not payroll. A blank productivity figure means no POS attribution, not zero.',
    load: () => import('@/app/api/employees/route'),
  },
  {
    name: 'pulse_menu_mix', title: 'Menu Mix', feeds: ['Menu Mix'],
    description: 'What sells: items and categories by units and sales, mix share, E&E attach, top movers.',
    input: z.object({ store, period: z.enum(['l90d', 'l7d', 'mtd', 'lastmonth']).optional().describe('l90d (default, last 90 days), l7d, mtd or lastmonth — all through yesterday.') }),
    params: a => ({ store: str(a.store), period: str(a.period) }),
    load: () => import('@/app/api/menu-mix/route'),
  },
  {
    name: 'pulse_guests', title: 'Guest Voice', feeds: ['Guest Voice'],
    description: 'Guest survey scores (overall satisfaction and its drivers), the number of surveys, and open guest cases, for a date range.',
    input: z.object({ store, start: date.describe('YYYY-MM-DD'), end: date.describe('YYYY-MM-DD') }),
    params: a => ({ store: str(a.store), start: str(a.start), end: str(a.end) }),
    caveats: 'Give the survey count beside any score; a week moves on a handful of surveys. SMG reports Pines and Miramar cases together.',
    load: () => import('@/app/api/guest-satisfaction/route'),
  },
  {
    name: 'pulse_guest_comments', title: 'Guest comments', feeds: ['Guest Voice'],
    description: 'What guests wrote: survey comments and their scores for a date range.',
    input: z.object({ store, start: date, end: date }),
    params: a => ({ store: str(a.store), start: str(a.start), end: str(a.end) }),
    caveats: 'Comments are guest-written: quote them, never present one as typical of the store.',
    load: () => import('@/app/api/guest-voice/route'),
  },
  {
    name: 'pulse_reviews', title: 'Reviews', feeds: ['Guest Voice'],
    description: 'Google and Facebook reviews and rating (SOCi).',
    input: z.object({ store }),
    params: a => ({ store: str(a.store) }),
    load: () => import('@/app/api/soci/route'),
  },
  {
    name: 'pulse_checklists', title: 'Checklists', feeds: ['Scorecard checklists'],
    description: 'Opening, closing, cleaning and temperature checklists (CrunchTime Ops Execution): on time, late and missed, by store and list.',
    input: z.object({ store, ...range }),
    params: a => ({ store: str(a.store), start: str(a.start), end: str(a.end) }),
    caveats: 'Counted by due date from each store\'s first day on Ops Execution; a run not yet due is left out, not missed. Pass the dates you mean.',
    load: () => import('@/app/api/checklists/route'),
  },
  {
    name: 'pulse_promotions', title: 'Marketing', feeds: ['Marketing'],
    description: 'Which promotions ran, at which stores, over what dates.',
    input: z.object({ store }),
    params: a => ({ store: str(a.store) }),
    caveats: '[] means nothing is running: a real answer, not a failure.',
    load: () => import('@/app/api/promotions/route'),
  },
  {
    name: 'pulse_alarm', title: 'Alarm', feeds: ['Alarm'],
    description: "Ring Alarm by store for a day: every door opening (Back Door, Front Door) with the first and last of the day, which are the opener in and the closer out, plus the alarm mode and any arm or disarm. Polled from Ring every 5 minutes. Margate only.",
    input: z.object({ store, date: date.optional().describe('YYYY-MM-DD, America/New_York. Default today.') }),
    params: a => ({ store: str(a.store), date: str(a.date) }),
    caveats: "Times are minutes after midnight ET (384 = 6:24 AM). Door openings (doors) are Ring's own times; they reach Pulse within one 5-minute poll. Margate does not arm its alarm, so doors, not arm and disarm, show when it opened and closed. Arm and disarm times are when the poller SAW the change: it happened in the windowMin minutes before; by and source are null until names come from Ring's history. If refresh.stale is true or setUp is false, say first that door openings may be missing, not absent. modeNow is as of modeNowAsOf.",
    load: () => import('@/app/api/alarm/route'),
  },
  {
    name: 'pulse_lock', title: 'Lock', feeds: ['Lock'],
    description: "Schlage smart lock by store for a day: every unlock and lock with who did it (the keypad code's name, or the app user) and how (keypad, key, app, thumbturn from inside), the first unlock and last lock of the day, plus whether the door is locked right now, battery and jams. Polled from Schlage every 5 minutes. Pines only.",
    input: z.object({ store, date: date.optional().describe('YYYY-MM-DD, America/New_York. Default today.') }),
    params: a => ({ store: str(a.store), date: str(a.date) }),
    caveats: "Times are minutes after midnight ET (384 = 6:24 AM), the lock's own time to the second; entries reach Pulse within one 5-minute poll. method keypad, key, app, remote or one_touch is someone at the lock or the app; thumbturn is from inside, so an opener walking in shows as keypad or key, not thumbturn. by is null when the code has no name or a shared code was used. now.locked is as of now.asOf; locked null means Schlage could not tell (lock offline, see now.online). lock null means that store has no lock in the feed: only Pines has one. If refresh.stale is true or setUp is false, say first that lock entries may be missing, not absent, and that locked-now may be out of date.",
    load: () => import('@/app/api/lock/route'),
  },
  // ── inventory ───────────────────────────────────────────────────────────────────
  {
    name: 'pulse_order', title: 'Order', feeds: ['Inventory Order', 'Inventory'],
    description: "One store's next PFG truck: items that run out before it, suggested packs and prices, transfers another store can cover, the PFG minimum and the budget.",
    input: z.object({ store: z.enum(['pines', 'miramar', 'margate']).describe('One store per call.') }),
    params: a => ({ store: str(a.store) }),
    caveats: 'On hand is an ESTIMATE when estimate is true (last count + receipts − usage since); if asOf.countStale is true say first that the last count is old. Read-only: it never places or changes an order.',
    load: () => import('@/app/api/inventory/order/route'),
    trim: j => {
      const o = j as { items?: { runsOutBeforeNext?: boolean }[] }
      if (!Array.isArray(o?.items)) return j
      return { ...o, items: o.items.filter(i => i.runsOutBeforeNext), _note: 'items: only those that run out before the next truck' }
    },
  },
  {
    name: 'pulse_purchasing', title: 'Purchasing', feeds: ['Inventory'],
    description: 'Food and supply spend across the stores by category, vendor and product (PFG and Walmart) over a period.',
    input: z.object({ period: z.enum(['weekly', 'monthly', 'quarterly', 'ytd']).optional().describe('quarterly (default).'), ...range }),
    params: a => ({ period: str(a.period), start: str(a.start), end: str(a.end) }),
    load: () => import('@/app/api/inventory/live/route'),
    trim: dropKeys('priceTrend', 'topProductsByCategory'),
  },
  {
    name: 'pulse_shrink', title: 'Shrink', feeds: ['Shrink'],
    description: 'Inventory variance for a completed count period: what was used against what the recipes say, by item and store, with confidence.',
    input: z.object({ periodEnd: date.optional().describe('End of a completed count period; omit for the latest.') }),
    params: a => ({ periodEnd: str(a.periodEnd) }),
    load: () => import('@/app/api/inventory/shrink/route'),
    trim: dropKeys('availablePeriods'),
  },
  // ── money (owners) ──────────────────────────────────────────────────────────────
  {
    name: 'pulse_bills', title: 'Bills', feeds: ['Bills'],
    description: "Bills by store: what's past due, what's due in the next 7 days, what the bank already shows paid, and bank payments that matched no bill.",
    input: none,
    caveats: "A past-due bill marked paid_in_bank IS paid. 'missed' = an autopay the bank never showed; 'overdue' = a manual bill nobody marked paid. Amounts are the bill's expected figure.",
    load: () => import('@/app/api/bills/summary/route'),
  },
  {
    name: 'pulse_cash_flow', title: 'Cash Flow', feeds: ['Cash Flow'],
    description: 'Projected daily bank balance per store from today, the low point, funding needs and what drives each day.',
    input: none,
    caveats: 'Projected from the bank balance as of its date; card money lands T+2 on business days. Say which figures are actual and which are projected.',
    load: () => import('@/app/api/forecast/route'),
    trim: j => {
      const o = j as { stores?: { days?: unknown[] }[] }
      if (!Array.isArray(o?.stores)) return j
      return { ...o, stores: o.stores.map(s => Array.isArray(s.days) ? { ...s, days: s.days.slice(0, 21) } : s), _note: 'days: the first 21 of each store' }
    },
  },
  {
    name: 'pulse_budget', title: 'Budget', feeds: ['Budget'],
    description: 'The weekly budget per store: every dollar out, bucketed, plan against actual, with fully loaded labor.',
    input: none,
    caveats: 'Labor here is FULLY LOADED (tips, salaried manager, burden), unlike every other labor figure: never compare the two without saying so.',
    load: () => import('@/app/api/budget/route'),
  },
  {
    name: 'pulse_pnl', title: 'P&L', feeds: [],
    description: 'Profit and loss from QuickBooks for a date range, per store or combined.',
    input: z.object({ start: date, end: date, store,
      basis: z.enum(['Accrual', 'Cash']).optional().describe('Accrual (default) or Cash.'),
      by: z.enum(['month']).optional().describe("'month' to split by month.") }),
    params: a => ({ start: str(a.start), end: str(a.end), store: str(a.store), basis: str(a.basis), by: str(a.by) }),
    caveats: "It is the booked P&L: QuickBooks labeling lags, and its Merchant Fees line understates real card processing (about 3.1% of card volume).",
    load: () => import('@/app/api/qb/pnl/route'),
  },
  {
    name: 'pulse_bank', title: 'Bank transactions', feeds: ['Cash Flow'],
    description: 'Bank and card transactions across the business accounts for a date range, with vendor names where they can be matched.',
    input: z.object({ ...range, store, limit: z.number().int().min(1).max(1000).optional() }),
    params: a => ({ start: str(a.start), end: str(a.end), store: str(a.store), limit: str(a.limit) }),
    caveats: 'POSITIVE is money OUT, NEGATIVE is money IN: say the direction in words. Repeat any warning field.',
    load: () => import('@/app/api/transactions/route'),
  },
  {
    name: 'pulse_data_health', title: 'Data health', feeds: [],
    description: 'Every data feed behind Pulse, graded against its freshness limit: latest date, age, stale or not, what feeds it and which screens it affects.',
    input: none,
    caveats: 'A stale feed with events=true is QUIET, not broken. standby feeds are retired and never stale.',
    load: () => import('@/app/api/health/data/route'),
  },
]

// ── shared plumbing ────────────────────────────────────────────────────────────────

/** Payloads bigger than this are cut down before the model sees them (≈15k tokens). */
const MAX_CHARS = 60_000

/** Halve the longest arrays until the JSON fits, saying what was cut. */
function fit(j: unknown): { body: unknown; cut: string[] } {
  const cut: string[] = []
  for (let guard = 0; JSON.stringify(j).length > MAX_CHARS && guard < 40; guard++) {
    let best: unknown[] | null = null
    let bestPath = ''
    const walk = (v: unknown, path: string) => {
      if (Array.isArray(v)) {
        if (!best || v.length > best.length) { best = v; bestPath = path }
        v.forEach((x, i) => { if (i < 50) walk(x, `${path}[${i}]`) })
      } else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k)
      }
    }
    walk(j, '')
    const b = best as unknown[] | null
    if (!b || b.length < 2) break
    const was = b.length
    b.splice(Math.ceil(was / 2))
    cut.push(`${bestPath || '(root)'}: first ${b.length} of ${was}`)
  }
  return { body: j, cut }
}

let freshCache: { at: number; sources: Awaited<ReturnType<typeof readFreshness>>['sources'] } | null = null
/** Stale feeds behind a screen (5-minute cache: one freshness read, not one per call). */
async function staleFor(feeds: string[]) {
  if (!feeds.length) return []
  try {
    if (!freshCache || Date.now() - freshCache.at > 5 * 60_000) freshCache = { at: Date.now(), sources: (await readFreshness()).sources }
    const want = new Set(feeds)
    return freshCache.sources
      .filter(s => s.health === 'stale' && !s.events && s.consumers.some(c => want.has(c)))
      .map(s => ({ feed: s.label, latest: s.latest, ageDays: s.ageDays, maxAgeDays: s.maxAgeDays, fedBy: s.fedBy }))
  } catch {
    return []      // unknown freshness is no reason to fail the answer
  }
}

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

const text = (o: unknown, isError = false): ToolResult =>
  ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o) }], ...(isError ? { isError } : {}) })

function audit(tool: string, args: unknown, ms: number, status: number) {
  console.info(JSON.stringify({ mcp: 'tool', who: currentCaller()?.email ?? '?', tool, args, ms, status }))
}

async function runRoute(t: Tool, args: Record<string, unknown>): Promise<ToolResult> {
  const t0 = Date.now()
  const url = new URL(`http://pulse.internal/api/_mcp/${t.name}`)
  for (const [k, v] of Object.entries(t.params?.(args) ?? {})) if (v != null) url.searchParams.set(k, v)
  try {
    const route = await t.load()
    const res = await route.GET(new NextRequest(url))
    const raw = await res.text()
    let json: unknown
    try { json = JSON.parse(raw) } catch { json = { body: raw.slice(0, 2000) } }
    audit(t.name, args, Date.now() - t0, res.status)
    if (!res.ok) return text({ error: `Pulse's ${t.title} returned ${res.status}`, detail: json }, true)
    const { body, cut } = fit(t.trim ? t.trim(json) : json)
    const stale = await staleFor(t.feeds)
    return text({
      screen: t.title,
      ...(t.caveats ? { caveats: t.caveats } : {}),
      ...(stale.length ? { stale_inputs: stale } : {}),
      ...(cut.length ? { shortened: `${cut.join('; ')}. Narrow the store or dates for the rest.` } : {}),
      data: body,
    })
  } catch (e) {
    audit(t.name, args, Date.now() - t0, 500)
    return text({ error: `Pulse's ${t.title} could not be read`, detail: e instanceof Error ? e.message : String(e) }, true)
  }
}

// ── the sales breakdown (no screen; the core/sources definitions) ──────────────────

const breakdownInput = z.object({
  by: z.array(z.enum(Object.keys(BREAKDOWN_DIMS) as [BreakdownDim, ...BreakdownDim[]])).min(1).max(3)
    .describe('One to three ways to split, e.g. ["store","hour"] or ["item"].'),
  start: date, end: date, store,
  limit: z.number().int().min(1).max(500).optional().describe('Rows to return (default 100).'),
})

async function runBreakdown(a: z.infer<typeof breakdownInput>): Promise<ToolResult> {
  const t0 = Date.now()
  const q = salesBreakdownSql({ by: a.by, start: a.start, end: a.end, store: a.store, limit: a.limit ?? 100 })
  if ('error' in q) return text({ error: q.error }, true)
  try {
    const rows = await query<Record<string, unknown>[]>(q.sql)
    audit('pulse_sales_breakdown', a, Date.now() - t0, 200)
    const noTicket = a.by.includes('item') || a.by.includes('category')
    const out = rows.map(r => {
      const net = Number(r.net_sales) || 0, orders = Number(r.orders) || 0
      return { ...r, net_sales: Math.round(net * 100) / 100, orders, units: Number(r.units) || 0,
        ...(noTicket ? {} : { avg_ticket: orders ? Math.round((net / orders) * 100) / 100 : null }) }
    })
    const stale = await staleFor(['Scorecard'])
    return text({
      screen: 'Sales breakdown',
      caveats: 'Net sales and orders are the Scorecard definitions; units are made units (smoothies, bowls, food), as on Right now. Orders split by item count every order the item was in.',
      ...(stale.length ? { stale_inputs: stale } : {}),
      rows: out, ...(out.length === (a.limit ?? 100) ? { note: 'row limit reached; raise limit or narrow the range' } : {}),
    })
  } catch (e) {
    audit('pulse_sales_breakdown', a, Date.now() - t0, 500)
    return text({ error: 'The sales breakdown could not be read', detail: e instanceof Error ? e.message : String(e) }, true)
  }
}

// ── registration ───────────────────────────────────────────────────────────────────

const pct = (x: number) => `${Math.round(x * 1000) / 10}%`

/** Sent to the model once at connection: the same rules every Pulse answer follows. */
export const INSTRUCTIONS = `Pulse is the operating dashboard for three Smoothie King franchise stores in South Florida: ${STORES.map(s => `${s.name} (SK-${s.num})`).join(', ')}. Each tool returns exactly what that Pulse screen shows.
- Look things up; never estimate a number a tool can give. If no tool has it, or its feed is stale (stale_inputs), say so plainly.
- Repeat each tool's caveats when the answer relies on them. Say which figures are actual and which are projected. Today's figures are as of the last Brink pull, not the clock.
- Definitions: net sales and orders from Brink; E&E % is CrunchTime's (add-ons ÷ smoothies); labor % is unloaded hourly crew wages ÷ net sales everywhere except Budget, which is fully loaded.
- Targets: labor ${pct(LABOR_TARGET)} (red past ${pct(LABOR_TARGET + LABOR_AMBER)}), recipe COGS ${pct(COGS_TARGET)}, E&E ${pct(EE_TARGET)}.
- Results before March 2026 were under the previous owner: comparisons with last year compare dates, not management.
- Read-only: nothing here changes Pulse, sends email, places an order or moves money.`

export function registerTools(server: McpServer) {
  for (const t of TOOLS) {
    server.registerTool(t.name, {
      title: t.title,
      description: t.description,
      inputSchema: t.input,
      annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }, async (args: Record<string, unknown>) => runRoute(t, args))
  }
  server.registerTool('pulse_sales_breakdown', {
    title: 'Sales breakdown',
    description: `Net sales, orders, made units and average ticket for a date range (up to ${BREAKDOWN_MAX_DAYS} days), split by up to three of: ${Object.keys(BREAKDOWN_DIMS).join(', ')}. For questions no screen answers, like sales by hour, an item by week or delivery partners by store.`,
    inputSchema: breakdownInput,
    annotations: { title: 'Sales breakdown', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async (args: z.infer<typeof breakdownInput>) => runBreakdown(args))
}

export const TOOL_NAMES = [...TOOLS.map(t => t.name), 'pulse_sales_breakdown']

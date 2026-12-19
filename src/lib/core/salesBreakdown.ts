import { NET_SALES, ORDERS, MADE_UNIT } from './sources'
import { isIsoDate } from './params'
import { STORES } from './targets'
import { isoAdd } from './dates'

/**
 * SALES BREAKDOWN — net sales, orders and made units over a date range, split by up to three
 * of the dimensions below. The Pulse connector's answer to "slice it a way no screen does"
 * (sales by hour, an item by week, delivery partners by store), replacing the old connector's
 * query builder so its numbers can't drift from the screens: every measure is the
 * core/sources.ts definition the Scorecard and Now use. Dimensions come from this fixed list
 * and dates are checked, so no caller text ever reaches the SQL.
 */

export const BREAKDOWN_DIMS = {
  store: 's.store',
  day: 'CONVERT(char(10), s.closed_datetime, 23)',
  // Monday-start week, whatever the server's DATEFIRST.
  week: 'CONVERT(char(10), DATEADD(day, -((DATEPART(weekday, s.closed_datetime) + @@DATEFIRST - 2) % 7), CAST(s.closed_datetime AS date)), 23)',
  month: 'CONVERT(char(7), s.closed_datetime, 23)',
  weekday: 'DATENAME(weekday, s.closed_datetime)',
  hour: 'DATEPART(hour, s.closed_datetime)',
  item: 's.item_name',
  category: "ISNULL(c.category, 'Uncategorised')",
  channel: "ISNULL(NULLIF(s.destination, ''), 'Unknown')",
  employee: "ISNULL(NULLIF(s.employee, ''), 'Unattributed')",
} as const

export type BreakdownDim = keyof typeof BREAKDOWN_DIMS
export const BREAKDOWN_MAX_DAYS = 400
export const BREAKDOWN_MAX_ROWS = 500

const TIME_DIMS: BreakdownDim[] = ['day', 'week', 'month', 'hour', 'weekday']

export function salesBreakdownSql(opts: {
  by: BreakdownDim[]
  start: string
  end: string
  store?: string          // a store key ('pines') or 'all'
  limit: number
}): { sql: string } | { error: string } {
  const by = [...new Set(opts.by)]
  if (!by.length || by.length > 3 || by.some(d => !(d in BREAKDOWN_DIMS))) return { error: 'by: one to three of ' + Object.keys(BREAKDOWN_DIMS).join(', ') }
  if (!isIsoDate(opts.start) || !isIsoDate(opts.end) || opts.end < opts.start) return { error: 'start and end must be YYYY-MM-DD, end on or after start' }
  const days = Math.round((Date.parse(opts.end) - Date.parse(opts.start)) / 86_400_000) + 1
  if (days > BREAKDOWN_MAX_DAYS) return { error: `at most ${BREAKDOWN_MAX_DAYS} days at a time` }
  const store = opts.store && opts.store !== 'all' ? STORES.find(s => s.key === opts.store) : null
  if (opts.store && opts.store !== 'all' && !store) return { error: 'store: all, pines, miramar or margate' }
  const limit = Math.max(1, Math.min(BREAKDOWN_MAX_ROWS, Math.floor(opts.limit)))

  const cols = by.map(d => `${BREAKDOWN_DIMS[d]} AS [${d}]`).join(', ')
  const groups = by.map(d => BREAKDOWN_DIMS[d]).join(', ')
  // Item and category rows are menu lines: leave out modifiers and the $0 online-order headers.
  const itemFilter = by.some(d => d === 'item' || d === 'category')
    ? "AND s.is_modifier = 0 AND s.item_name NOT LIKE 'Olo ID:%'" : ''
  const order = by.every(d => TIME_DIMS.includes(d) || d === 'store')
    ? groups : 'net_sales DESC'
  const sql = `
    WITH c AS (
      SELECT LOWER(REPLACE(LTRIM(RTRIM(item_name)), '_', ' ')) AS k, MAX(category) AS category
        FROM smoothieking.menu_item_category
       GROUP BY LOWER(REPLACE(LTRIM(RTRIM(item_name)), '_', ' ')))
    SELECT TOP (${limit}) ${cols},
           ${NET_SALES} AS net_sales,
           ${ORDERS} AS orders,
           SUM(CASE WHEN ${MADE_UNIT} THEN 1 ELSE 0 END) AS units
      FROM smoothieking.sales s
      LEFT JOIN c ON c.k = LOWER(REPLACE(LTRIM(RTRIM(s.item_name)), '_', ' '))
     WHERE s.closed_datetime >= '${opts.start}' AND s.closed_datetime < '${isoAdd(opts.end, 1)}'
       ${store ? `AND s.store = '${store.name}'` : ''} ${itemFilter}
     GROUP BY ${groups}
     ORDER BY ${order}`
  return { sql }
}

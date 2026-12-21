import { requireHubToken } from '@/lib/hub-guard'
import { query } from '@/lib/db'
import { STORES } from '@/lib/core/targets'
import { etToday } from '@/lib/core/dates'
import { readAlarm, type AlarmRefresh, type DoorOpen } from '@/lib/core/alarm'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/hub/doors?store=margate — today's door openings and the opener's scheduled start,
 * for the Nexus opening alert. Bearer HUB_TOKEN only (lib/hub-guard.ts).
 *
 * The doors are lib/core/alarm.ts, the same read as /api/alarm and pulse_alarm, so the alert
 * never disagrees with the Alarm screen. The opener is the earliest shift in
 * smoothieking.labor_schedule today (loaded days ahead, so it is there before anyone opens);
 * null when nobody is scheduled, which is a closed day. Pulse hands over the facts; Nexus
 * decides what is early, late or missing and what to tell Sam.
 *
 * Times are minutes after midnight ET.
 */

export type HubDoorsResponse = {
  date: string
  now: number
  store: { key: string; name: string }
  setUp: boolean
  ring: AlarmRefresh
  /** every door opening today, oldest first */
  opens: DoorOpen[]
  /** the earliest scheduled shift today, its person written First Last */
  opener: { name: string; start: number } | null
}

type ShiftRow = { employee: string; start: string }

const firstLast = (raw: string) => {
  const [last, first] = raw.split(',').map(s => s.trim())
  return first ? `${first} ${last}` : raw.trim()
}

export async function GET(req: Request) {
  const denied = requireHubToken(req); if (denied) return denied

  const want = new URL(req.url).searchParams.get('store') || 'margate'
  const st = STORES.find(s => s.key === want)
  if (!st) {
    return Response.json({ error: `store must be one of ${STORES.map(s => s.key).join(', ')}` },
      { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  const date = etToday()

  try {
    const [alarm, shifts] = await Promise.all([
      readAlarm(date, [st.key]),
      query<ShiftRow[]>(`
        SELECT TOP 1 employee, CONVERT(char(5), start_time, 108) AS start
          FROM smoothieking.labor_schedule
         WHERE work_date = '${date}' AND store = '${st.name}'
         ORDER BY start_time, employee`),
    ])
    const first = shifts[0]
    const [h, m] = first ? first.start.split(':').map(Number) : [0, 0]
    const body: HubDoorsResponse = {
      date,
      now: alarm.now,
      store: { key: st.key, name: st.name },
      setUp: alarm.setUp,
      ring: alarm.refresh,
      opens: alarm.stores[0]?.doors.opens ?? [],
      opener: first ? { name: firstLast(first.employee), start: h * 60 + m } : null,
    }
    return Response.json(body, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    console.error('[hub/doors]', err)
    return Response.json({ error: 'doors unavailable' }, { status: 502, headers: { 'Cache-Control': 'no-store' } })
  }
}

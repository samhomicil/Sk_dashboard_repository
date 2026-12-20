import { NextRequest } from 'next/server'
import { queryLive } from '@/lib/db'
import { requireOwner } from '@/lib/owner-guard'
import { dateParams, badRequest } from '@/lib/core/params'
import { etToday, etNowMinutes } from '@/lib/core/dates'
import { STORES, RING_STALE_MINUTES } from '@/lib/core/targets'

// THE RING ALARM FEED: when each store's doors opened on a day, and its alarm mode and every
// arm and disarm. Written by jobs/ring-poller (every 5 minutes, read only against Ring); this
// route only reads. Owner-only: it says when the store was opened and closed, which is staff
// monitoring, not a manager surface. Live reads (queryLive): the poller writes straight to SQL
// and can't expire the cache.
//
// DOORS are the open and close signal: Margate never arms its alarm (Sam, 2026-12-19), but
// its door sensors report every opening at Ring's own time, to the second, armed or not.
// Arm and disarm times are when the poller SAW the change, so each carries windowMin: it
// happened in the windowMin minutes before `at`. Names come later, from Ring's history (README).

export const dynamic = 'force-dynamic'
export const revalidate = 0

const MODE: Record<string, 'disarmed' | 'armed_home' | 'armed_away'> = { none: 'disarmed', some: 'armed_home', all: 'armed_away' }
const ET = `AT TIME ZONE 'UTC' AT TIME ZONE 'Eastern Standard Time'`

type EventRow = { store: string; minute_of_day: number; event_type: string; detected_via: string
  actor_name: string | null; actor_source: string | null; window_min: number | null }
type PollRow = { store: string; mode: string | null; et_date: string | Date; et_min: number; age_min: number }
type LastRun = { ok: boolean | number; error: string | null; age_min: number }
type DoorRow = { store: string; door: string; minute_of_day: number }

export type AlarmEvent = { at: number; type: string; by: string | null; source: string | null; via: string; windowMin: number | null }
/** A door opening, minutes after midnight ET (Ring's own time). */
export type DoorOpen = { at: number; door: string }
export type AlarmPayload = {
  date: string
  today: string
  now: number
  setUp: boolean
  refresh: { asOf: number | null; asOfDate: string | null; ageMin: number | null; stale: boolean; lastError: string | null }
  stores: {
    store: string
    modeNow: 'disarmed' | 'armed_home' | 'armed_away' | null
    modeNowAsOf: number | null
    firstDisarm: AlarmEvent | null
    lastArm: AlarmEvent | null
    events: AlarmEvent[]
    /** every door opening that day, oldest first; first and last are the open and close */
    doors: { firstOpen: DoorOpen | null; lastOpen: DoorOpen | null; opens: DoorOpen[] }
  }[]
}

const isoOf = (v: string | Date) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10)

export async function GET(req: NextRequest) {
  const gate = await requireOwner(); if (gate) return gate

  const sp = req.nextUrl.searchParams
  const today = etToday()
  const d = dateParams(sp, ['date']); if (d instanceof Response) return d
  const date = d.date || today
  const want = sp.get('store') || 'all'
  const keys: string[] = STORES.map(s => s.key)
  if (want !== 'all' && !keys.includes(want)) return badRequest(`store must be all or one of ${keys.join(', ')}`)
  const stores = want === 'all' ? keys : [want]
  const inList = stores.map(s => `'${s}'`).join(', ')     // validated against STORES above

  let events: EventRow[], polls: PollRow[], last: LastRun[], doorRows: DoorRow[]
  try {
    ;[events, polls, last, doorRows] = await Promise.all([
      queryLive<EventRow[]>(`
        SELECT store, minute_of_day, event_type, detected_via, actor_name, actor_source,
               DATEDIFF(minute, window_from, occurred_at) AS window_min
        FROM smoothieking.ring_alarm_events
        WHERE business_date = '${date}' AND store IN (${inList})
        ORDER BY occurred_at`),
      queryLive<PollRow[]>(`
        SELECT store, mode,
               CONVERT(date, run_at ${ET}) AS et_date,
               DATEPART(hour, run_at ${ET}) * 60 + DATEPART(minute, run_at ${ET}) AS et_min,
               DATEDIFF(minute, run_at, SYSUTCDATETIME()) AS age_min
        FROM (SELECT store, mode, run_at, ROW_NUMBER() OVER (PARTITION BY store ORDER BY run_at DESC) AS rn
              FROM smoothieking.ring_poll_runs WHERE ok = 1 AND store IS NOT NULL) x
        WHERE rn = 1 AND store IN (${inList})`),
      queryLive<LastRun[]>(`
        SELECT TOP 1 ok, error, DATEDIFF(minute, run_at, SYSUTCDATETIME()) AS age_min
        FROM smoothieking.ring_poll_runs ORDER BY run_at DESC`),
      queryLive<DoorRow[]>(`
        SELECT store, door, minute_of_day
        FROM smoothieking.ring_door_events
        WHERE business_date = '${date}' AND store IN (${inList}) AND action = 'open'
        ORDER BY occurred_at`),
    ])
  } catch (e) {
    // Tables not created yet, or the feed never ran: say so rather than fail the screen.
    const msg = e instanceof Error ? e.message : String(e)
    if (/invalid object name/i.test(msg)) {
      const empty: AlarmPayload = { date, today, now: etNowMinutes(), setUp: false,
        refresh: { asOf: null, asOfDate: null, ageMin: null, stale: true, lastError: 'Ring feed not set up yet (jobs/ring-poller/schema.sql)' },
        stores: stores.map(store => ({ store, modeNow: null, modeNowAsOf: null, firstDisarm: null, lastArm: null, events: [],
          doors: { firstOpen: null, lastOpen: null, opens: [] } })) }
      return Response.json(empty)
    }
    throw e
  }

  const ev = (r: EventRow): AlarmEvent => ({ at: Number(r.minute_of_day), type: r.event_type, by: r.actor_name,
    source: r.actor_source, via: r.detected_via, windowMin: r.window_min == null ? null : Number(r.window_min) })

  const freshest = polls.reduce<PollRow | null>((a, p) => (!a || Number(p.age_min) < Number(a.age_min) ? p : a), null)
  const lastRun = last[0]
  const ageMin = freshest ? Number(freshest.age_min) : null
  const payload: AlarmPayload = {
    date, today, now: etNowMinutes(), setUp: true,
    refresh: {
      asOf: freshest ? Number(freshest.et_min) : null,
      asOfDate: freshest ? isoOf(freshest.et_date) : null,
      ageMin,
      stale: ageMin == null || ageMin > RING_STALE_MINUTES,
      lastError: lastRun && !lastRun.ok ? lastRun.error : null,
    },
    stores: stores.map(store => {
      const mine = events.filter(e => e.store === store).map(ev)
      const poll = polls.find(p => p.store === store)
      const arms = mine.filter(e => e.type.startsWith('armed'))
      const opens = doorRows.filter(r => r.store === store).map(r => ({ at: Number(r.minute_of_day), door: r.door }))
      return {
        store,
        modeNow: poll?.mode ? MODE[poll.mode] ?? null : null,
        modeNowAsOf: poll && isoOf(poll.et_date) === today ? Number(poll.et_min) : null,
        firstDisarm: mine.find(e => e.type === 'disarmed') ?? null,
        lastArm: arms.length ? arms[arms.length - 1] : null,
        events: mine,
        doors: { firstOpen: opens[0] ?? null, lastOpen: opens.length ? opens[opens.length - 1] : null, opens },
      }
    }),
  }
  return Response.json(payload)
}

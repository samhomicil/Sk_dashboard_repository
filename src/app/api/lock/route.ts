import { NextRequest } from 'next/server'
import { queryLive } from '@/lib/db'
import { requireOwner } from '@/lib/owner-guard'
import { dateParams, badRequest } from '@/lib/core/params'
import { etToday, etNowMinutes } from '@/lib/core/dates'
import { STORES, LOCK_STALE_MINUTES } from '@/lib/core/targets'

// THE SCHLAGE LOCK FEED: every lock and unlock of each store's smart lock on a day, who did it
// (the keypad code's name or the app user) and how, and whether it is locked now. Written by
// jobs/lock-poller (every 5 minutes, read only against Schlage); this route only reads.
// Owner-only, like /api/alarm: who opened and who closed is staff monitoring. Live reads
// (queryLive): the poller writes straight to SQL and can't expire the cache.
//
// Times are the lock's own, to the second, so `at` is exact. firstUnlock and lastLock count
// every method; `method` says whether it was from outside (keypad, key, app, one_touch) or
// from inside (thumbturn), which is what tells an opener walking in from someone already in.
// Pines has the only lock (a Schlage Arrive, set up 2026-12); other stores come back lock: null.

export const dynamic = 'force-dynamic'
export const revalidate = 0

const ET = `AT TIME ZONE 'UTC' AT TIME ZONE 'Eastern Standard Time'`

type EventRow = { store: string; minute_of_day: number; event_type: string; method: string | null
  actor_name: string | null; message: string }
type PollRow = { store: string; lock_name: string | null; is_locked: boolean | number | null; is_jammed: boolean | number | null
  battery: number | null; connected: boolean | number | null; et_date: string | Date; et_min: number; age_min: number }
type LastRun = { ok: boolean | number; error: string | null }

/** One lock history entry, minutes after midnight ET (the lock's own time). */
export type LockEvent = { at: number; type: string; method: string | null; by: string | null; message: string }
export type LockPayload = {
  date: string
  today: string
  now: number
  setUp: boolean
  refresh: { asOf: number | null; asOfDate: string | null; ageMin: number | null; stale: boolean; lastError: string | null }
  stores: {
    store: string
    /** the lock's name in the Schlage Home app; null = this store has no lock in the feed */
    lock: string | null
    /** as of the last good poll (asOf); locked null = Schlage couldn't tell, e.g. lock offline */
    now: { locked: boolean | null; jammed: boolean | null; battery: number | null; online: boolean | null; asOf: number | null; asOfDate: string | null } | null
    firstUnlock: LockEvent | null
    lastLock: LockEvent | null
    /** every history entry that day, oldest first: locks, unlocks, jams, bad codes, battery */
    events: LockEvent[]
  }[]
}

const isoOf = (v: string | Date) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10)
const bool = (v: boolean | number | null) => (v == null ? null : Boolean(v))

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

  let events: EventRow[], polls: PollRow[], last: LastRun[]
  try {
    ;[events, polls, last] = await Promise.all([
      queryLive<EventRow[]>(`
        SELECT store, minute_of_day, event_type, method, actor_name, message
        FROM smoothieking.lock_events
        WHERE business_date = '${date}' AND store IN (${inList})
        ORDER BY occurred_at`),
      queryLive<PollRow[]>(`
        SELECT store, lock_name, is_locked, is_jammed, battery, connected,
               CONVERT(date, run_at ${ET}) AS et_date,
               DATEPART(hour, run_at ${ET}) * 60 + DATEPART(minute, run_at ${ET}) AS et_min,
               DATEDIFF(minute, run_at, SYSUTCDATETIME()) AS age_min
        FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY store ORDER BY run_at DESC, id DESC) AS rn
              FROM smoothieking.lock_poll_runs WHERE ok = 1 AND store IS NOT NULL) x
        WHERE rn = 1 AND store IN (${inList})`),
      queryLive<LastRun[]>(`
        SELECT TOP 1 ok, error FROM smoothieking.lock_poll_runs ORDER BY run_at DESC, id DESC`),
    ])
  } catch (e) {
    // Tables not created yet: say so rather than fail the screen.
    const msg = e instanceof Error ? e.message : String(e)
    if (/invalid object name/i.test(msg)) {
      const empty: LockPayload = { date, today, now: etNowMinutes(), setUp: false,
        refresh: { asOf: null, asOfDate: null, ageMin: null, stale: true, lastError: 'Lock feed not set up yet (jobs/lock-poller/setup.sh)' },
        stores: stores.map(store => ({ store, lock: null, now: null, firstUnlock: null, lastLock: null, events: [] })) }
      return Response.json(empty)
    }
    throw e
  }

  // Freshness is judged on the stores that have a lock: Miramar and Margate never poll, and
  // their silence is not the feed being down.
  const freshest = polls.reduce<PollRow | null>((a, p) => (!a || Number(p.age_min) < Number(a.age_min) ? p : a), null)
  const lastRun = last[0]
  const ageMin = freshest ? Number(freshest.age_min) : null
  const ev = (r: EventRow): LockEvent => ({ at: Number(r.minute_of_day), type: r.event_type, method: r.method, by: r.actor_name, message: r.message })

  const payload: LockPayload = {
    date, today, now: etNowMinutes(), setUp: !!lastRun,
    refresh: {
      asOf: freshest ? Number(freshest.et_min) : null,
      asOfDate: freshest ? isoOf(freshest.et_date) : null,
      ageMin,
      stale: ageMin == null || ageMin > LOCK_STALE_MINUTES,
      lastError: !lastRun ? 'Lock feed not set up yet (jobs/lock-poller/setup.sh)' : !lastRun.ok ? lastRun.error : null,
    },
    stores: stores.map(store => {
      const poll = polls.find(p => p.store === store)
      const mine = events.filter(e => e.store === store).map(ev)
      const locks = mine.filter(e => e.type === 'locked')
      return {
        store,
        lock: poll?.lock_name ?? null,
        now: poll ? { locked: bool(poll.is_locked), jammed: bool(poll.is_jammed), battery: poll.battery == null ? null : Number(poll.battery),
          online: bool(poll.connected), asOf: Number(poll.et_min), asOfDate: isoOf(poll.et_date) } : null,
        firstUnlock: mine.find(e => e.type === 'unlocked') ?? null,
        lastLock: locks.length ? locks[locks.length - 1] : null,
        events: mine,
      }
    }),
  }
  return Response.json(payload)
}

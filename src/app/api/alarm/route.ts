import { NextRequest } from 'next/server'
import { requireOwner } from '@/lib/owner-guard'
import { dateParams, badRequest } from '@/lib/core/params'
import { etToday } from '@/lib/core/dates'
import { STORES } from '@/lib/core/targets'
import { readAlarm } from '@/lib/core/alarm'

// THE RING ALARM FEED for the owner screen and the pulse_alarm connector tool: when each
// store's doors opened on a day, and its alarm mode and every arm and disarm. The read lives
// in lib/core/alarm.ts, shared with /api/hub/doors (the Nexus opening alert). Owner-only: it
// says when the store was opened and closed, which is staff monitoring, not a manager surface.

export type { AlarmEvent, DoorOpen, AlarmPayload } from '@/lib/core/alarm'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(req: NextRequest) {
  const gate = await requireOwner(); if (gate) return gate

  const sp = req.nextUrl.searchParams
  const d = dateParams(sp, ['date']); if (d instanceof Response) return d
  const date = d.date || etToday()
  const want = sp.get('store') || 'all'
  const keys: string[] = STORES.map(s => s.key)
  if (want !== 'all' && !keys.includes(want)) return badRequest(`store must be all or one of ${keys.join(', ')}`)

  return Response.json(await readAlarm(date, want === 'all' ? keys : [want]))
}

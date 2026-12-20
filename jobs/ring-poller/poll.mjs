// RING POLLER — one run, every 5 minutes (Azure Container Apps job "ring-poller").
//
// Reads each store's Ring Alarm mode and recent alarm history and writes them to Azure SQL
// (schema.sql). Pulse's /api/alarm and the pulse_alarm tool read those tables; nothing in
// Pulse talks to Ring directly.
//
// READ ONLY. This file may call exactly three things on Ring: getLocations, getAlarmMode and
// getHistory. Never setAlarmMode, disarm, armHome, armAway, soundSiren, silenceSiren or any
// camera call: the token can do anything Sam's Ring account can, and Pulse only watches.
// `npm run check` in the app repo fails if any of those names appears in this folder.
//
// ring-client-api is unofficial. Ring restricts refresh tokens so they expire shortly after
// use: every new token the library hands back is saved before the run ends, or the next run
// can't sign in. One poller only (the job's parallelism is 1), so two runs never share a token.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import sql from 'mssql'
import { RingApi } from 'ring-client-api'

const STORES = ['pines', 'miramar', 'margate']
const MODE_EVENT = { none: 'disarmed', some: 'armed_home', all: 'armed_away' }
const RING_TIMEOUT_MS = 45_000

const env = (k, required = true) => {
  const v = process.env[k]
  if (required && !v) throw new Error(`${k} is not set`)
  return v
}

// ── time: Ring and SQL in UTC, Pulse in America/New_York minutes ─────────────────────
const etFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
function etParts(d) {
  const p = Object.fromEntries(etFmt.formatToParts(d).map(x => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) }
}

// ── token at rest: AES-256-GCM, key from the RING_TOKEN_KEY secret (32 bytes, base64) ─
function tokenKey() {
  const k = Buffer.from(env('RING_TOKEN_KEY'), 'base64')
  if (k.length !== 32) throw new Error('RING_TOKEN_KEY must be 32 bytes, base64')
  return k
}
function seal(token) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', tokenKey(), iv)
  const body = Buffer.concat([c.update(token, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')
}
function unseal(b64) {
  const buf = Buffer.from(b64, 'base64')
  const d = createDecipheriv('aes-256-gcm', tokenKey(), buf.subarray(0, 12))
  d.setAuthTag(buf.subarray(12, 28))
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')
}

const withTimeout = (p, what) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), RING_TIMEOUT_MS)),
])
const isAuthError = e => /refresh token|invalid_grant|unauthori[sz]ed|\b401\b|2fa|two.factor/i.test(String(e?.message ?? e))
const short = e => String(e?.message ?? e).slice(0, 1000)

// ── doors: a contact sensor's "fault" is the door opening, "clear" is it closing ─────────
// Shape read off Margate's real history (2026-12-19): body[0].general.v2.deviceType is
// 'sensor.contact', body[0].impulse.v1[].impulseType is 'fault' or 'clear', the sensor's
// name and room are in body[0].context.v1, Ring's time and id in context. Back Door is named
// for its door; the front one is "Contact Sensor 61711" in room "Front Door", so a generic
// sensor name falls back to the room.
const HISTORY_LIMIT = 200
const titleCase = s => String(s).trim().toLowerCase().replace(/\b\w/g, c => c.toUpperCase())
function doorEvent(item) {
  const ctx = item?.context ?? {}
  const body = Array.isArray(item?.body) ? item.body[0] : null
  if (body?.general?.v2?.deviceType !== 'sensor.contact') return null
  const impulses = (body?.impulse?.v1 ?? []).map(i => i?.impulseType)
  const action = impulses.includes('fault') ? 'open' : impulses.includes('clear') ? 'close' : null
  const ts = Number(ctx.eventOccurredTsMs)
  if (!action || !ctx.eventId || !Number.isFinite(ts)) return null
  const v1 = body?.context?.v1 ?? {}
  const device = v1.deviceName ?? ctx.affectedEntityName ?? null
  const named = device && !/^contact sensor\b/i.test(device) ? device : null
  return { eventId: String(ctx.eventId), door: titleCase(named ?? v1.roomName ?? device ?? 'Door'), device, action, at: new Date(ts) }
}

// ── store mapping: RING_LOCATION_STORES='{"<location id>":"margate"}', else by name ─────
function storeFor(location) {
  const map = process.env.RING_LOCATION_STORES ? JSON.parse(process.env.RING_LOCATION_STORES) : {}
  if (map[location.id]) return map[location.id]
  const n = String(location.name ?? '').toLowerCase()
  return STORES.find(s => n.includes(s)) ?? null
}

async function main() {
  const pool = await sql.connect({
    server: env('AZURE_SQL_SERVER'),
    database: process.env.AZURE_SQL_DATABASE ?? 'master',
    user: env('AZURE_SQL_USER'),
    password: env('AZURE_SQL_PASSWORD'),
    options: { encrypt: true, trustServerCertificate: false },
  })
  const now = new Date()
  const logRun = (store, locationId, mode, ok, error) => pool.request()
    .input('run_at', sql.DateTime2(0), now).input('store', sql.VarChar(16), store)
    .input('loc', sql.VarChar(64), locationId).input('mode', sql.VarChar(8), mode)
    .input('ok', sql.Bit, ok).input('error', sql.NVarChar(1000), error)
    .query(`INSERT INTO smoothieking.ring_poll_runs (run_at, store, location_id, mode, ok, error)
            VALUES (@run_at, @store, @loc, @mode, @ok, @error)`)

  // 1) the token: the saved one, or RING_REFRESH_TOKEN on the first run or after a re-auth
  const auth = (await pool.request().query(
    'SELECT token_enc, auth_failed_at FROM smoothieking.ring_auth WHERE id = 1')).recordset[0]
  const fresh = process.env.RING_REFRESH_TOKEN
  let refreshToken
  if (fresh && (!auth || auth.auth_failed_at)) refreshToken = fresh
  else if (auth && !auth.auth_failed_at) refreshToken = unseal(auth.token_enc)
  else {
    // No token yet, or Ring rejected the saved one and no new one has been set: don't keep knocking.
    await logRun(null, null, null, false, auth
      ? 'paused: Ring rejected the token. Run ring-auth-cli and set RING_REFRESH_TOKEN on the job.'
      : 'not set up: run ring-auth-cli and set RING_REFRESH_TOKEN on the job.')
    await pool.close()
    return
  }

  const saveToken = token => pool.request()
    .input('t', sql.NVarChar(sql.MAX), seal(token)).input('at', sql.DateTime2(0), new Date())
    .query(`MERGE smoothieking.ring_auth AS t USING (SELECT 1 AS id) AS s ON t.id = s.id
            WHEN MATCHED THEN UPDATE SET token_enc = @t, updated_at = @at, auth_failed_at = NULL, last_error = NULL
            WHEN NOT MATCHED THEN INSERT (id, token_enc, updated_at) VALUES (1, @t, @at);`)
  if (refreshToken === fresh) await saveToken(fresh)

  const ring = new RingApi({ refreshToken, controlCenterDisplayName: 'Pulse' })
  const saves = []
  ring.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => { saves.push(saveToken(newRefreshToken)) })

  try {
    const locations = (await withTimeout(ring.getLocations(), 'getLocations')).filter(l => l.hasAlarmBaseStation)
    if (!locations.length) await logRun(null, null, null, false, 'no Ring location with an alarm base station')

    for (const location of locations) {
      const store = storeFor(location)
      if (!store) { await logRun(null, location.id, null, false, `unmapped Ring location "${location.name}"`); continue }
      try {
        // 2) mode now, and an event if it changed since the last good poll
        const mode = await withTimeout(location.getAlarmMode(), 'getAlarmMode')
        const prev = (await pool.request().input('store', sql.VarChar(16), store).query(
          `SELECT TOP 1 mode, run_at FROM smoothieking.ring_poll_runs
           WHERE store = @store AND ok = 1 AND mode IS NOT NULL ORDER BY run_at DESC`)).recordset[0]
        if (prev && prev.mode !== mode && MODE_EVENT[mode]) {
          const et = etParts(now)
          await pool.request()
            .input('store', sql.VarChar(16), store).input('loc', sql.VarChar(64), location.id)
            .input('at', sql.DateTime2(0), now).input('from', sql.DateTime2(0), prev.run_at)
            .input('bd', sql.Date, et.date).input('mod', sql.Int, et.minute)
            .input('type', sql.VarChar(16), MODE_EVENT[mode])
            .input('fm', sql.VarChar(8), prev.mode).input('tm', sql.VarChar(8), mode)
            .query(`INSERT INTO smoothieking.ring_alarm_events
                      (store, location_id, occurred_at, window_from, business_date, minute_of_day, event_type, from_mode, to_mode, detected_via)
                    VALUES (@store, @loc, @at, @from, @bd, @mod, @type, @fm, @tm, 'poll')`)
        }

        // 3) Ring's own alarm history, kept whole for the parser that adds names (README).
        //    The lobby motion sensor fills it fast (50 events in 85 minutes on 2026-12-19), so
        //    ask for HISTORY_LIMIT: a door opening must still be in the page if a few polls fail.
        const history = await withTimeout(location.getHistory({ limit: HISTORY_LIMIT, category: 'alarm' }), 'getHistory')
        for (const item of Array.isArray(history) ? history : []) {
          const payload = JSON.stringify(item)
          const hash = createHash('sha256').update(payload).digest('hex')
          await pool.request()
            .input('h', sql.Char(64), hash).input('store', sql.VarChar(16), store)
            .input('loc', sql.VarChar(64), location.id).input('p', sql.NVarChar(sql.MAX), payload)
            .input('at', sql.DateTime2(0), now)
            .query(`IF NOT EXISTS (SELECT 1 FROM smoothieking.ring_history_raw WHERE hash = @h)
                    INSERT INTO smoothieking.ring_history_raw (hash, store, location_id, payload, first_seen)
                    VALUES (@h, @store, @loc, @p, @at)`)

          // 4) door openings and closings, at Ring's own time (Margate never arms, so these are
          //    its open and close signal)
          const door = doorEvent(item)
          if (door) {
            const et = etParts(door.at)
            await pool.request()
              .input('id', sql.VarChar(64), door.eventId).input('store', sql.VarChar(16), store)
              .input('loc', sql.VarChar(64), location.id).input('door', sql.NVarChar(64), door.door)
              .input('dev', sql.NVarChar(64), door.device).input('act', sql.VarChar(8), door.action)
              .input('at', sql.DateTime2(3), door.at).input('bd', sql.Date, et.date).input('mod', sql.Int, et.minute)
              .query(`IF NOT EXISTS (SELECT 1 FROM smoothieking.ring_door_events WHERE event_id = @id)
                      INSERT INTO smoothieking.ring_door_events
                        (event_id, store, location_id, door, device_name, action, occurred_at, business_date, minute_of_day)
                      VALUES (@id, @store, @loc, @door, @dev, @act, @at, @bd, @mod)`)
          }
        }

        await logRun(store, location.id, mode, true, null)
      } catch (e) {
        await logRun(store, location.id, null, false, short(e))
        if (isAuthError(e)) throw e
      }
    }
  } catch (e) {
    if (isAuthError(e)) {
      await pool.request().input('at', sql.DateTime2(0), new Date()).input('err', sql.NVarChar(1000), short(e))
        .query('UPDATE smoothieking.ring_auth SET auth_failed_at = @at, last_error = @err WHERE id = 1')
    }
    await logRun(null, null, null, false, short(e))
    process.exitCode = 1
  } finally {
    await Promise.allSettled(saves)     // a rotated token must be on disk before we go
    ring.disconnect()
    await pool.close()
  }
}

main().catch(e => { console.error(short(e)); process.exit(1) })

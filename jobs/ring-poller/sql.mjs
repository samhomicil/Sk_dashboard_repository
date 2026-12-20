// Setup helper for setup.sh (not part of the job): `node sql.mjs schema` creates the Ring
// tables from schema.sql; `node sql.mjs status` prints the last polls. Connection from env:
// SQL_SERVER, SQL_DB, SQL_USER, SQL_PW (the password comes from setup.sh's hidden prompt).
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import sql from 'mssql'

const pool = await sql.connect({
  server: process.env.SQL_SERVER, database: process.env.SQL_DB ?? 'master',
  user: process.env.SQL_USER, password: process.env.SQL_PW,
  options: { encrypt: true, trustServerCertificate: false },
})

try {
  if (process.argv[2] === 'schema') {
    const src = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8')
      .split('\n').filter(l => !l.trim().startsWith('--')).join('\n')
    // one statement per "IF ..." block, so each CREATE INDEX runs after its table exists
    for (const chunk of src.split(/\n(?=IF )/).map(c => c.trim()).filter(Boolean)) await pool.request().batch(chunk)
    const t = await pool.request().query(
      "SELECT name FROM sys.tables WHERE schema_id = SCHEMA_ID('smoothieking') AND name LIKE 'ring[_]%' ORDER BY name")
    console.log('   tables:', t.recordset.map(r => r.name).join(', '))
  } else if (process.argv[2] === 'status') {
    const r = await pool.request().query(
      'SELECT TOP 5 run_at, store, mode, ok, error FROM smoothieking.ring_poll_runs ORDER BY run_at DESC')
    if (!r.recordset.length) console.log("   no poll yet: check the job's execution log in the Azure portal")
    for (const x of r.recordset)
      console.log('  ', x.run_at.toISOString(), x.store ?? '-', x.mode ?? '-', x.ok ? 'ok' : 'FAILED', x.error ?? '')
    const a = await pool.request().query('SELECT COUNT(*) AS n FROM smoothieking.ring_auth')
    console.log('   token saved:', a.recordset[0].n ? 'yes' : 'no')
  } else {
    console.log('usage: node sql.mjs schema|status')
  }
} finally {
  await pool.close()
}

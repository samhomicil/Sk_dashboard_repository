import { createHash } from 'crypto'
import { mayConnect, RESOURCE_AUDIENCE } from '@/lib/mcp/identity'
import { sign, verify, TTL, connectorEnabled } from '@/lib/mcp/tokens'
import { corsHeaders } from '@/lib/mcp/urls'

/**
 * POST /api/oauth/token — the Pulse connector's token endpoint (public client, PKCE).
 *
 *   authorization_code  the 5-minute code from /api/oauth/authorize, with the PKCE verifier
 *                       whose SHA-256 is the challenge the code was bound to, the same
 *                       client_id and the same redirect_uri.
 *   refresh_token       a 60-day refresh token for the same client; the person must still
 *                       be an owner on Pulse's lists, and a new pair is issued each time.
 *
 * Outside the proxy's session gate (api/oauth/): the code, the verifier and the signature are
 * the credentials. Every error is the OAuth error body, never a hint of which check failed.
 */
export const dynamic = 'force-dynamic'

const err = (error: string, status = 400) =>
  Response.json({ error }, { status, headers: corsHeaders })

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

async function issue(email: string, clientId: string, scope: string) {
  const [access, refresh] = await Promise.all([
    sign('access', { sub: email, aud: RESOURCE_AUDIENCE, client_id: clientId, scope }, TTL.access),
    sign('refresh', { sub: email, client_id: clientId, scope }, TTL.refresh),
  ])
  return Response.json({
    access_token: access, token_type: 'Bearer', expires_in: TTL.access,
    refresh_token: refresh, scope,
  }, { headers: corsHeaders })
}

export async function POST(req: Request) {
  if (!connectorEnabled()) return err('temporarily_unavailable', 503)
  const type = req.headers.get('content-type') ?? ''
  let p: URLSearchParams
  if (type.includes('application/json')) {
    const j = await req.json().catch(() => ({})) as Record<string, unknown>
    p = new URLSearchParams(Object.entries(j).map(([k, v]) => [k, String(v ?? '')]))
  } else {
    p = new URLSearchParams(await req.text().catch(() => ''))
  }
  const grant = p.get('grant_type')
  const clientId = p.get('client_id') ?? ''

  if (grant === 'authorization_code') {
    const c = await verify<{ sub?: string; client_id?: string; redirect_uri?: string; cc?: string; scope?: string }>('code', p.get('code'))
    const verifier = p.get('code_verifier') ?? ''
    if (!c?.sub || !c.cc || !verifier) return err('invalid_grant')
    if (c.client_id !== clientId || c.redirect_uri !== (p.get('redirect_uri') ?? '')) return err('invalid_grant')
    if (b64url(createHash('sha256').update(verifier).digest()) !== c.cc) return err('invalid_grant')
    if (!mayConnect(c.sub)) return err('invalid_grant')
    console.info(JSON.stringify({ mcp: 'token', grant, who: c.sub }))
    return issue(c.sub, clientId, c.scope ?? 'pulse.read')
  }

  if (grant === 'refresh_token') {
    const r = await verify<{ sub?: string; client_id?: string; scope?: string }>('refresh', p.get('refresh_token'))
    if (!r?.sub || r.client_id !== clientId || !mayConnect(r.sub)) return err('invalid_grant')
    return issue(r.sub, clientId, r.scope ?? 'pulse.read')
  }

  return err('unsupported_grant_type')
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders })
}

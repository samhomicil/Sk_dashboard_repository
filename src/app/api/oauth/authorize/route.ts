import { auth } from '@/auth'
import { withParams } from '@/lib/mcp/authorize'
import { mayConnect } from '@/lib/mcp/identity'
import { sign, verify, TTL } from '@/lib/mcp/tokens'
import { publicOrigin } from '@/lib/mcp/urls'

/**
 * POST /api/oauth/authorize — the Allow / Cancel on the consent screen (/oauth/authorize).
 *
 * Outside the proxy's session gate (matcher entry api/oauth/), so it checks the session
 * itself: the signed-in person must be the one the consent ticket was issued to, and still an
 * owner. The ticket was issued only after the client and its redirect URI were verified, so
 * the redirect below can only go to Claude. Allow returns a 5-minute authorization code bound
 * to this person, this client, this redirect URI and the PKCE challenge.
 */
export const dynamic = 'force-dynamic'

type Ticket = { sub?: string; client_id?: string; redirect_uri?: string; state?: string; cc?: string; scope?: string }

export async function POST(req: Request) {
  const origin = publicOrigin(req)
  const form = await req.formData().catch(() => null)
  const t = await verify<Ticket>('consent', String(form?.get('ticket') ?? ''))
  if (!t?.sub || !t.redirect_uri || !t.client_id || !t.cc) {
    return new Response('This sign-in page expired. Start again from Claude.', { status: 400 })
  }
  const email = (await auth().catch(() => null))?.user?.email?.toLowerCase() ?? null
  if (!email || email !== t.sub.toLowerCase() || !mayConnect(email)) {
    return new Response('Signed in as someone else, or not an owner. Start again from Claude.', { status: 403 })
  }
  if (form?.get('decision') !== 'allow') {
    return Response.redirect(withParams(t.redirect_uri, { error: 'access_denied', state: t.state ?? '', iss: origin }), 303)
  }
  const code = await sign('code', { sub: email, client_id: t.client_id, redirect_uri: t.redirect_uri, cc: t.cc, scope: t.scope }, TTL.code)
  console.info(JSON.stringify({ mcp: 'authorized', who: email, client: t.client_id.slice(0, 60) }))
  return Response.redirect(withParams(t.redirect_uri, { code, state: t.state ?? '', iss: origin }), 303)
}

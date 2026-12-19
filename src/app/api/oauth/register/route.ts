import { registerClient } from '@/lib/mcp/clients'
import { connectorEnabled } from '@/lib/mcp/tokens'
import { corsHeaders } from '@/lib/mcp/urls'

/**
 * POST /api/oauth/register — Dynamic Client Registration (RFC 7591) for the Pulse connector.
 * Public by design (the proxy matcher leaves /api/oauth/ out of the session gate): registering
 * grants nothing. The client_id it returns is a signed note of the redirect URIs, and those
 * must be Claude's own callbacks or a loopback address (lib/mcp/clients.ts), so a code can
 * only ever be handed to Claude. Signing in still needs an owner's Google login.
 */
export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  if (!connectorEnabled()) return Response.json({ error: 'temporarily_unavailable' }, { status: 503, headers: corsHeaders })
  let body: unknown
  try { body = await req.json() } catch { body = null }
  const r = await registerClient(body)
  if ('error' in r) {
    return Response.json({ error: 'invalid_redirect_uri', error_description: r.error }, { status: 400, headers: corsHeaders })
  }
  return Response.json({
    client_id: r.clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: r.name,
    redirect_uris: r.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, { status: 201, headers: corsHeaders })
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders })
}

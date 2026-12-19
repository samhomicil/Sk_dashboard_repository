import { publicOrigin, corsHeaders } from '@/lib/mcp/urls'

// RFC 8414 metadata for Pulse as the Pulse connector's authorization server. Public by design
// (the proxy matcher leaves /.well-known/ out of the session gate); it holds no secrets.
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const o = publicOrigin(req)
  return Response.json({
    issuer: o,
    authorization_endpoint: `${o}/oauth/authorize`,
    token_endpoint: `${o}/api/oauth/token`,
    registration_endpoint: `${o}/api/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['pulse.read'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }, { headers: corsHeaders })
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders })
}

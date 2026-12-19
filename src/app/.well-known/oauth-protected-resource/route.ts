import { generateProtectedResourceMetadata } from 'mcp-handler'
import { publicOrigin, corsHeaders, MCP_PATH } from '@/lib/mcp/urls'

// RFC 9728 metadata for the Pulse connector (/api/mcp): which authorization server issues
// its tokens. Served here and at the path-specific URL beside it; public, no secrets.
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const o = publicOrigin(req)
  return Response.json(generateProtectedResourceMetadata({
    authServerUrls: [o],
    resourceUrl: `${o}${MCP_PATH}`,
    additionalMetadata: { scopes_supported: ['pulse.read'], resource_name: 'Pulse' },
  }), { headers: corsHeaders })
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders })
}

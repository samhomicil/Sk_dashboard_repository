import 'server-only'
import { getPublicOrigin } from 'mcp-handler'

/**
 * The connector's public origin: the issuer of every token and the base of every URL in the
 * OAuth metadata. Production pins AUTH_URL (see README, "the canonical URL matters"), so tokens
 * and metadata always name https://sk-dashboard-delta.vercel.app even when a request arrives
 * on a per-build vercel.app host. Locally it is the request's own origin.
 */
export function publicOrigin(req: Request): string {
  const pinned = process.env.AUTH_URL?.trim()
  if (pinned) {
    try { return new URL(pinned).origin } catch { /* fall through */ }
  }
  return getPublicOrigin(req)
}

export const MCP_PATH = '/api/mcp'
export const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource/api/mcp'

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
  'Cache-Control': 'no-store',
}

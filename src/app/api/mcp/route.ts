import { createMcpHandler, withMcpAuth } from 'mcp-handler'
import { callerFromToken, runAsCaller, type McpCaller } from '@/lib/mcp/identity'
import { registerTools, INSTRUCTIONS } from '@/lib/mcp/tools'
import { RESOURCE_METADATA_PATH } from '@/lib/mcp/urls'

/**
 * /api/mcp — THE PULSE CONNECTOR (MCP, Streamable HTTP). Claude, Duet and the Claude app
 * connect here and read Pulse's screens as the signed-in owner (approved plan, Sam 2026-12-19).
 *
 * Outside the proxy's session gate (matcher entry `api/mcp$`): the bearer token is the only
 * credential, verified on every request by withMcpAuth -> callerFromToken (signature, expiry,
 * audience, and the person is STILL an owner on Pulse's lists). No token, or a bad one, gets
 * a 401 pointing at the OAuth metadata, which is how Claude knows to sign in.
 *
 * Each verified request runs inside runAsCaller, which is what lets the screens' own gates
 * (requireOwner, currentScope) accept the owner while a tool runs their route in-process.
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

const mcp = createMcpHandler(server => registerTools(server), {
  serverInfo: { name: 'pulse', version: '1.0.0' },
  instructions: INSTRUCTIONS,
})

const handler = withMcpAuth(
  async (req: Request) => {
    const caller = req.auth?.extra?.caller as McpCaller | undefined
    if (!caller) return Response.json({ error: 'unauthorized' }, { status: 401 })
    return runAsCaller(caller, () => mcp(req))
  },
  async (_req: Request, token?: string) => {
    const caller = await callerFromToken(token)
    if (!caller || !token) return undefined
    return { token, clientId: caller.clientId, scopes: ['pulse.read'], extra: { caller } }
  },
  { required: true, resourceMetadataPath: RESOURCE_METADATA_PATH },
)

export { handler as GET, handler as POST }

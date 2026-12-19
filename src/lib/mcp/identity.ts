import 'server-only'
import { isAllowed, isOwner } from '@/auth'
import { verify } from './tokens'
import type { McpCaller } from './context'
export { runAsCaller, currentCaller, type McpCaller } from './context'

/**
 * Who is calling through the Pulse connector.
 *
 * PHASE 1 IS OWNERS ONLY (Sam, 2026-12-19: managers are an open decision). Every check here
 * is re-run on each request, not just at sign-in, so taking someone off ALLOWED_EMAILS or
 * OWNER_EMAILS in Vercel cuts them off on their next call, whatever token they hold.
 *
 * The caller's identity lives in an AsyncLocalStorage (./context.ts) for the length of ONE
 * /api/mcp request. lib/agentAuth.ts reads it, so the screens' own gates (requireOwner,
 * currentScope) accept the caller as an owner while a tool runs their route in-process.
 * Outside that request the connector's token is worth nothing: presenting it to any other
 * Pulse URL gets a 401, so a leaked token can't be turned against the rest of the app.
 */

export const RESOURCE_AUDIENCE = 'pulse-mcp'

/** Who may use the connector at all (re-checked on every request). */
export function mayConnect(email: string | null | undefined): boolean {
  return Boolean(email) && isAllowed(email) && isOwner(email)
}

/** Verify a connector access token and the person behind it, or null. */
export async function callerFromToken(token: string | undefined): Promise<McpCaller | null> {
  const c = await verify<{ sub?: string; aud?: string; client_id?: string }>('access', token)
  if (!c?.sub || c.aud !== RESOURCE_AUDIENCE || !mayConnect(c.sub)) return null
  return { email: c.sub.toLowerCase(), clientId: c.client_id ?? '' }
}

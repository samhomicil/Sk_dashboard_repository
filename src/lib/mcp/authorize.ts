import 'server-only'
import { resolveClient, redirectAllowed, type Client } from './clients'
import { MCP_PATH } from './urls'

/**
 * The checks on an authorization request, shared by the consent page (GET /oauth/authorize)
 * and the decision it posts (POST /api/oauth/authorize).
 *
 * Order matters (RFC 6749 §4.1.2.1): until the client and its redirect URI are proven, an
 * error is shown on Pulse's own page and never sent to the redirect URI, so a forged link
 * can't bounce someone to an address of its choosing.
 */

export type AuthzRequest = {
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  scope: string
}

export type AuthzCheck =
  | { ok: true; req: AuthzRequest; client: Client }
  | { ok: false; error: string; redirect?: string }

/** Where to send an error once the redirect URI is known to be good. */
export function withParams(uri: string, params: Record<string, string>): string {
  const u = new URL(uri)
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v)
  return u.toString()
}

export async function checkAuthorize(p: Record<string, string | undefined>, origin: string): Promise<AuthzCheck> {
  const clientId = p.client_id ?? ''
  const redirectUri = p.redirect_uri ?? ''
  const client = clientId ? await resolveClient(clientId) : null
  if (!client) return { ok: false, error: 'This app isn’t one Pulse connects to.' }
  if (!redirectUri || !redirectAllowed(redirectUri) || !client.redirectUris.includes(redirectUri)) {
    return { ok: false, error: 'This sign-in link has an address Pulse doesn’t send sign-ins to.' }
  }
  const state = p.state ?? ''
  const fail = (error: string, description: string) =>
    ({ ok: false as const, error: description, redirect: withParams(redirectUri, { error, error_description: description, state, iss: origin }) })
  if (p.response_type !== 'code') return fail('unsupported_response_type', 'Only the authorization code flow is supported.')
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return fail('invalid_request', 'PKCE with S256 is required.')
  if (p.resource && p.resource.replace(/\/$/, '') !== `${origin}${MCP_PATH}`) return fail('invalid_target', 'Unknown resource.')
  return {
    ok: true,
    client,
    req: { clientId, redirectUri, state, codeChallenge: p.code_challenge, scope: p.scope || 'pulse.read' },
  }
}

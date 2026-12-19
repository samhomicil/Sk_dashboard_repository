import 'server-only'
import { sign, verify } from './tokens'

/**
 * Which apps may connect, and where their sign-in may land.
 *
 * Two ways a client can identify itself, both supported:
 *   - a Client ID Metadata Document (the 2026-07-28 MCP spec): `client_id` is an https URL
 *     that serves the client's own JSON (name, redirect_uris). Only Anthropic's hosts are
 *     accepted, so the connector is Claude's and nobody else's.
 *   - Dynamic Client Registration (the 2025 spec, still used by some Claude apps): the client
 *     POSTs its redirect URIs to /api/oauth/register and gets back a `client_id` that is a
 *     signed note of them (nothing stored).
 *
 * Either way a redirect URI must be one of Claude's own callbacks, or a loopback address on
 * the user's own computer (Claude Code and desktop apps sign in through one, per RFC 8252).
 * So an authorization code can only ever be handed to Claude.
 */

/** Hosts whose client metadata documents are trusted. */
const CLIENT_HOSTS = ['claude.ai', 'claude.com', 'anthropic.com']
const hostOk = (h: string) => CLIENT_HOSTS.some(x => h === x || h.endsWith(`.${x}`))

/** Claude's sign-in callbacks, plus any extra the deploy names (comma-separated). */
const CALLBACKS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  ...(process.env.MCP_EXTRA_REDIRECTS ?? '').split(',').map(s => s.trim()).filter(Boolean),
])

export function redirectAllowed(uri: string): boolean {
  if (CALLBACKS.has(uri)) return true
  try {
    const u = new URL(uri)
    // Loopback for native apps: any port, http only, never a hostname that could resolve elsewhere.
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]')
  } catch {
    return false
  }
}

/** Where the sign-in lands, in words for the consent screen. */
export function redirectLabel(uri: string): string {
  try {
    const u = new URL(uri)
    return u.protocol === 'http:' ? 'an app on this computer' : u.hostname
  } catch {
    return 'an unknown address'
  }
}

export type Client = { clientId: string; name: string; redirectUris: string[] }

// ── Dynamic Client Registration ─────────────────────────────────────────────────

export async function registerClient(body: unknown): Promise<Client | { error: string }> {
  const b = (body ?? {}) as { redirect_uris?: unknown; client_name?: unknown }
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u): u is string => typeof u === 'string') : []
  if (!uris.length) return { error: 'redirect_uris is required' }
  const bad = uris.filter(u => !redirectAllowed(u))
  if (bad.length) return { error: `redirect_uri not allowed: ${bad.join(', ')}` }
  const name = typeof b.client_name === 'string' && b.client_name.trim() ? b.client_name.trim().slice(0, 80) : 'Claude'
  const clientId = 'dcr.' + await sign('client', { name, redirect_uris: uris })
  return { clientId, name, redirectUris: uris }
}

// ── Resolving a client_id at authorize time ─────────────────────────────────────

type MetadataDoc = { client_id?: string; client_name?: string; redirect_uris?: unknown }

/** The client behind a client_id, or null when it is not one Pulse accepts. */
export async function resolveClient(clientId: string): Promise<Client | null> {
  if (clientId.startsWith('dcr.')) {
    const c = await verify<{ name?: string; redirect_uris?: string[] }>('client', clientId.slice(4))
    if (!c?.redirect_uris?.length) return null
    return { clientId, name: c.name ?? 'Claude', redirectUris: c.redirect_uris.filter(redirectAllowed) }
  }
  let url: URL
  try { url = new URL(clientId) } catch { return null }
  if (url.protocol !== 'https:' || !hostOk(url.hostname)) return null
  try {
    const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000), redirect: 'error' })
    if (!r.ok) return null
    const text = await r.text()
    if (text.length > 20_000) return null
    const doc = JSON.parse(text) as MetadataDoc
    // The document must name itself: a URL serving someone else's id is refused.
    if (doc.client_id !== clientId) return null
    const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === 'string') : []
    return { clientId, name: (doc.client_name ?? 'Claude').slice(0, 80), redirectUris: uris.filter(redirectAllowed) }
  } catch {
    return null
  }
}

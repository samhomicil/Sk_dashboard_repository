import 'server-only'
import { SignJWT, jwtVerify, type JWTPayload } from 'jose'

/**
 * PULSE CONNECTOR — the tokens Pulse issues to Claude (it is its own OAuth authorization
 * server, with sign-in delegated to the existing Google login).
 *
 * Stateless on purpose: authorization codes, access tokens, refresh tokens and registered
 * clients are all short JWTs signed with MCP_TOKEN_SECRET (HS256), so nothing new has to be
 * stored. Rotating that secret revokes every token at once. Each kind carries its own `typ`
 * and is refused anywhere else, so a refresh token can never be used as an access token.
 *
 * Fails closed: with MCP_TOKEN_SECRET unset or under 32 characters, nothing is issued and
 * nothing verifies.
 */

const MIN_SECRET = 32

export const TTL = {
  code: 5 * 60,              // authorization code
  consent: 10 * 60,          // the consent form's anti-forgery ticket
  access: 60 * 60,           // what Claude sends with each tool call
  refresh: 60 * 24 * 3600,   // 60 days; Claude refreshes the access token with it
} as const

export type TokenKind = 'code' | 'access' | 'refresh' | 'client' | 'consent'

function key(): Uint8Array | null {
  const s = process.env.MCP_TOKEN_SECRET ?? ''
  return s.length >= MIN_SECRET ? new TextEncoder().encode(s) : null
}

export const connectorEnabled = () => key() !== null

export async function sign(kind: TokenKind, claims: JWTPayload, ttlSeconds?: number): Promise<string> {
  const k = key()
  if (!k) throw new Error('MCP_TOKEN_SECRET is not set (32+ characters)')
  const jwt = new SignJWT({ ...claims, typ: kind }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
  if (ttlSeconds) jwt.setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
  return jwt.sign(k)
}

/** The claims of a valid token of this kind, or null (bad signature, expired, wrong kind). */
export async function verify<T extends JWTPayload = JWTPayload>(kind: TokenKind, token: string | null | undefined): Promise<T | null> {
  const k = key()
  if (!k || !token) return null
  try {
    const { payload } = await jwtVerify(token, k, { algorithms: ['HS256'] })
    return payload.typ === kind ? (payload as T) : null
  } catch {
    return null
  }
}

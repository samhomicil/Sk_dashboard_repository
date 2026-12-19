import type { ReactNode } from 'react'
import { headers } from 'next/headers'
import { auth, isOwner } from '@/auth'
import { Page, PageBar, TakeCard } from '@/components/design/shell'
import { checkAuthorize } from '@/lib/mcp/authorize'
import { redirectLabel } from '@/lib/mcp/clients'
import { mayConnect } from '@/lib/mcp/identity'
import { sign, TTL, connectorEnabled } from '@/lib/mcp/tokens'
import { publicOrigin } from '@/lib/mcp/urls'
import { scopeFor } from '@/lib/storeAccess'
import './authorize.css'

// CONNECT PULSE TO CLAUDE — the consent screen of the Pulse connector's sign-in (approved
// mock-up, Sam 2026-12-19). Session-gated by proxy.ts like every page, so someone signed out
// is sent through the usual Google sign-in first and comes back here. The decision posts to
// /api/oauth/authorize with a short signed ticket bound to this person and this request.
export const dynamic = 'force-dynamic'

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const p = await searchParams
  const h = await headers()
  const origin = publicOrigin(new Request(`http://${h.get('host') ?? 'localhost'}`, { headers: h }))
  const email = (await auth().catch(() => null))?.user?.email ?? null

  const shell = (body: ReactNode) => (
    <Page>
      <div className="sk-oauth">
        <PageBar eyebrow="Hispaniola Wellness" title="Connect Pulse to Claude" />
        {body}
      </div>
    </Page>
  )

  if (!connectorEnabled()) {
    return shell(<TakeCard tone="bad" label="Not set up" headline="The Pulse connector isn't switched on yet.">Ask Sam to finish setting it up.</TakeCard>)
  }
  const check = await checkAuthorize(p, origin)
  if (!check.ok) {
    return shell(<TakeCard tone="bad" label="Can't connect" headline={check.error}>Start again from Claude&apos;s connector settings.</TakeCard>)
  }
  if (!email || !mayConnect(email)) {
    return shell(
      <TakeCard tone="bad" label="Owners only" headline={`${email ?? 'This account'} can't connect Pulse to Claude yet.`}>
        For now the connector is for the owners. Sign in with an owner&apos;s Google account, or ask Sam.
      </TakeCard>)
  }

  const { req, client } = check
  const ticket = await sign('consent', {
    sub: email, client_id: req.clientId, redirect_uri: req.redirectUri, state: req.state,
    cc: req.codeChallenge, scope: req.scope,
  }, TTL.consent)
  const scope = scopeFor(email, isOwner(email))

  return shell(
    <>
      <TakeCard tone="neutral" label="Sign-in" headline={`${client.name} wants to use Pulse.`}>
        It goes back to {redirectLabel(req.redirectUri)} once you allow it.
      </TakeCard>
      <div className="sk-card sk-oauth-card">
        <div className="sk-oauth-who">
          <b>{email}</b>
          <span>Owner · {scope === 'all' ? 'all three stores' : scope}</span>
        </div>
        <ul className="sk-oauth-can">
          <li>Read the same numbers as your Pulse screens, including Bills, Cash Flow and P&amp;L.</li>
          <li>Nothing else: it can&apos;t change anything in Pulse, and it never sends email, places an order or moves money.</li>
          <li>Stays connected until you disconnect it in Claude, or you&apos;re taken off Pulse&apos;s owner list.</li>
        </ul>
        <form method="post" action="/api/oauth/authorize" className="sk-oauth-btns">
          <input type="hidden" name="ticket" value={ticket} />
          <button className="sk-oauth-btn" type="submit" name="decision" value="allow">Allow</button>
          <button className="sk-oauth-btn ghost" type="submit" name="decision" value="deny">Cancel</button>
        </form>
      </div>
    </>)
}

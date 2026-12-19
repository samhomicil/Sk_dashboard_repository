import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * The Pulse connector's caller for the length of ONE verified /api/mcp request.
 * app/api/mcp/route.ts sets it after checking the token (lib/mcp/identity.ts); lib/agentAuth.ts
 * reads it so the screens' own gates accept that owner while a tool runs their route
 * in-process. Nothing else sets it, so a connector token presented anywhere else is not seen.
 * Kept apart from identity.ts so agentAuth doesn't import the sign-in setup.
 */
export type McpCaller = { email: string; clientId: string }

const store = new AsyncLocalStorage<McpCaller>()

export function runAsCaller<T>(caller: McpCaller, fn: () => T): T {
  return store.run(caller, fn)
}

export function currentCaller(): McpCaller | undefined {
  return store.getStore()
}

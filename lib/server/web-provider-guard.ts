// Which providers the public web API may run on the server.
//
// - CLI runners (claude-code, codex) spawn programs on the server: never over the web.
// - Local model servers (ollama, lm-studio, vllm) live on the server's own
//   loopback. Letting anonymous web callers use them hands out the operator's
//   hardware for free, so they are off unless the operator opts in with
//   ALLOW_SERVER_LOCAL_PROVIDERS=true. They stay on in `next dev` so running
//   the app locally with your own Ollama keeps working.
// The CLI (bin/cli.ts) does not go through this guard.

import { isCliOnlyProvider, type ModelProvider } from '../providers';

const SERVER_LOCAL_PROVIDERS = new Set<string>(['ollama', 'lm-studio', 'vllm']);

export function isServerLocalProvider(id: string): boolean {
  return SERVER_LOCAL_PROVIDERS.has(id);
}

function serverLocalProvidersAllowed(): boolean {
  if (process.env.NODE_ENV === 'development') return true;
  return /^(1|true|yes)$/i.test((process.env.ALLOW_SERVER_LOCAL_PROVIDERS || '').trim());
}

/** Returns an error message if `id` must not run over the web API, else null. */
export function webProviderBlockReason(id: unknown): string | null {
  if (typeof id !== 'string' || !id) return null;
  if (isCliOnlyProvider(id as ModelProvider)) {
    return `Provider "${id}" is a local CLI runner and is not available over the web API. Use the prosekit CLI.`;
  }
  if (isServerLocalProvider(id) && !serverLocalProvidersAllowed()) {
    return `Provider "${id}" runs on this server's own hardware and is disabled for the web API. The operator can enable it with ALLOW_SERVER_LOCAL_PROVIDERS=true.`;
  }
  return null;
}

/** First blocked provider among `ids`, with its message, or null. */
export function firstBlockedProvider(ids: unknown[]): string | null {
  for (const id of ids) {
    const reason = webProviderBlockReason(id);
    if (reason) return reason;
  }
  return null;
}

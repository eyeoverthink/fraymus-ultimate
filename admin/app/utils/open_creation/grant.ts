import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * Kwant's local shell and Orca's mutating computer actions run only after a person approves.
 * Duet's approval gate enters this scope before it calls the handler. A direct call, including
 * the unguarded chat loop, is not in the scope, so the command is not sent.
 */
const approved = new AsyncLocalStorage<{ ok: true }>()

export function hostMutationGranted(): boolean {
  return approved.getStore()?.ok === true
}

export function withApprovedHostCall<T>(run: () => Promise<T>): Promise<T> {
  return approved.run({ ok: true }, run)
}

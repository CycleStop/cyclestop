import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { IdentityState, OwnerScope } from '../shared/contracts'
import { canonicalUserId } from './localJson'

export const userScope = (id: string): OwnerScope =>
  `user:${createHash('sha256').update(id).digest('hex')}`

export function resolveLocalOwner(state: IdentityState): OwnerScope {
  const id = state.status === 'ready' ? state.user?.id
    : state.status === 'unavailable' ? state.offlineAccountHint?.userId : undefined
  return canonicalUserId(id) ? userScope(id) : 'guest'
}

export function ownerDirectory(userData: string, scope: OwnerScope): string {
  if (scope === 'guest') return join(userData, 'guest')
  if (!/^user:[0-9a-f]{64}$/.test(scope)) throw new Error('INVALID_OWNER_SCOPE')
  return join(userData, 'users', scope.slice(5))
}

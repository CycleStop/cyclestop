import { join } from 'node:path'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { CommunitySession } from './communitySession'
import type { AthleteProfile, IdentityState, Preferences, OwnerScope } from '../shared/contracts'
import {
  formatAccountNicknameReason,
  validateAccountNickname,
  type AccountNicknameUpdateResult
} from '../shared/accountProfile'
import { readLocalJson, writeLocalJson } from './localJson'
import { isInRideSafeOpenPackSelectionsPatch, PreferencesStore } from './preferencesStore'

export interface NoCloudGuestHost {
  currentOwner(): OwnerScope
  currentAccountScopeEpoch(): number
  getEffectiveRiderWeightKg(): Promise<number>
  stop(): Promise<void>
}

const DEFAULT_GUEST_WEIGHT_KG = 68

/**
 * Source-level `NoCloud` guest host for Desktop `offline` mode:
 * - Zero outbound HTTP/HTTPS/WS/DNS calls, zero OAuth, zero OS keychain access, zero embedded web sessions.
 * - Preserves full local preferences (`openPackSelections`, manual FTP, rider appearance, graphics),
 *   local guest nickname, and ride-time preference freeze.
 */
export function installNoCloudGuestHost(options: {
  readonly userData: string
  readonly validate: (event: IpcMainInvokeEvent) => void
  readonly publish: (channel: string, value: unknown) => void
  readonly isActivityActive: () => boolean
  readonly community?: CommunitySession
  readonly preferencesStore?: PreferencesStore
}): NoCloudGuestHost {
  const community = options.community
  const currentOwner = () => community?.owner ?? 'guest'
  const epoch = () => community?.epoch ?? 0
  async function scoped<T>(operation: (owner: OwnerScope) => Promise<T>) {
    const generation = epoch()
    const owner = currentOwner()
    const value = await operation(owner)
    if (generation !== epoch() || owner !== currentOwner()) throw new Error('LOCAL_OWNER_CHANGED')
    return value
  }
  const preferences = options.preferencesStore ?? new PreferencesStore(options.userData)
  const guestProfilePath = join(options.userData, 'guest-profile.json')
  let guestNickname = '本地骑手'
  let guestUpdatedAt = new Date(0).toISOString()

  const loadGuestHint = async (): Promise<{ nickname: string; updatedAt: string }> => {
    const raw = await readLocalJson(guestProfilePath)
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const rec = raw as Record<string, unknown>
      if (typeof rec.nickname === 'string' && rec.nickname.trim()) {
        guestNickname = rec.nickname.trim()
      }
      if (typeof rec.updatedAt === 'string' && rec.updatedAt.trim()) {
        guestUpdatedAt = rec.updatedAt
      }
    }
    return { nickname: guestNickname, updatedAt: guestUpdatedAt }
  }

  const buildIdentitySnapshot = async (): Promise<IdentityState> => {
    if (community?.connected) return community.snapshot()
    const hint = await loadGuestHint()
    if (community?.connected) return community.snapshot()
    return {
      status: 'signed-out',
      user: null,
      epoch: epoch(),
      authOrigin: null,
      offlineAccountHint: {
        userId: 'guest-local',
        nickname: hint.nickname,
        updatedAt: hint.updatedAt
      }
    }
  }

  const buildProfileSnapshot = async (): Promise<AthleteProfile> => {
    if (community?.active) return community.profile.get()
    return {
      status: 'unauthenticated',
      source: null,
      stale: false,
      athlete: null,
      effectiveCloudFtpWatts: null,
      effectiveWeightKg: DEFAULT_GUEST_WEIGHT_KG,
      ftpOutOfRange: false,
      error: null
    }
  }

  const handle = <T>(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => {
    ipcMain.handle(channel, (event, ...args) => {
      options.validate(event)
      return fn(event, ...args)
    })
  }

  handle('identity:state', () => buildIdentitySnapshot())
  handle('identity:refresh', async () => {
    if (community?.active) {
      await community.identity.check(true)
      return community.snapshot()
    }
    const snap = await buildIdentitySnapshot()
    options.publish('identity:state', snap)
    return snap
  })
  handle('identity:login', () => {
    if (community) return community.login()
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('identity:logout', async () => {
    if (options.isActivityActive()) throw new Error('ACTIVE_ACTIVITY')
    await community?.logout()
    const snap = await buildIdentitySnapshot()
    options.publish('identity:state', snap)
    return snap
  })
  handle('profile:state', () => buildProfileSnapshot())
  handle('profile:get', () => buildProfileSnapshot())
  handle('profile:refresh', async () => {
    if (community?.active) return community.profile.refresh()
    const snap = await buildProfileSnapshot()
    options.publish('profile:state', snap)
    return snap
  })
  handle('identity:clear-offline-hint', async () => {
    const snap = await buildIdentitySnapshot()
    options.publish('identity:state', snap)
    return snap
  })
  handle('desktop:open-external-target', () => {
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('preferences:get', () => scoped(owner => preferences.get(owner)))
  handle('preferences:update', async (_event, patch: unknown) => {
    if (
      patch &&
      typeof patch === 'object' &&
      !Array.isArray(patch) &&
      Object.prototype.hasOwnProperty.call(patch, 'openPackSelections') &&
      options.isActivityActive()
    ) {
      const current = await preferences.get(currentOwner())
      const rawSelections = (patch as Record<string, unknown>).openPackSelections
      if (!isInRideSafeOpenPackSelectionsPatch(current.openPackSelections, rawSelections)) {
        throw new Error('ACTIVE_ACTIVITY')
      }
    }
    const updated: Preferences = await scoped(owner => preferences.update(owner, patch))
    options.publish('preferences:state', updated)
    return updated
  })
  handle('account:update-nickname', async (_event, rawNickname: unknown): Promise<AccountNicknameUpdateResult> => {
    if (community?.connected) throw new Error('ACCOUNT_UPDATE_DISABLED')
    const check = validateAccountNickname(typeof rawNickname === 'string' ? rawNickname : '')
    if (!check.ok) {
      return {
        ok: false,
        code: 'INVALID_REQUEST',
        reason: check.reason,
        message: formatAccountNicknameReason(check.reason)
      }
    }
    const changed = check.normalized !== guestNickname
    guestNickname = check.normalized
    guestUpdatedAt = new Date().toISOString()
    await writeLocalJson(guestProfilePath, {
      version: 1,
      nickname: guestNickname,
      updatedAt: guestUpdatedAt
    }).catch(() => undefined)
    const snap = await buildIdentitySnapshot()
    options.publish('identity:state', snap)
    return {
      ok: true,
      user: { id: 'guest-local', nickname: guestNickname },
      changed
    }
  })

  // Agent / voice / cloud channels stay cleanly silent & disabled in offline NoCloud mode.
  handle('agent:state', () => ({ state: 'disconnected', detail: '离线访客模式（NoCloud）' }))
  handle('agent:list', () => ({ items: [], nextCursor: null }))
  handle('agent:start', () => {
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('agent:stop', () => undefined)
  handle('agent:send', () => {
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('agent:voice-state', () => ({ enabled: false, outputEnabled: false }))
  handle('agent:voice-enable', () => {
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('agent:voice-disable', () => undefined)
  handle('agent:voice-output-enable', () => undefined)
  handle('agent:voice-output-disable', () => undefined)
  handle('agent:voice-stop-playback', () => undefined)
  handle('agent:voice-edit', () => undefined)
  handle('agent:voice-drop', () => undefined)
  handle('agent:connect', () => {
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('agent:disconnect', () => undefined)
  handle('agent:run', () => {
    throw new Error('CLOUD_OFFLINE_MODE')
  })
  handle('agent:cancel', () => undefined)

  return {
    currentOwner,
    currentAccountScopeEpoch: epoch,
    getEffectiveRiderWeightKg: async () => (await buildProfileSnapshot()).effectiveWeightKg,
    stop: async () => { if (community?.connected) await community.logout() }
  }
}

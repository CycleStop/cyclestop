import * as T from 'three'
import { MAX_ROOM_MEMBERS, resolveSquadLateralMeters } from '../../../shared/squadContracts'
import { loadBlenderCyclistAssets } from './cyclist/blenderCyclistAssets'
import { createSharedCyclistAssetPool, type SharedCyclistAssetPool } from './cyclist/cyclistTextures'
import type { RiderPackSelection } from './cyclist/proceduralRiderAssembler'
import {
  createScenePacerAppearanceAllocator, resolveRiderAppearancePreference, type RiderAppearancePreference
} from './cyclist/riderAppearanceCatalog'
import type { CyclistPoseOptions } from './cyclistRig'
import { createPeerExtrapolator } from './peerExtrapolator'
import {
  createRemoteGhostCyclistRig, GHOST_MID_LOD_METERS, GHOST_REAL_SHADOW_MAX_METERS,
  GHOST_REAL_SHADOW_MAX_RIDERS, type GhostNameplateState, type RemoteGhostCyclistRig
} from './remoteGhostRig'
import type { SceneRoute } from './routeModel'
import type { QualityPreset } from './sceneLandscape'
import type { SquadPeer, SquadPeerStore } from './squadPeerStore'
import type { Motion } from './visualMotionModel'
import { resolveWorldSceneProfile } from './worldSceneRegistry'
import { move } from './segmentMarkers'

export function markRiderNode(node: T.Object3D) {
  node.userData.skipArtMaterial = true
  node.userData.externalWorldResource = true
}

type JoinPreparation = {
  signal: AbortSignal
  compile(group: T.Group): Promise<void>
}

// 资产加载和 Three 的编译都可能在离场后才结束。取消等待后仍接住迟到的拒绝。
async function waitForPreparation(job: Promise<unknown>, signal: AbortSignal) {
  let abort!: () => void
  const cancelled = new Promise<void>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    await Promise.race([job, cancelled])
    signal.throwIfAborted()
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// 在场景合批后挂载。真人和兔子共用一个资产池，单骑时不加载小队模型。
export function createRidePeers(
  scene: T.Scene, appearance: RiderAppearancePreference | undefined, quality: QualityPreset,
  store: Pick<SquadPeerStore, 'readPeers' | 'readSelfSlot' | 'isSquadActive'>,
  pacerSeed: () => number | undefined, join?: JoinPreparation, shadows = quality !== 'low',
  riderPack?: RiderPackSelection | null
) {
  const group = new T.Group()
  group.name = 'SquadRemoteGhosts'
  group.userData.skipReflection = true
  markRiderNode(group)
  scene.add(group)

  let seed = pacerSeed()
  const outfits = createScenePacerAppearanceAllocator(seed, {
    excludeKitId: resolveRiderAppearancePreference(appearance).kitId
  })
  const extrapolator = createPeerExtrapolator()
  const visible: SquadPeer[] = []
  const active = new Map<string, RemoteGhostCyclistRig>()
  const idle: RemoteGhostCyclistRig[] = []
  const labels = new WeakMap<RemoteGhostCyclistRig, GhostNameplateState>()
  const pose: CyclistPoseOptions = {}
  let pool: SharedCyclistAssetPool | undefined
  let joining: AbortController | undefined
  let disposed = false

  function syncSeed() {
    const nextSeed = pacerSeed()
    if (seed !== nextSeed) {
      seed = nextSeed
      outfits.reseed(seed)
    }
  }

  function assign(peer: SquadPeer) {
    const preset = peer.isLocalPacer ? outfits.resolveForPacer(peer.peerId) : undefined
    let rig = active.get(peer.peerId)
    if (!rig) {
      rig = idle.pop()
      if (!rig) {
        pool ??=
          riderPack !== undefined
            ? createSharedCyclistAssetPool(undefined, quality, riderPack)
            : createSharedCyclistAssetPool(undefined, quality)
        rig = createRemoteGhostCyclistRig(pool, peer.slot, peer.isLocalPacer, preset)
        group.add(rig.root)
      }
      active.set(peer.peerId, rig)
    }
    if (preset) rig.setAppearancePreset(preset, true)
    else rig.setSlotAppearance(peer.slot, false)
    return rig
  }

  // 让发车时已有的同伴和主车手一起参与场景预编译。不要用加载时长推进推算器。
  async function prepare(signal: AbortSignal) {
    signal.throwIfAborted()
    if (disposed || pool) return
    const peers = store.readPeers()
    if (!peers.length) return
    syncSeed()
    // 基础贴图失败时资产池只通知 onError，ready 可能一直等待。保留模型原有降级行为。
    let onError!: () => void
    const missingTexture = new Promise<void>(resolve => { onError = resolve })
    pool =
      riderPack !== undefined
        ? createSharedCyclistAssetPool(onError, quality, riderPack)
        : createSharedCyclistAssetPool(onError, quality)
    const pending: Promise<unknown>[] = [Promise.race([pool.ready, missingTexture])]
    for (const peer of peers.slice(0, MAX_ROOM_MEMBERS - 1)) {
      const rig = assign(peer)
      const { bikeModelId, bodyProfileId } = rig.getAppearancePreset()
      const bike = peer.isLocalPacer && bikeModelId === 'aero-ssr-lite' ? 'pacer-aero-standard' : bikeModelId
      pending.push(pool.loadBikeModelTemplate(bike))
      if (!pool.useProceduralRiderPack) pending.push(loadBlenderCyclistAssets(bodyProfileId))
      rig.updateLod(0, true)
      rig.setRealShadowEnabled(shadows && active.size <= GHOST_REAL_SHADOW_MAX_RIDERS)
    }
    await waitForPreparation(Promise.all(pending), signal)
    if (!disposed) group.traverse(markRiderNode)
  }

  async function prepareJoin(options: JoinPreparation, signal: AbortSignal) {
    try {
      await prepare(signal)
      signal.throwIfAborted()
      await waitForPreparation(options.compile(group), signal)
    } catch (error) {
      if (!signal.aborted) console.warn('小队预编译失败，将在下一帧正常绘制', error)
    } finally {
      joining = undefined
    }
  }

  function update(route: SceneRoute, motion: Motion, dt: number, now: number, frameIndex: number, localSegmentId = route.routeId) {
    if (disposed || joining || join?.signal.aborted) return
    const peers = store.readPeers()
    if (!peers.length) {
      extrapolator.clear()
      for (const rig of active.values()) {
        rig.updateLod(Infinity, false)
        idle.push(rig)
      }
      active.clear()
      visible.length = 0
      return
    }
    syncSeed()

    // 双向路线的里程、曲率与切线都按当前赛段取值，反向的世界坐标变换由 route.sample 完成。
    const profile = resolveWorldSceneProfile(route)
    const states = extrapolator.update(peers, {
      nowPerfMs: now, dtSeconds: dt, selfS: motion.s, localSegmentId,
      isTurnaroundLoop: Boolean(profile.turnaroundLoop),
      loopLengthMeters: route.closedLoop ? route.totalLengthMeters : route.periodicLoop || profile.continuousLoop
        ? route.segmentEndMeters - route.segmentStartMeters : null,
      sampleCurvature: s => route.sample(s).curvature
    })
    visible.length = 0
    for (const peer of peers) {
      const state = states.get(peer.peerId)
      if (state?.visibleIn3D && Math.abs(state.signedDeltaMeters) <= GHOST_MID_LOD_METERS) visible.push(peer)
    }
    const distance = (peer: SquadPeer) => Math.abs(states.get(peer.peerId)!.signedDeltaMeters)
    visible.sort((a, b) => distance(a) - distance(b))
    if (visible.length > MAX_ROOM_MEMBERS - 1) visible.length = MAX_ROOM_MEMBERS - 1

    // 单骑途中首次出现同伴，先在场景外编译。完成回调不挂载，下一帧重新读取名单和方向。
    if (join && !pool && visible.length) {
      group.removeFromParent()
      extrapolator.clear()
      joining = new AbortController()
      void prepareJoin(join, AbortSignal.any([join.signal, joining.signal]))
      return
    }

    // 先回收离开的骑手，避免满员时同一帧换人产生额外模型。
    for (const [id, rig] of active) {
      if (visible.some(peer => peer.peerId === id)) continue
      rig.updateLod(Infinity, false)
      active.delete(id)
      idle.push(rig)
    }
    for (let i = 0; i < visible.length; i++) {
      const peer = visible[i]
      const state = states.get(peer.peerId)!
      const rig = assign(peer)

      const sample = route.sample(state.sVis)
      const { root } = rig
      move(root, sample, true, resolveSquadLateralMeters(peer.slot, sample.widthMeters / 2))
      rig.tilt.rotation.z = state.lean
      const delta = Math.abs(state.signedDeltaMeters)
      rig.updateLod(delta, true)
      const shadow = shadows && i < GHOST_REAL_SHADOW_MAX_RIDERS && delta <= GHOST_REAL_SHADOW_MAX_METERS
      const newShadow = shadow && !rig.isRealShadowEnabled()
      rig.setRealShadowEnabled(shadow)
      // 异步换装会重建骨架，首次投影也会新增网格。只在这些变化时遍历子树。
      if (newShadow || !rig.bones[0].userData.externalWorldResource) root.traverse(markRiderNode)
      const label = {
        displayName: peer.displayName, color: peer.color, stale: peer.stale || !peer.online,
        isLocalPacer: peer.isLocalPacer, wkg: peer.isLocalPacer ? peer.targetWkg ?? peer.wkg : peer.wkg
      }
      // 复用时名牌可能仍处于重绘冷却期，不能将原来的名字或槽位颜色贴到下一辆车上。
      if (rig.updateNameplate(label, now)) labels.set(rig, label)
      else {
        const drawn = labels.get(rig)
        if (drawn?.displayName !== label.displayName || drawn.color !== label.color ||
            drawn.isLocalPacer !== label.isLocalPacer) rig.nameplate.visible = false
      }
      pose.dt = dt
      pose.cadenceRpm = state.rpm
      pose.powerWatts = peer.powerWatts
      pose.isCoasting = state.isCoasting
      pose.leanAngle = state.lean
      rig.pose(state.crank, state.wheel, pose, frameIndex, peer.slot)
    }
    if (active.size && !group.parent) scene.add(group)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    joining?.abort()
    group.removeFromParent()
    extrapolator.clear()
    visible.length = 0
    for (const rig of active.values()) rig.dispose()
    for (const rig of idle) rig.dispose()
    active.clear()
    idle.length = 0
    pool?.dispose()
    pool = undefined
  }
  return {
    prepare, update, dispose,
    get count() { return group.parent ? active.size : 0 },
    // 最多交给路面一名近处本地领骑。真人、名牌和远处队友不参与额外渲染。
    get closestPacer() {
      const first = visible[0]
      return group.parent && first?.isLocalPacer ? active.get(first.peerId)?.root : undefined
    }
  }
}

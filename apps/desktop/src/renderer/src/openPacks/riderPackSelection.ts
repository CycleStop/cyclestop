import type { PackMode, VerifiedPack } from '../../../shared/openPacks'
import type { RiderPackSelection } from '../activity/cyclist/proceduralRiderAssembler'

export interface RiderPackSupportCheck {
  readonly supported: boolean
  readonly unsupportedReason: string | null
}

export interface RiderPackRuntimeResolution {
  readonly selection: RiderPackSelection | null
  readonly supported: boolean
  readonly activePack: VerifiedPack<'rider'> | null
  readonly unsupportedReason: string | null
}

const CUSTOM_BINARY_MESH_RE = /\.(glb|gltf)$/i

/**
 * Checks whether the current Desktop 3D runtime can faithfully render the given
 * verified Rider Pack.
 *
 * - Built-in `demo` packs (e.g. `rider/basic`) are rendered by the shared
 *   procedural rider assembler (`proceduralRiderAssembler.ts`).
 * - Host-trusted `official` packs are supported by the curated official pipeline.
 * - `local` custom rider packs referencing external `.glb`/`.gltf` binary meshes
 *   are NOT loaded into Three.js in M1-B and must NEVER be falsely reported as active.
 */
export function checkRiderPackDesktop3dSupport(pack: VerifiedPack<'rider'>): RiderPackSupportCheck {
  if (pack.source === 'demo') {
    return { supported: true, unsupportedReason: null }
  }
  if (pack.source === 'official' && pack.hostTrustedOfficial) {
    return { supported: true, unsupportedReason: null }
  }
  const hasCustomBinaryMesh =
    pack.entry.meshes.some(mesh => CUSTOM_BINARY_MESH_RE.test(mesh.meshPath)) ||
    pack.entry.lods.some(lod => CUSTOM_BINARY_MESH_RE.test(lod.meshPath))
  if (hasCustomBinaryMesh) {
    return {
      supported: false,
      unsupportedReason:
        '当前版本桌面端 3D 仅支持内置程序化车手装配，暂不加载本地自定义 GLB 车手模型；该包已完成校验与署名展示，但未激活 3D 渲染。'
    }
  }
  return { supported: true, unsupportedReason: null }
}

/**
 * Resolves the trusted `RiderPackSelection` payload to forward to `ThreeSceneLayer`
 * and `RiderAppearancePreviewCanvas`:
 * - Official mode without an explicit user rider-pack selection returns `selection: null`
 *   so official curated rendering and call signatures remain 100% unchanged.
 * - Unsupported local custom GLB rider packs return `selection: null` and an explicit
 *   `unsupportedReason` so the UI never falsely claims they are active.
 */
export function resolveDesktopRiderPackSelection(params: {
  readonly mode: PackMode
  readonly selectedPack: VerifiedPack<'rider'> | null
  readonly explicitlySelected: boolean
}): RiderPackRuntimeResolution {
  const { mode, selectedPack, explicitlySelected } = params
  if (!selectedPack) {
    return {
      selection: null,
      supported: false,
      activePack: null,
      unsupportedReason: null
    }
  }

  const support = checkRiderPackDesktop3dSupport(selectedPack)
  if (!support.supported) {
    return {
      selection: null,
      supported: false,
      activePack: null,
      unsupportedReason: support.unsupportedReason
    }
  }

  if (mode === 'official' && !explicitlySelected) {
    return {
      selection: null,
      supported: true,
      activePack: null,
      unsupportedReason: null
    }
  }

  const selection: RiderPackSelection = {
    source: selectedPack.source,
    id: selectedPack.manifest.id,
    version: selectedPack.manifest.version,
    digest: selectedPack.digest,
    path: selectedPack.path,
    skeletonVersion: selectedPack.entry.skeletonVersion,
    skeletonTier: selectedPack.entry.skeletonTier,
    visualWheelRadiusM: selectedPack.entry.frameAnchors.visualWheelRadiusM,
    entry: selectedPack.entry as unknown as Record<string, unknown>
  }

  return {
    selection,
    supported: true,
    activePack: selectedPack,
    unsupportedReason: null
  }
}

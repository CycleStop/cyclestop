import type { CatalogSegment } from '../segmentContracts'
import {
  OPEN_PACK_TYPES,
  type HudPackEntry,
  type OpenPackIndexEntry,
  type OpenPackSelectionState,
  type PackDiagnostic,
  type PackMode,
  type PackSelectionKey,
  type PackType,
  type RideStartSafetyResult,
  type RiderPackEntry,
  type ScenePackEntry,
  type SkinPackEntry,
  type VerifiedPack
} from './types'
import { packSelectionKeyEquals, parseCssColor, validateOpenPackIndexEntry } from './validation'

export interface DomainRegistry<T extends PackType> {
  readonly type: T
  list(): readonly VerifiedPack<T>[]
  getByKey(key: PackSelectionKey | null | undefined): VerifiedPack<T> | null
  getById(id: string): VerifiedPack<T> | null
  getDefault(): VerifiedPack<T> | null
  resolveSelection(key: PackSelectionKey | null | undefined): {
    pack: VerifiedPack<T> | null
    fellBack: boolean
    reason: string | null
  }
}

class BaseDomainRegistry<T extends PackType> implements DomainRegistry<T> {
  constructor(
    readonly type: T,
    private readonly items: readonly VerifiedPack<T>[]
  ) {}

  list(): readonly VerifiedPack<T>[] {
    return this.items
  }

  getByKey(key: PackSelectionKey | null | undefined): VerifiedPack<T> | null {
    if (!key || key.type !== this.type) return null
    return this.items.find(item => packSelectionKeyEquals(item.key, key)) ?? null
  }

  getById(id: string): VerifiedPack<T> | null {
    return this.items.find(item => item.manifest.id === id) ?? null
  }

  getDefault(): VerifiedPack<T> | null {
    // Prefer built-in demo short-climb / first demo pack, then official, then local
    const demo = this.items.find(p => p.source === 'demo')
    if (demo) return demo
    const official = this.items.find(p => p.source === 'official')
    if (official) return official
    return this.items[0] ?? null
  }

  resolveSelection(key: PackSelectionKey | null | undefined): {
    pack: VerifiedPack<T> | null
    fellBack: boolean
    reason: string | null
  } {
    if (!key) {
      return { pack: this.getDefault(), fellBack: false, reason: null }
    }
    const exact = this.getByKey(key)
    if (exact) {
      return { pack: exact, fellBack: false, reason: null }
    }
    const fallback = this.getDefault()
    return {
      pack: fallback,
      fellBack: true,
      reason: `已保存的 ${this.type} 资源包 ${key.id}@${key.version} 不可用或已移除，已回退到默认包`
    }
  }
}

export class SceneRegistry extends BaseDomainRegistry<'scene'> {
  constructor(items: readonly VerifiedPack<'scene'>[]) {
    super('scene', items)
  }

  getBySegmentId(segmentId: string): VerifiedPack<'scene'> | null {
    return this.list().find(pack => pack.segmentId === segmentId || pack.segment?.id === segmentId) ?? null
  }

  listSegments(): readonly CatalogSegment[] {
    const out: CatalogSegment[] = []
    for (const pack of this.list()) {
      if (pack.segment) out.push(pack.segment)
    }
    return out
  }
}

export class RiderRegistry extends BaseDomainRegistry<'rider'> {
  constructor(items: readonly VerifiedPack<'rider'>[]) {
    super('rider', items)
  }
}

export interface CompiledThemeCssVars {
  readonly light: Readonly<Record<string, string>>
  readonly dark: Readonly<Record<string, string>>
  readonly systemFontFamily: string
}

const SYSTEM_FONT_STACKS: Readonly<Record<string, string>> = {
  'system-sans': 'system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", "Microsoft YaHei UI", sans-serif',
  'system-serif': 'Georgia, "Songti SC", "STSong", serif',
  'system-mono': 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  'system-ui': 'system-ui, -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif'
}

// Strict bounded mapping from skin semantic tokens to safe CSS custom properties.
// Protected safety surfaces (emergency unload, alerts, riding HUD) are NEVER mapped here.
const SKIN_TOKEN_TO_CSS_VAR: Readonly<Record<string, string>> = {
  'window.background': '--cs-bg',
  'surface.primary': '--cs-card',
  'surface.elevated': '--cs-card',
  'surface.secondary': '--cs-subtle',
  'surface.topbar': '--cs-topbar',
  'text.primary': '--cs-ink',
  'text.secondary': '--cs-ink-2',
  'text.muted': '--cs-ink-3',
  'accent.primary': '--cs-red',
  'border.subtle': '--cs-border',
  'border.strong': '--cs-border-strong',
  'zone.recovery': '--cs-zone-1',
  'zone.z1': '--cs-zone-1',
  'zone.endurance': '--cs-zone-2',
  'zone.z2': '--cs-zone-2',
  'zone.tempo': '--cs-zone-3',
  'zone.z3': '--cs-zone-3',
  'zone.threshold': '--cs-zone-4',
  'zone.z4': '--cs-zone-4',
  'zone.vo2max': '--cs-zone-5',
  'zone.z5': '--cs-zone-5',
  'zone.anaerobic': '--cs-zone-6',
  'zone.z6': '--cs-zone-6',
  'zone.sprint': '--cs-zone-7',
  'zone.z7': '--cs-zone-7'
}

export class ThemeRegistry extends BaseDomainRegistry<'skin'> {
  constructor(items: readonly VerifiedPack<'skin'>[]) {
    super('skin', items)
  }

  compileCssVars(pack: VerifiedPack<'skin'>): CompiledThemeCssVars {
    const entry = pack.entry
    const compileMode = (tokens: Readonly<Record<string, string>>): Record<string, string> => {
      const vars: Record<string, string> = {}
      for (const [tokenKey, cssVar] of Object.entries(SKIN_TOKEN_TO_CSS_VAR)) {
        const rawVal = tokens[tokenKey]
        if (rawVal && parseCssColor(rawVal)) {
          vars[cssVar] = rawVal
        }
      }
      if (vars['--cs-bg'] && !vars['--cs-topbar']) vars['--cs-topbar'] = vars['--cs-bg']
      if (vars['--cs-card'] && !vars['--cs-input-bg']) vars['--cs-input-bg'] = vars['--cs-card']
      if (vars['--cs-red']) vars['--cs-red-hover'] = vars['--cs-red']
      vars['--cs-rad-sm'] = `${Math.max(2, Math.min(20, entry.metrics.radiusSmPx))}px`
      vars['--cs-rad-md'] = `${Math.max(4, Math.min(24, entry.metrics.radiusMdPx))}px`
      vars['--cs-rad-lg'] = `${Math.max(6, Math.min(28, entry.metrics.radiusLgPx))}px`
      vars['--cs-touch-min-desktop'] = `${Math.max(36, entry.touchTargets.desktopMinPx)}px`
      vars['--cs-pause-end-gap'] = `${Math.max(12, entry.touchTargets.pauseEndSpacingDp)}px`
      return vars
    }
    const systemFontFamily = SYSTEM_FONT_STACKS[entry.typography.systemFontRole] ?? SYSTEM_FONT_STACKS['system-sans']
    return {
      light: compileMode(entry.modes.light),
      dark: compileMode(entry.modes.dark),
      systemFontFamily
    }
  }
}

export class HudRegistry extends BaseDomainRegistry<'hud'> {
  constructor(items: readonly VerifiedPack<'hud'>[]) {
    super('hud', items)
  }

  effectiveThrottleIntervalMs(pack: VerifiedPack<'hud'>): number {
    const hz = Math.max(1, Math.min(10, pack.entry.performance.refreshHz))
    return Math.ceil(1000 / hz)
  }
}

export interface PackLoaderResult {
  readonly mode: PackMode
  readonly scenes: SceneRegistry
  readonly riders: RiderRegistry
  readonly themes: ThemeRegistry
  readonly huds: HudRegistry
  readonly allVerified: readonly VerifiedPack[]
  readonly diagnostics: readonly PackDiagnostic[]
}

export class PackLoader {
  static load(input: {
    readonly mode: PackMode
    readonly entries: readonly OpenPackIndexEntry[]
    readonly trustedOfficialDigests?: ReadonlySet<string>
    readonly preDiagnostics?: readonly PackDiagnostic[]
  }): PackLoaderResult {
    const diagnostics: PackDiagnostic[] = [...(input.preDiagnostics ?? [])]
    const scenes: VerifiedPack<'scene'>[] = []
    const riders: VerifiedPack<'rider'>[] = []
    const skins: VerifiedPack<'skin'>[] = []
    const huds: VerifiedPack<'hud'>[] = []

    // Pass 1: collect built-in demo keys so local packs can NEVER override them.
    const builtInDemoKeys = new Set<string>()
    for (const raw of input.entries) {
      if (raw.source === 'demo' && raw.manifest?.type && raw.manifest?.id) {
        builtInDemoKeys.add(`${raw.manifest.type}:${raw.manifest.id}`)
      }
    }

    const seenExactKey = new Set<string>()
    for (const raw of input.entries) {
      // In demo mode, official packs are never loaded.
      if (input.mode === 'demo' && raw.source === 'official') {
        diagnostics.push({
          code: 'OFFICIAL_PACK_SKIPPED_IN_DEMO',
          severity: 'warning',
          path: raw.path,
          message: 'demo 模式下已忽略官方资产包条目'
        })
        continue
      }

      const validated = validateOpenPackIndexEntry(raw, {
        trustedOfficialDigests: input.trustedOfficialDigests,
        builtInDemoKeys
      })
      if (!validated.ok) {
        diagnostics.push(...validated.diagnostics)
        continue
      }
      const pack = validated.pack
      const exactKey = `${pack.source}:${pack.type}:${pack.manifest.id}@${pack.manifest.version}:${pack.digest}`
      if (seenExactKey.has(exactKey)) continue
      seenExactKey.add(exactKey)

      if (pack.type === 'scene') scenes.push(pack as VerifiedPack<'scene'>)
      else if (pack.type === 'rider') riders.push(pack as VerifiedPack<'rider'>)
      else if (pack.type === 'skin') skins.push(pack as VerifiedPack<'skin'>)
      else if (pack.type === 'hud') huds.push(pack as VerifiedPack<'hud'>)
    }

    return {
      mode: input.mode,
      scenes: new SceneRegistry(scenes),
      riders: new RiderRegistry(riders),
      themes: new ThemeRegistry(skins),
      huds: new HudRegistry(huds),
      allVerified: [...scenes, ...riders, ...skins, ...huds],
      diagnostics
    }
  }
}

export interface ResolvedPackSelections {
  readonly scene: VerifiedPack<'scene'> | null
  readonly rider: VerifiedPack<'rider'> | null
  readonly skin: VerifiedPack<'skin'> | null
  readonly hud: VerifiedPack<'hud'> | null
  readonly fallbackNotices: readonly PackDiagnostic[]
}

export function resolveAllPackSelections(
  loaded: PackLoaderResult,
  persisted: OpenPackSelectionState | null | undefined
): ResolvedPackSelections {
  const notices: PackDiagnostic[] = []
  const sceneRes = loaded.scenes.resolveSelection(persisted?.scene)
  const riderRes = loaded.riders.resolveSelection(persisted?.rider)
  const skinRes = loaded.themes.resolveSelection(persisted?.skin)
  const hudRes = loaded.huds.resolveSelection(persisted?.hud)

  const checkFallback = (type: PackType, res: { fellBack: boolean; reason: string | null }) => {
    if (res.fellBack && res.reason) {
      notices.push({
        code: 'PACK_SELECTION_FALLBACK',
        severity: 'warning',
        type,
        message: res.reason
      })
    }
  }
  checkFallback('scene', sceneRes)
  checkFallback('rider', riderRes)
  checkFallback('skin', skinRes)
  checkFallback('hud', hudRes)

  return {
    scene: sceneRes.pack,
    rider: riderRes.pack,
    skin: skinRes.pack,
    hud: hudRes.pack,
    fallbackNotices: notices
  }
}

/**
 * Evaluates whether basic safety data is present before starting a ride.
 * Blocks ride launch with actionable diagnostics when mandatory route/safety
 * assets are missing or corrupted.
 */
export function evaluateRideStartSafety(params: {
  readonly mode: PackMode
  readonly loaded: PackLoaderResult
  readonly selectedSegment: CatalogSegment | null
  readonly requireSegment: boolean
  readonly activeHud: VerifiedPack<'hud'> | null
}): RideStartSafetyResult {
  const reasons: string[] = []
  const diagnostics: PackDiagnostic[] = []

  if (params.requireSegment) {
    if (!params.selectedSegment) {
      reasons.push('缺少基础安全赛段数据，已阻止发车。请确认示范或本地场景包完整可用。')
      diagnostics.push({
        code: 'SAFETY_MISSING_SEGMENT_DATA',
        severity: 'error',
        type: 'scene',
        message: '未找到有效的 v2 赛段基础数据，无法校验坡度与里程边界'
      })
    } else if (
      !params.selectedSegment.contentHash ||
      !/^sha256:[0-9a-f]{64}$/.test(params.selectedSegment.contentHash) ||
      params.selectedSegment.profileGrid.pointCount < 2
    ) {
      reasons.push('赛段数据哈希或剖面网格损坏，已阻止发车。')
      diagnostics.push({
        code: 'SAFETY_CORRUPT_SEGMENT_DATA',
        severity: 'error',
        type: 'scene',
        packId: params.selectedSegment.id,
        message: `赛段 ${params.selectedSegment.id} 缺少合法 contentHash 或剖面网格`
      })
    }
  }

  if (params.mode === 'demo' && params.loaded.scenes.list().length === 0) {
    reasons.push('示范模式下未加载到任何通过校验的场景包，已阻止发车。')
    diagnostics.push({
      code: 'SAFETY_NO_VERIFIED_DEMO_SCENE',
      severity: 'error',
      type: 'scene',
      message: 'open-packs 中未找到可用场景包'
    })
  }

  if (params.activeHud && params.activeHud.entry.viewportCoordination.safetyTopLayer.reserved !== true) {
    reasons.push('当前 HUD 包未保留宿主安全顶层，已阻止发车。')
    diagnostics.push({
      code: 'SAFETY_HUD_TOP_LAYER_UNRESERVED',
      severity: 'error',
      type: 'hud',
      packId: params.activeHud.manifest.id,
      message: 'HUD 安全顶层声明缺失'
    })
  }

  return {
    allowed: reasons.length === 0,
    code: diagnostics[0]?.code ?? null,
    reasons,
    diagnostics
  }
}

export function isPackDomain(value: string): value is PackType {
  return (OPEN_PACK_TYPES as readonly string[]).includes(value)
}

export type { ScenePackEntry, RiderPackEntry, SkinPackEntry, HudPackEntry }

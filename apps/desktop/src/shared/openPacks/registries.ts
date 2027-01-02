import type { CatalogSegment } from '../segmentContracts'
import {
  OPEN_PACK_TYPES,
  SKIN_V2_HERO_MAX_BYTES,
  SKIN_V2_HERO_MEDIA_TYPES,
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
import { isSafeRelativePackPath, packSelectionKeyEquals, parseCssColor, validateOpenPackIndexEntry } from './validation'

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

export interface ResolvedSkinHeroArtwork {
  readonly relativeRef: string
  readonly packAssetPath: string
  readonly mediaType: 'image/webp' | 'image/jpeg'
  readonly sha256: string
  readonly bytes: number
}

export interface CompiledThemeCssVars {
  readonly light: Readonly<Record<string, string>>
  readonly dark: Readonly<Record<string, string>>
  readonly systemFontFamily: string
  /** Optional Spec v0.2 validated pack-local hero artwork metadata (never external URL or Base64). */
  readonly heroArtwork?: ResolvedSkinHeroArtwork | null
  /** Optional Spec v0.2 compiled linear-gradient scrim CSS value (zero blur / zero url()). */
  readonly heroScrimGradient?: string | null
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
  'window.topbar': '--cs-topbar',
  'window.rail': '--cs-topbar',
  'surface.primary': '--cs-card',
  'surface.elevated': '--cs-card-glass',
  'surface.secondary': '--cs-subtle',
  'surface.subtle': '--cs-subtle',
  'surface.subtleHover': '--cs-subtle-hover',
  'surface.topbar': '--cs-topbar',
  'surface.anchor': '--cs-anchor',
  'surface.anchorElevated': '--cs-anchor-surface',
  'text.primary': '--cs-ink',
  'text.secondary': '--cs-ink-2',
  'text.tertiary': '--cs-ink-3',
  'text.muted': '--cs-ink-3',
  'text.onAccent': '--cs-red-ink',
  'text.onAnchor': '--cs-anchor-ink',
  'accent.primary': '--cs-red',
  'accent.primaryHover': '--cs-red-hover',
  'accent.soft': '--cs-red-soft',
  'accent.tint': '--cs-red-soft',
  'accent.border': '--cs-red-border',
  'accent.info': '--cs-info',
  'control.fill': '--cs-red',
  'control.ink': '--cs-red-ink',
  'border.subtle': '--cs-border',
  'border.strong': '--cs-border-strong',
  'border.divider': '--cs-divider',
  'status.ok': '--cs-ok',
  'status.ready': '--cs-ok',
  'status.okSoft': '--cs-ok-soft',
  'status.warn': '--cs-warn',
  'status.warnSoft': '--cs-warn-soft',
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

export type SkinPackPolarity = 'light' | 'dark' | 'dual'

/**
 * Infers a skin pack's native light/dark polarity strictly from its declarative tokens/scrim:
 * - Spec v0.2 hero skins with a dark scrim stop (< 0.35 relative luminance) are `'dark'`.
 * - Spec v0.2 hero skins with a light scrim stop (>= 0.35 relative luminance) are `'light'`.
 * - Pure token skins without hero artwork/scrim (e.g. demo slate) support both modes (`'dual'`).
 */
export function inferSkinPackPolarity(skin: VerifiedPack<'skin'>): SkinPackPolarity {
  const firstStop = skin.entry.scrimStops?.stops?.[0]?.color
  if (firstStop) {
    const parsed = parseCssColor(firstStop)
    if (parsed) {
      const luma = (0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b) / 255
      return luma < 0.35 ? 'dark' : 'light'
    }
  }
  if (skin.entry.heroArtworkRef) {
    const bg = skin.entry.modes.light['window.background']
    const parsed = bg ? parseCssColor(bg) : null
    if (parsed) {
      const luma = (0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b) / 255
      return luma < 0.35 ? 'dark' : 'light'
    }
  }
  const lightBg = parseCssColor(skin.entry.modes.light['window.background'])
  const darkBg = parseCssColor(skin.entry.modes.dark['window.background'])
  if (lightBg && darkBg) {
    const lightLuma = (0.2126 * lightBg.r + 0.7152 * lightBg.g + 0.0722 * lightBg.b) / 255
    const darkLuma = (0.2126 * darkBg.r + 0.7152 * darkBg.g + 0.0722 * darkBg.b) / 255
    if (lightLuma < 0.35 && darkLuma < 0.35) return 'dark'
    if (lightLuma >= 0.35 && darkLuma >= 0.35) return 'light'
  }
  return 'dual'
}

export class ThemeRegistry extends BaseDomainRegistry<'skin'> {
  constructor(items: readonly VerifiedPack<'skin'>[]) {
    super('skin', items)
  }

  override getDefault(): VerifiedPack<'skin'> | null {
    return this.getDefaultForPolarity('light')
  }

  getDefaultForPolarity(polarity: 'light' | 'dark'): VerifiedPack<'skin'> | null {
    const items = this.list()
    const demo = items.find(p => p.source === 'demo')
    if (demo) return demo
    const preferredId =
      polarity === 'dark' ? 'official.skin.obsidian-dusk' : 'official.skin.daylight-studio'
    const preferredOfficial = items.find(
      p => p.source === 'official' && p.manifest.id === preferredId
    )
    if (preferredOfficial) return preferredOfficial
    const matchingPolarity = items.find(p => {
      const pol = inferSkinPackPolarity(p)
      return pol === polarity || pol === 'dual'
    })
    if (matchingPolarity) return matchingPolarity
    return super.getDefault()
  }

  compileCssVars(pack: VerifiedPack<'skin'>): CompiledThemeCssVars {
    const entry = pack.entry
    const heroArtwork = this.resolveHeroArtwork(pack)
    const heroScrimGradient = this.compileScrimCssGradient(pack)
    const compileMode = (tokens: Readonly<Record<string, string>>): Record<string, string> => {
      const vars: Record<string, string> = {}
      for (const [tokenKey, cssVar] of Object.entries(SKIN_TOKEN_TO_CSS_VAR)) {
        const rawVal = tokens[tokenKey]
        if (rawVal && parseCssColor(rawVal)) {
          vars[cssVar] = rawVal
        }
      }
      // Prefer explicit control.fill for primary CTA button fill (e.g. WCAG crimson / fir green)
      if (tokens['control.fill'] && parseCssColor(tokens['control.fill'])) {
        vars['--cs-red'] = tokens['control.fill']
      }
      // Ensure full-app chrome, modals, cards, inputs, borders, and secondary text stay 100% cohesive
      if (vars['--cs-bg'] && !vars['--cs-stage']) vars['--cs-stage'] = vars['--cs-bg']
      if (vars['--cs-bg'] && !vars['--cs-topbar']) vars['--cs-topbar'] = vars['--cs-card'] ?? vars['--cs-bg']
      if (vars['--cs-card'] && !vars['--cs-input-bg']) vars['--cs-input-bg'] = vars['--cs-card']
      if (vars['--cs-card'] && !vars['--cs-card-glass']) vars['--cs-card-glass'] = vars['--cs-card']
      if (vars['--cs-subtle'] && !vars['--cs-subtle-hover']) vars['--cs-subtle-hover'] = vars['--cs-subtle']
      if (vars['--cs-border'] && !vars['--cs-divider']) vars['--cs-divider'] = vars['--cs-border']
      if (vars['--cs-border'] && !vars['--cs-border-dashed']) vars['--cs-border-dashed'] = vars['--cs-border']
      if (vars['--cs-ink-2'] && !vars['--cs-ink-3']) vars['--cs-ink-3'] = vars['--cs-ink-2']
      if (vars['--cs-red'] && !vars['--cs-red-hover']) vars['--cs-red-hover'] = vars['--cs-red']
      if (vars['--cs-red'] && !vars['--cs-red-border']) vars['--cs-red-border'] = vars['--cs-red']
      if (vars['--cs-ok'] && !vars['--cs-ok-dot']) vars['--cs-ok-dot'] = vars['--cs-ok']
      if (heroScrimGradient) vars['--cs-hero-scrim'] = heroScrimGradient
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
      systemFontFamily,
      heroArtwork,
      heroScrimGradient
    }
  }

  /**
   * Safely resolves a Spec v0.2 `heroArtworkRef` strictly against the pack's verified
   * `manifest.files[]` inventory. Returns null for v0.1 packs or any unsafe/unverified path.
   */
  resolveHeroArtwork(pack: VerifiedPack<'skin'>): ResolvedSkinHeroArtwork | null {
    const ref = pack.entry.heroArtworkRef
    if (!ref || !isSafeRelativePackPath(ref) || !/\.(?:webp|jpg|jpeg)$/i.test(ref)) {
      return null
    }
    const fileRec = pack.manifest.files.find(f => f.path === ref)
    if (!fileRec || !SKIN_V2_HERO_MEDIA_TYPES.has(fileRec.mediaType) || fileRec.bytes > SKIN_V2_HERO_MAX_BYTES) {
      return null
    }
    const normalizedBase = pack.path.replace(/\/+$/, '')
    return {
      relativeRef: ref,
      packAssetPath: `${normalizedBase}/${ref}`,
      mediaType: fileRec.mediaType as 'image/webp' | 'image/jpeg',
      sha256: fileRec.sha256,
      bytes: fileRec.bytes
    }
  }

  /**
   * Compiles a Spec v0.2 `scrimStops` descriptor into a safe declarative CSS linear-gradient string.
   * Rejects non-monotonic stops, out-of-range angles, or invalid colors.
   */
  compileScrimCssGradient(pack: VerifiedPack<'skin'>): string | null {
    const scrim = pack.entry.scrimStops
    if (!scrim || !Number.isFinite(scrim.angleDeg) || scrim.angleDeg < 0 || scrim.angleDeg > 360) {
      return null
    }
    if (!Array.isArray(scrim.stops) || scrim.stops.length < 2 || scrim.stops.length > 6) {
      return null
    }
    const parts: string[] = []
    let prevPos = -1
    for (const stop of scrim.stops) {
      if (!Number.isFinite(stop.position) || stop.position < 0 || stop.position > 1 || stop.position < prevPos) {
        return null
      }
      if (!parseCssColor(stop.color)) {
        return null
      }
      prevPos = stop.position
      parts.push(`${stop.color.trim()} ${(stop.position * 100).toFixed(1)}%`)
    }
    return `linear-gradient(${scrim.angleDeg}deg, ${parts.join(', ')})`
  }
}

export class HudRegistry extends BaseDomainRegistry<'hud'> {
  constructor(items: readonly VerifiedPack<'hud'>[]) {
    super('hud', items)
  }

  override getDefault(): VerifiedPack<'hud'> | null {
    const items = this.list()
    const demo = items.find(p => p.source === 'demo')
    if (demo) return demo
    const preferredOfficial = items.find(
      p => p.source === 'official' && p.manifest.id === 'official.hud.sport-precision'
    )
    if (preferredOfficial) return preferredOfficial
    return super.getDefault()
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
  readonly lightSkin: VerifiedPack<'skin'> | null
  readonly darkSkin: VerifiedPack<'skin'> | null
  readonly hud: VerifiedPack<'hud'> | null
  readonly fallbackNotices: readonly PackDiagnostic[]
}

export function resolveAllPackSelections(
  loaded: PackLoaderResult,
  persisted: OpenPackSelectionState | null | undefined,
  activeTheme?: 'light' | 'dark'
): ResolvedPackSelections {
  const notices: PackDiagnostic[] = []
  const sceneRes = loaded.scenes.resolveSelection(persisted?.scene)
  const riderRes = loaded.riders.resolveSelection(persisted?.rider)
  const hudRes = loaded.huds.resolveSelection(persisted?.hud)

  const resolveSkinSlot = (
    slot: 'light' | 'dark',
    explicitKey: PackSelectionKey | null | undefined,
    legacyKey: PackSelectionKey | null | undefined
  ): { pack: VerifiedPack<'skin'> | null; fellBack: boolean; reason: string | null } => {
    const matchesSlot = (pack: VerifiedPack<'skin'>) => {
      const pol = inferSkinPackPolarity(pack)
      return pol === slot || pol === 'dual'
    }
    if (explicitKey) {
      const found = loaded.themes.getByKey(explicitKey)
      if (found && matchesSlot(found)) {
        return { pack: found, fellBack: false, reason: null }
      }
      return {
        pack: loaded.themes.getDefaultForPolarity(slot),
        fellBack: true,
        reason: `已保存的${slot === 'dark' ? '暗色' : '亮色'}皮肤 ${explicitKey.id}@${explicitKey.version} 不可用，已回退到默认皮肤`
      }
    }
    if (legacyKey) {
      const found = loaded.themes.getByKey(legacyKey)
      if (found && matchesSlot(found)) {
        return { pack: found, fellBack: false, reason: null }
      }
    }
    return { pack: loaded.themes.getDefaultForPolarity(slot), fellBack: false, reason: null }
  }

  const lightSkinRes = resolveSkinSlot('light', persisted?.lightSkin, persisted?.skin)
  const darkSkinRes = resolveSkinSlot('dark', persisted?.darkSkin, persisted?.skin)

  let activeSkinRes: { pack: VerifiedPack<'skin'> | null; fellBack: boolean; reason: string | null }
  if (activeTheme === 'dark') {
    activeSkinRes = darkSkinRes
  } else if (activeTheme === 'light') {
    activeSkinRes = lightSkinRes
  } else {
    // Legacy call without explicit theme: preserve single-slot behavior when persisted.skin is set
    activeSkinRes = persisted?.skin ? loaded.themes.resolveSelection(persisted.skin) : lightSkinRes
  }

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
  checkFallback('skin', activeSkinRes)
  checkFallback('hud', hudRes)

  return {
    scene: sceneRes.pack,
    rider: riderRes.pack,
    skin: activeSkinRes.pack,
    lightSkin: lightSkinRes.pack,
    darkSkin: darkSkinRes.pack,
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

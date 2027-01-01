import type {
  AtmosphereAccentTone,
  AtmosphereIconId,
  SceneAtmospherePreset,
  WorldAtmosphereSpec
} from '../../../../shared/sceneWeather'
import { getAtmosphereQualityHint } from '../../../../shared/sceneWeather'

export function AtmosphereIcon({
  iconId,
  size = 14,
  className
}: {
  iconId: AtmosphereIconId
  size?: number
  className?: string
}) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    className,
    'aria-hidden': true as const
  }

  switch (iconId) {
    case 'sun':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="3" />
          <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.58 3.58l1.06 1.06M11.36 11.36l1.06 1.06M12.42 3.58l-1.06 1.06M4.64 11.36l-1.06 1.06" />
        </svg>
      )
    case 'sun_cloud_rain':
      return (
        <svg {...common}>
          <path d="M5.5 5.25a2.25 2.25 0 1 1 3.7-1.72" />
          <path d="M4.5 11.25h6.75a2.25 2.25 0 0 0 .28-4.48A3.25 3.25 0 0 0 5.3 6.2a2.5 2.5 0 0 0-.8 5.05Z" />
          <path d="M6 13.25l-.5 1.25M9.5 13.25l-.5 1.25" />
        </svg>
      )
    case 'rain_shower':
      return (
        <svg {...common}>
          <path d="M4.5 10.25h7a2.25 2.25 0 0 0 .3-4.48A3.5 3.5 0 0 0 5.05 5.2a2.5 2.5 0 0 0-.55 5.05Z" />
          <path d="M5.75 12.5l-.75 1.75M8.5 12.5l-.75 1.75M11.25 12.5l-.75 1.75" />
        </svg>
      )
    case 'sprout':
      return (
        <svg {...common}>
          <path d="M8 14V7.5" />
          <path d="M8 9.25C8 6.25 5.75 4.25 3 4.25c0 2.75 2 5 5 5Z" />
          <path d="M8 7.5c0-2.75 2.15-4.75 5-4.75 0 2.75-2.1 4.75-5 4.75Z" />
        </svg>
      )
    case 'snowflake':
      return (
        <svg {...common}>
          <path d="M8 1.75v12.5M2.5 5l11 6M13.5 5l-11 6" />
          <path d="M6.75 3L8 4.25 9.25 3M6.75 13L8 11.75 9.25 13M3.75 4.25l.3 1.7-1.65.55M12.25 11.75l-.3-1.7 1.65-.55" />
        </svg>
      )
    case 'sunrise':
      return (
        <svg {...common}>
          <path d="M2 12.5h12M4.5 12.5a3.5 3.5 0 0 1 7 0M8 3.25v3M4.2 6.5l1.2 1.2M11.8 6.5l-1.2 1.2" />
        </svg>
      )
    case 'sunset':
      return (
        <svg {...common}>
          <path d="M2 12.5h12M4.5 12.5a3.5 3.5 0 0 1 7 0M8 6.25v-3M6.25 4.75 8 6.5l1.75-1.75" />
        </svg>
      )
    case 'moon_stars':
      return (
        <svg {...common}>
          <path d="M12.75 10.2A5 5 0 1 1 5.8 3.25a4 4 0 0 0 6.95 6.95Z" />
          <path d="M12 3v2M11 4h2" />
        </svg>
      )
    case 'fog_mist':
      return (
        <svg {...common}>
          <path d="M3 6.25h10M2 9.25h12M4 12.25h8" />
        </svg>
      )
  }
}

export function getAtmosphereToneClass(tone: AtmosphereAccentTone): string {
  return `is-tone-${tone}`
}

export type SceneAtmospherePickerVariant = 'compact' | 'cockpitPill' | 'readonlyBadge'

export interface SceneAtmospherePickerProps {
  spec: WorldAtmosphereSpec | null | undefined
  selectedId: string | null | undefined
  onSelect?: (preset: SceneAtmospherePreset) => void
  variant?: SceneAtmospherePickerVariant
  qualityPreset?: 'low' | 'standard' | 'high' | null
  isConstrainedRuntime?: boolean
  readOnlySuffix?: string
  showMemoryHint?: boolean
  className?: string
  testIdPrefix?: string
}

/**
 * Single cross-entry SceneAtmospherePicker component reused across:
 * - L2 Segment Detail left column (`variant="compact"`)
 * - Unified LaunchModal & Course Companion box (`variant="compact"`)
 * - 6-Seat Squad Staging Room (`variant="compact"` for Host, `variant="readonlyBadge"` for Member)
 * - 3D Roam bottom 0-blur control dock (`variant="cockpitPill"`)
 *
 * Automatically collapses to 0 height (`null`) on single-atmosphere worlds (`presets.length <= 1`).
 */
export function SceneAtmospherePicker({
  spec,
  selectedId,
  onSelect,
  variant = 'compact',
  qualityPreset,
  isConstrainedRuntime = false,
  readOnlySuffix,
  showMemoryHint = false,
  className,
  testIdPrefix = 'atmosphere'
}: SceneAtmospherePickerProps) {
  if (!spec || spec.presets.length <= 1) return null

  const activePreset =
    spec.presets.find(p => p.id === selectedId) ??
    spec.presets.find(p => p.id === spec.defaultId) ??
    spec.presets[0]

  if (!activePreset) return null

  if (variant === 'readonlyBadge') {
    return (
      <span
        className={`cs-atmo-badge ${getAtmosphereToneClass(activePreset.accentTone)}${className ? ` ${className}` : ''}`}
        data-testid={`${testIdPrefix}-readonly-badge`}
        data-atmosphere-id={activePreset.id}
      >
        <AtmosphereIcon iconId={activePreset.iconId} size={13} className="cs-atmo-badge__icon" />
        <span>
          {activePreset.label}
          {readOnlySuffix ? `（${readOnlySuffix}）` : ''}
        </span>
      </span>
    )
  }

  const isScrollable = spec.presets.length >= 4
  const qualityHint =
    variant === 'compact'
      ? getAtmosphereQualityHint(activePreset, qualityPreset, isConstrainedRuntime)
      : null

  if (variant === 'cockpitPill') {
    return (
      <div
        className={`cs-atmo-cockpit${className ? ` ${className}` : ''}`}
        data-testid={`${testIdPrefix}-cockpit-picker`}
      >
        <span className="cs-atmo-cockpit__label">{spec.dimensionTitle}</span>
        <div
          className={isScrollable ? 'cs-atmo-cockpit__track is-scrollable' : 'cs-atmo-cockpit__track'}
          role="group"
          aria-label={spec.dimensionTitle}
        >
          {spec.presets.map(preset => {
            const active = preset.id === activePreset.id
            return (
              <button
                key={preset.id}
                type="button"
                className={
                  active
                    ? `cs-atmo-cockpit__opt is-active ${getAtmosphereToneClass(preset.accentTone)}`
                    : 'cs-atmo-cockpit__opt'
                }
                aria-pressed={active}
                onClick={() => onSelect?.(preset)}
                data-testid={`${testIdPrefix}-opt-${preset.id}`}
              >
                <AtmosphereIcon iconId={preset.iconId} size={14} className="cs-atmo-cockpit__icon" />
                <span>{preset.label}</span>
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div
      className={`cs-atmo-picker${className ? ` ${className}` : ''}`}
      data-testid={`${testIdPrefix}-picker`}
      data-atmosphere-kind={spec.kind}
    >
      <div className="cs-atmo-picker__head">
        <span className="cs-atmo-picker__title">{spec.dimensionTitle}</span>
        {showMemoryHint && (
          <span className="cs-atmo-picker__memory">自动记忆偏好 · 切路线不重置</span>
        )}
      </div>

      <div
        className={isScrollable ? 'cs-atmo-picker__track is-scrollable' : 'cs-atmo-picker__track'}
        role="group"
        aria-label={spec.dimensionTitle}
      >
        {spec.presets.map(preset => {
          const active = preset.id === activePreset.id
          return (
            <button
              key={preset.id}
              type="button"
              className={
                active
                  ? `cs-atmo-picker__opt is-active ${getAtmosphereToneClass(preset.accentTone)}`
                  : 'cs-atmo-picker__opt'
              }
              aria-pressed={active}
              onClick={() => onSelect?.(preset)}
              data-testid={`${testIdPrefix}-opt-${preset.id}`}
            >
              <AtmosphereIcon iconId={preset.iconId} size={14} className="cs-atmo-picker__icon" />
              <span className="cs-atmo-picker__opt-label">{preset.label}</span>
              {preset.highlightTag && (
                <span className="cs-atmo-picker__highlight">{preset.highlightTag}</span>
              )}
            </button>
          )
        })}
      </div>

      {qualityHint && (
        <div className="cs-atmo-picker__hint" role="note" data-testid={`${testIdPrefix}-quality-hint`}>
          {qualityHint}
        </div>
      )}
    </div>
  )
}

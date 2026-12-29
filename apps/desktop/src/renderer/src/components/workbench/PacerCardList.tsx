import { PACER_DEFAULT_WEIGHT_KG, PACER_MAX_WKG, PACER_MIN_WKG } from '../../activity/localPacerController'
import { IconX } from './WorkbenchIcons'
import { MAX_SOLO_PACERS, type LocalPacerCardItem } from './workbenchTypes'

export const PACER_CARD_PRESET_WKGS = [2.5, 3.0, 3.5, 4.0] as const

export function clampPacerWkg(value: number): number {
  if (!Number.isFinite(value)) return 3.0
  return Math.round(Math.min(PACER_MAX_WKG, Math.max(PACER_MIN_WKG, value)) * 10) / 10
}

export function resolveEffectivePacerWeightKg(weightKg: number | null | undefined): number {
  return typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg >= 30 && weightKg <= 200
    ? weightKg
    : PACER_DEFAULT_WEIGHT_KG
}

export function nextDefaultPacerWkg(existing: readonly { targetWkg: number }[]): number {
  if (existing.length === 0) return 3.0
  const last = existing[existing.length - 1]
  return clampPacerWkg(last.targetWkg + 0.5)
}

export function computePacerWatts(targetWkg: number, weightKg: number | null | undefined): number {
  return Math.round(clampPacerWkg(targetWkg) * resolveEffectivePacerWeightKg(weightKg))
}

export type PacerCardListProps = {
  pacers: readonly LocalPacerCardItem[]
  weightKg: number
  onAdd(): void
  onUpdateWkg(id: string, nextWkg: number): void
  onRemove(id: string): void
}

export function PacerCardList({ pacers, weightKg, onAdd, onUpdateWkg, onRemove }: PacerCardListProps) {
  const effectiveWeight = resolveEffectivePacerWeightKg(weightKg)
  const atLimit = pacers.length >= MAX_SOLO_PACERS
  const remaining = Math.max(0, MAX_SOLO_PACERS - pacers.length)

  return (
    <section className="wb-pacer-box" aria-label="本地配速兔子设置" data-testid="pacer-card-list">
      <div className="wb-pacer-box__head">
        <div>
          <div className="wb-param-title">配速兔子（本地 · 离线可用）</div>
          <div className="wb-param-hint">按你的体重换算功率，同 W/kg 速度 100% 齐平</div>
        </div>
        <span className="wb-pacer-counter" data-testid="pacer-card-count">
          已添 {pacers.length} / {MAX_SOLO_PACERS}
        </span>
      </div>

      {pacers.length > 0 && (
        <div className="wb-pacer-cards">
          {pacers.map((pacer, index) => {
            const watts = computePacerWatts(pacer.targetWkg, effectiveWeight)
            return (
              <div
                key={pacer.id}
                className="wb-pacer-card"
                data-testid={`pacer-card-${index}`}
                data-pacer-id={pacer.id}
              >
                <div className="wb-pacer-card__top">
                  <span className="wb-pacer-card__title">
                    <span className="wb-pacer-card__bolt" aria-hidden="true">⚡</span>
                    <span>兔子 #{index + 1}</span>
                  </span>

                  <div className="wb-pacer-card__presets" role="group" aria-label={`兔子 #${index + 1} 快捷功体比`}>
                    {PACER_CARD_PRESET_WKGS.map(preset => {
                      const active = Math.abs(pacer.targetWkg - preset) < 0.05
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={active ? 'wb-chip wb-chip--on wb-chip--xs' : 'wb-chip wb-chip--xs'}
                          onClick={() => onUpdateWkg(pacer.id, preset)}
                          data-testid={`pacer-card-${index}-preset-${preset.toFixed(1)}`}
                        >
                          {preset.toFixed(1)}
                        </button>
                      )
                    })}
                  </div>

                  <div className="wb-stepper wb-stepper--compact" data-testid={`pacer-card-${index}-stepper`}>
                    <button
                      type="button"
                      className="wb-step-btn"
                      disabled={pacer.targetWkg <= PACER_MIN_WKG}
                      onClick={() => onUpdateWkg(pacer.id, clampPacerWkg(pacer.targetWkg - 0.1))}
                      aria-label={`降低兔子 #${index + 1} W/kg`}
                      data-testid={`pacer-card-${index}-dec`}
                    >
                      −
                    </button>
                    <span className="wb-pacer-card__wkg" data-testid={`pacer-card-${index}-wkg`}>
                      {pacer.targetWkg.toFixed(1)} W/kg
                    </span>
                    <button
                      type="button"
                      className="wb-step-btn"
                      disabled={pacer.targetWkg >= PACER_MAX_WKG}
                      onClick={() => onUpdateWkg(pacer.id, clampPacerWkg(pacer.targetWkg + 0.1))}
                      aria-label={`提高兔子 #${index + 1} W/kg`}
                      data-testid={`pacer-card-${index}-inc`}
                    >
                      +
                    </button>
                  </div>

                  <button
                    type="button"
                    className="wb-pacer-card__remove"
                    onClick={() => onRemove(pacer.id)}
                    aria-label={`移除兔子 #${index + 1}`}
                    data-testid={`pacer-card-${index}-remove`}
                  >
                    <IconX size={13} />
                  </button>
                </div>

                <div className="wb-pacer-card__watts" data-testid={`pacer-card-${index}-watts`}>
                  ≈ {watts} W（按 {Math.round(effectiveWeight)} kg 换算）
                </div>
              </div>
            )
          })}
        </div>
      )}

      <button
        type="button"
        className="wb-pacer-add-btn"
        disabled={atLimit}
        onClick={onAdd}
        data-testid="pacer-card-add"
      >
        {atLimit
          ? `已达上限（${MAX_SOLO_PACERS} 只）`
          : pacers.length === 0
            ? `＋ 添加配速兔子（最多 ${MAX_SOLO_PACERS} 只）`
            : `＋ 添加配速兔子（还可添加 ${remaining} 只）`}
      </button>
    </section>
  )
}

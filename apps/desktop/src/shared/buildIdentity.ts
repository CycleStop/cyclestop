// Injected at build time. No runtime configuration or pack can enable this profile.
export interface BuildIdentity {
  packageName: string
  productName: string
  developmentName: string
  appId: string
  msix: { productName: string }
  platform: string
  api: string
  distribution: string
  externalOrigins: string[]
  loginOrigin: string
  source: string
  product: string
  authExternalVariable: string
  legacyLimitVariable: string
  authModeVariable: string
}

export const buildIdentity = import.meta.env.CYCLESTOP_OFFICIAL_IDENTITY as BuildIdentity | null | undefined
if (import.meta.env.CYCLESTOP_PACK_MODE === 'official' && !buildIdentity) {
  throw new Error('MISSING_BUILD_IDENTITY')
}
export const platformOriginDefault = buildIdentity?.platform ?? 'https://example.invalid'
export const apiOriginDefault = buildIdentity?.api ?? 'https://example.invalid'
export const sessionSource = buildIdentity?.source ?? 'cyclekit'
export const productKey = buildIdentity?.product ?? 'cyclestop-cyclekit'
export const communityLabel = buildIdentity ? null : 'Community Build · Powered by CycleStop Open Core（非官方签名发行版）'

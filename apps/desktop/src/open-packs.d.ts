import type { CanonicalSegmentDefinition } from './shared/segmentContracts'

export type CycleStopPackMode = 'demo' | 'official'

export type OpenPackType = 'scene' | 'rider' | 'skin' | 'hud'

export type OpenPackSource = 'demo' | 'local' | 'official'

export interface OpenPackLocalizedText {
  readonly 'zh-CN'?: string
  readonly en?: string
  readonly [locale: string]: string | undefined
}

export interface OpenPackAuthor {
  readonly name: string
  readonly id?: string
  readonly role?: string
  readonly homepage?: string
  readonly repository?: string
}

export interface OpenPackContributor {
  readonly name: string
  readonly role: string
  readonly id?: string
  readonly homepage?: string
  readonly repository?: string
  readonly contributionNote?: string
}

export interface OpenPackFileEntry {
  readonly path: string
  readonly mediaType: string
  readonly bytes: number
  readonly sha256: string
  readonly rights: string
}

export interface OpenPackRightsEntry {
  readonly id: string
  readonly source: string
  readonly holder: string
  readonly license: string
  readonly redistributionScope: string
  readonly sourceVersion?: string
  readonly sourceUrl?: string
  readonly licenseTextPath?: string
  readonly proofRef?: string
  readonly modifications?: string
  readonly attributionText?: string
}

export interface OpenPackManifest {
  readonly schemaVersion: string
  readonly type: OpenPackType
  readonly id: string
  readonly version: string
  readonly engineApi: string
  readonly name: OpenPackLocalizedText
  readonly entry: string
  readonly targetZone?: string
  readonly capabilities: readonly string[]
  readonly license: string
  readonly author: OpenPackAuthor
  readonly contributors: readonly OpenPackContributor[]
  readonly homepage?: string
  readonly repository?: string
  readonly contributionNote?: string
  readonly files: readonly OpenPackFileEntry[]
  readonly rights: readonly OpenPackRightsEntry[]
  readonly [key: string]: unknown
}

export type OpenPackSegmentData = CanonicalSegmentDefinition & {
  readonly contentHash?: string
}

export interface OpenPackIndexEntry {
  readonly source: OpenPackSource
  readonly path: string
  readonly digest: string
  readonly manifest: OpenPackManifest
  readonly entry: Record<string, unknown>
  readonly segmentId?: string
  readonly segment?: OpenPackSegmentData
}

export interface OpenPacksIndex {
  readonly schemaVersion: string
  readonly packs: readonly OpenPackIndexEntry[]
  readonly thirdPartyNotices?: string
  readonly packAttributions?: string
}

declare global {
  interface ImportMetaEnv {
    readonly CYCLESTOP_PACK_MODE?: CycleStopPackMode
    readonly CYCLESTOP_BUILD_NUMBER?: string
  }
}

declare module 'virtual:cyclestop-open-packs' {
  const openPacksIndex: OpenPacksIndex
  export default openPacksIndex
}

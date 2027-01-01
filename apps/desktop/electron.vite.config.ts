import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import openPacksPlugin, { desktopIdentity, resolvePackMode } from './openPacksPlugin'
import {
  openPacksStagingPlugin,
  resolveBuildTimeTrustedOfficialDigests,
  stageOpenPacksToOut
} from './openPacksStagingPlugin'

const packMode = resolvePackMode()
const identity = desktopIdentity(packMode)
const trustedOfficialDigests = resolveBuildTimeTrustedOfficialDigests(packMode)

const VALID_BUILD_NUMBER_RE = /^[A-Za-z0-9._-]{1,32}$/

export function resolveBuildNumber(raw: string | undefined = process.env.CYCLESTOP_BUILD_NUMBER): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '0' || !VALID_BUILD_NUMBER_RE.test(trimmed)) return ''
  return trimmed
}

const buildNumber = resolveBuildNumber()
const stagedOpenPacks = stageOpenPacksToOut({
  packMode,
  outOpenPacksDir: resolve(process.env.CYCLESTOP_DESKTOP_OUT_DIR || 'out', 'open-packs')
})

const packModeDefine = {
  'import.meta.env.CYCLESTOP_OFFICIAL_IDENTITY': JSON.stringify(identity),
  'import.meta.env.CYCLESTOP_PACK_MODE': JSON.stringify(packMode),
  'import.meta.env.CYCLESTOP_BUILD_NUMBER': JSON.stringify(buildNumber)
}
const mainDefine = {
  ...packModeDefine,
  'import.meta.env.CYCLESTOP_TRUSTED_OFFICIAL_DIGESTS': JSON.stringify(trustedOfficialDigests)
}

export default defineConfig({
  main: {
    define: mainDefine,
    plugins: [
      ...(packMode === 'official' ? [openPacksPlugin({ packMode, target: 'main' })] : []),
      openPacksStagingPlugin({
        packMode,
        outOpenPacksDir: stagedOpenPacks.outOpenPacksDir,
        alreadyStagedInProcess: stagedOpenPacks.staged
      })
    ],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          runtimeWorker: resolve('src/main/runtimeWorker.ts')
        }
      }
    }
  },
  preload: {
    define: packModeDefine,
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          site: resolve('src/preload/site.ts'),
          identity: resolve('src/preload/identity.ts'),
          audioSink: resolve('src/preload/audioSink.ts'),
          embeddedWeb: resolve('src/preload/embeddedWeb.ts'),
          authModal: resolve('src/preload/authModal.ts')
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    define: packModeDefine,
    plugins: [
      openPacksPlugin({
        packMode,
        ...(stagedOpenPacks.staged ? { prebuiltOutDir: stagedOpenPacks.outOpenPacksDir } : {})
      }),
      react()
    ]
  }
})

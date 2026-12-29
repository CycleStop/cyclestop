import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import openPacksPlugin, { resolvePackMode } from './openPacksPlugin'

const rootDir = dirname(fileURLToPath(import.meta.url))

function renameMobileHtmlToIndex(): Plugin {
  return {
    name: 'cyclekit-mobile3d-rename-index-html',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = bundle['mobile-3d.html']
      if (entry) {
        entry.fileName = 'index.html'
        bundle['index.html'] = entry
        delete bundle['mobile-3d.html']
      }
    }
  }
}

export default defineConfig(({ command, mode }) => {
  const enablePreview = command === 'serve' || mode === 'development' || mode === 'mobile-preview'
  const packMode = resolvePackMode()
  return {
    root: rootDir,
    base: './',
    publicDir: false,
    assetsInclude: [],
    define: {
      'import.meta.env.CYCLEKIT_MOBILE_3D_BUILD': 'true',
      'import.meta.env.CYCLESTOP_PACK_MODE': JSON.stringify(packMode),
      __CYCLEKIT_MOBILE_3D_PREVIEW__: JSON.stringify(enablePreview)
    },
    plugins: [openPacksPlugin({ packMode, target: 'mobile' }), renameMobileHtmlToIndex()],
    build: {
      outDir: resolve(rootDir, process.env.CYCLESTOP_MOBILE_3D_OUT_DIR || 'dist-mobile-3d'),
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: false,
      rollupOptions: {
        input: resolve(rootDir, 'mobile-3d.html')
      }
    }
  }
})

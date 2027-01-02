import { bootMobile3DViewport } from './main'

// Android 和 iPadOS 共用 WebGPU 优先的离线入口；应急回滚可单独构建 mobile-webgl。
function boot() {
  const mode = import.meta.env.MODE
  const disablePreview = !(import.meta.env.DEV || mode === 'mobile-preview')
  if (mode === 'mobile-webgl') {
    bootMobile3DViewport({ disablePreview })
    return
  }
  const compatibility = mode === 'android-webgpu-compat-host'
  bootMobile3DViewport({
    disablePreview,
    webGpu: {
      featureLevel: compatibility ? 'compatibility' : 'auto',
      load: async () => (await import('../renderer/src/activity/webgpu/rideEngine')).runWebGpuRide,
      onStatus(message) {
        if (typeof document !== 'undefined' && document.documentElement) {
          document.documentElement.dataset.loadingStatus = message
        }
      }
    }
  })
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true })
else boot()

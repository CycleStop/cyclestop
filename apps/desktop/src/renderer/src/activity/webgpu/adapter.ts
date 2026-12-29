// 这个入口不导入 Three 的节点引擎。没有硬件适配器的 WebView 无需加载整套 WebGPU 渲染模块。
export async function requestRideAdapter(signal: AbortSignal) {
  signal.throwIfAborted()
  if (typeof navigator === 'undefined' || !navigator.gpu?.requestAdapter) throw new Error('当前环境未提供 WebGPU')
  const request = { powerPreference: 'high-performance', featureLevel: 'compatibility' } as const
  const adapter = await navigator.gpu.requestAdapter(request)
  signal.throwIfAborted()
  if (!adapter || adapter.info?.isFallbackAdapter || ('isFallbackAdapter' in adapter && adapter.isFallbackAdapter)) {
    throw new Error('未找到可用的硬件 WebGPU 适配器')
  }
  return adapter
}

import {
  CYCLEKIT_3D_PORT_INIT,
  parseInboundMessage,
  serializeOutboundMessage,
  type InboundMessage,
  type OutboundMessage
} from './protocol'

export type MessagePortLike = {
  onmessage: ((event: MessageEvent) => void) | null
  postMessage(data: unknown): void
  start?(): void
  close?(): void
}

export type WindowMessageTarget = {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

export type PortBridgeOptions = {
  target: WindowMessageTarget
  onInbound(message: InboundMessage): void
  onHostConnected?(reconnected: boolean): void
  onInvalidMessage?(raw: unknown): void
}

export type PortBridge = {
  send(message: OutboundMessage): void
  isConnected(): boolean
  dispose(): void
}

/**
 * Android WebView `WebMessagePort` handshake & JSON router.
 * Buffers outbound messages (e.g. initial `ready`) until the Android host delivers
 * `event.data === 'cyclekit-3d-port-init'` with `event.ports[0]`.
 */
export function createMobilePortBridge(options: PortBridgeOptions): PortBridge {
  let port: MessagePortLike | null = null
  let disposed = false
  const pendingOutbound: OutboundMessage[] = []

  function flushPending() {
    if (!port || disposed) return
    while (pendingOutbound.length > 0) {
      const next = pendingOutbound.shift()!
      port.postMessage(serializeOutboundMessage(next))
    }
  }

  function attachPort(nextPort: MessagePortLike) {
    const reconnected = port !== null
    if (port && port !== nextPort) {
      port.onmessage = null
      try {
        port.close?.()
      } catch {
        // Ignore already-closed port.
      }
    }
    port = nextPort
    port.onmessage = (event: MessageEvent) => {
      if (disposed) return
      const parsed = parseInboundMessage(event.data)
      if (!parsed) {
        options.onInvalidMessage?.(event.data)
        return
      }
      options.onInbound(parsed)
    }
    port.start?.()
    flushPending()
    options.onHostConnected?.(reconnected)
  }

  const onWindowMessage = (event: MessageEvent) => {
    if (disposed) return
    if (event.data !== CYCLEKIT_3D_PORT_INIT) return
    const incomingPort = event.ports?.[0] as unknown as MessagePortLike | undefined
    if (!incomingPort) return
    attachPort(incomingPort)
  }

  options.target.addEventListener('message', onWindowMessage)

  return {
    send(message: OutboundMessage): void {
      if (disposed) return
      if (!port) {
        // Keep only the latest stats frame while waiting for host port attachment to avoid unbounded growth.
        if (message.type === 'stats') {
          const existingIdx = pendingOutbound.findIndex(item => item.type === 'stats')
          if (existingIdx >= 0) pendingOutbound.splice(existingIdx, 1)
        }
        if (pendingOutbound.length >= 16) pendingOutbound.shift()
        pendingOutbound.push(message)
        return
      }
      port.postMessage(serializeOutboundMessage(message))
    },

    isConnected(): boolean {
      return port !== null
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      options.target.removeEventListener('message', onWindowMessage)
      if (port) {
        port.onmessage = null
        try {
          port.close?.()
        } catch {
          // Ignore close error on teardown.
        }
        port = null
      }
      pendingOutbound.length = 0
    }
  }
}

package cn.cyclestop.cyclekit.ble

import android.content.Context

/**
 * Physical BLE transport factory used ONLY when the user explicitly opts into `adapter=ble`.
 * Default public demo/offline builds run in-process Rust RigSim via [RigSimNoOpBleTransport]
 * and never invoke this factory.
 */
object BleTransportFactory {
    fun create(
        context: Context,
        listener: AndroidGattEventListener,
        screenOffLogger: ScreenOffObserverLogger? = null
    ): BleTransportPort {
        return AndroidGattTransport(
            context = context,
            listener = listener,
            screenOffLogger = screenOffLogger
        )
    }
}

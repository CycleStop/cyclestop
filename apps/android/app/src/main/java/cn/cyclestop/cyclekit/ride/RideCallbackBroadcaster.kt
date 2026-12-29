package cn.cyclestop.cyclekit.ride

import android.os.IInterface
import android.os.RemoteCallbackList
import cn.cyclestop.cyclekit.ride.aidl.IRideCallback
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Abstraction over [RemoteCallbackList] so [RideCallbackBroadcaster] can be stress-tested
 * on pure JVM without Android Binder runtime.
 */
interface RideCallbackRegistry<T> {
    fun register(callback: T): Boolean
    fun unregister(callback: T): Boolean
    fun beginBroadcast(): Int
    fun getBroadcastItem(index: Int): T
    fun finishBroadcast()
    fun kill()
}

class RemoteCallbackListRegistry<T : IInterface>(
    private val delegate: RemoteCallbackList<T> = RemoteCallbackList()
) : RideCallbackRegistry<T> {
    override fun register(callback: T): Boolean = delegate.register(callback)
    override fun unregister(callback: T): Boolean = delegate.unregister(callback)
    override fun beginBroadcast(): Int = delegate.beginBroadcast()
    override fun getBroadcastItem(index: Int): T = delegate.getBroadcastItem(index)
    override fun finishBroadcast() = delegate.finishBroadcast()
    override fun kill() = delegate.kill()
}

/**
 * Dedicated single-threaded broadcaster for [RemoteCallbackList] (P0-3).
 *
 * Guarantees that `beginBroadcast()` / `finishBroadcast()` are NEVER invoked concurrently
 * across GATT callback threads, Rust engine threads, Rust BLE threads, Binder threads, or
 * the main thread. Every broadcast runs strictly serialized on `"cyclekit-ride-bcast"`, with
 * `try/catch(Throwable)` around item dispatch and guaranteed `finishBroadcast()` in `finally`.
 */
class RideCallbackBroadcaster<T>(
    private val registry: RideCallbackRegistry<T>,
    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "cyclekit-ride-bcast").apply { isDaemon = true }
    },
    private val ownsExecutor: Boolean = true
) {
    private val closed = AtomicBoolean(false)

    fun register(callback: T, onRegistered: (() -> Unit)? = null) {
        if (closed.get()) return
        runCatching {
            executor.execute {
                if (closed.get()) return@execute
                runCatching { registry.register(callback) }
                if (onRegistered != null) {
                    runCatching { onRegistered() }
                }
            }
        }
    }

    fun unregister(callback: T) {
        if (closed.get()) return
        runCatching {
            executor.execute {
                if (closed.get()) return@execute
                runCatching { registry.unregister(callback) }
            }
        }
    }

    fun broadcast(action: (T) -> Unit) {
        if (closed.get()) return
        runCatching {
            executor.execute {
                if (closed.get()) return@execute
                var began = false
                try {
                    val count = registry.beginBroadcast()
                    began = true
                    for (i in 0 until count) {
                        try {
                            action(registry.getBroadcastItem(i))
                        } catch (_: Throwable) {
                            // Isolate dead Binder / callback exceptions so remaining listeners receive updates
                        }
                    }
                } catch (_: Throwable) {
                    // Never allow broadcaster thread to crash
                } finally {
                    if (began) {
                        runCatching { registry.finishBroadcast() }
                    }
                }
            }
        }
    }

    fun shutdown() {
        if (!closed.compareAndSet(false, true)) return
        runCatching {
            executor.execute {
                runCatching { registry.kill() }
            }
        }
        if (ownsExecutor) {
            executor.shutdown()
        }
    }

    companion object {
        fun forAidl(): RideCallbackBroadcaster<IRideCallback> =
            RideCallbackBroadcaster(RemoteCallbackListRegistry())
    }
}

fun RideCallbackBroadcaster<IRideCallback>.broadcastTelemetry(json: String) {
    broadcast { it.onTelemetryDelta(json) }
}

fun RideCallbackBroadcaster<IRideCallback>.broadcastServiceState(json: String) {
    broadcast { it.onServiceStateChanged(json) }
}

fun RideCallbackBroadcaster<IRideCallback>.broadcastScanResult(json: String) {
    broadcast { it.onScanResult(json) }
}

fun RideCallbackBroadcaster<IRideCallback>.broadcastRuntimeError(code: String, message: String) {
    broadcast { it.onRuntimeError(code, message) }
}

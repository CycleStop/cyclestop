package cn.cyclestop.cyclekit.ble

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Pure-Kotlin structured observer & JSONL logger for the M0 15-minute screen-off BLE continuity test.
 * Tracks HR & FTMS notification packet counts, inter-packet max gaps while screen is off,
 * disconnect/reconnect events, and onTaskRemoved survival markers.
 */
class ScreenOffObserverLogger(
    private val logFile: File? = null,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val maxRecentEvents: Int = 200
) {
    data class Snapshot(
        val screenOn: Boolean,
        val screenOffStartedAtMs: Long?,
        val totalScreenOffMs: Long,
        val ftmsPacketsWhileScreenOff: Long,
        val hrPacketsWhileScreenOff: Long,
        val maxFtmsGapMsWhileScreenOff: Long,
        val maxHrGapMsWhileScreenOff: Long,
        val disconnectsWhileScreenOff: Int,
        val reconnectsWhileScreenOff: Int,
        val taskRemovedCount: Int,
        val recentEventCount: Int
    ) {
        fun toJson(): JSONObject = JSONObject().apply {
            put("screenOn", screenOn)
            put("screenOffStartedAtMs", screenOffStartedAtMs ?: JSONObject.NULL)
            put("totalScreenOffMs", totalScreenOffMs)
            put("ftmsPacketsWhileScreenOff", ftmsPacketsWhileScreenOff)
            put("hrPacketsWhileScreenOff", hrPacketsWhileScreenOff)
            put("maxFtmsGapMsWhileScreenOff", maxFtmsGapMsWhileScreenOff)
            put("maxHrGapMsWhileScreenOff", maxHrGapMsWhileScreenOff)
            put("disconnectsWhileScreenOff", disconnectsWhileScreenOff)
            put("reconnectsWhileScreenOff", reconnectsWhileScreenOff)
            put("taskRemovedCount", taskRemovedCount)
            put("recentEventCount", recentEventCount)
        }
    }

    private val lock = Any()
    private var screenOn: Boolean = true
    private var screenOffStartedAtMs: Long? = null
    private var accumulatedScreenOffMs: Long = 0L

    private var ftmsPacketsWhileScreenOff: Long = 0L
    private var hrPacketsWhileScreenOff: Long = 0L
    private var lastFtmsPacketMs: Long? = null
    private var lastHrPacketMs: Long? = null
    private var maxFtmsGapMsWhileScreenOff: Long = 0L
    private var maxHrGapMsWhileScreenOff: Long = 0L

    private var disconnectsWhileScreenOff: Int = 0
    private var reconnectsWhileScreenOff: Int = 0
    private var taskRemovedCount: Int = 0

    private val recentEvents = ArrayDeque<String>()

    fun recordScreenState(isScreenOn: Boolean, note: String = "") {
        val ts = nowMs()
        synchronized(lock) {
            if (!isScreenOn && screenOn) {
                screenOn = false
                screenOffStartedAtMs = ts
                lastFtmsPacketMs = ts
                lastHrPacketMs = ts
                appendEventLocked("screen_off", ts, mapOf("note" to note))
            } else if (isScreenOn && !screenOn) {
                val started = screenOffStartedAtMs
                if (started != null && ts >= started) {
                    accumulatedScreenOffMs += (ts - started)
                }
                screenOn = true
                screenOffStartedAtMs = null
                appendEventLocked(
                    "screen_on",
                    ts,
                    mapOf(
                        "note" to note,
                        "totalScreenOffMs" to accumulatedScreenOffMs
                    )
                )
            } else {
                appendEventLocked(
                    if (isScreenOn) "screen_on_noop" else "screen_off_noop",
                    ts,
                    mapOf("note" to note)
                )
            }
        }
    }

    fun recordFtmsPacket(powerWatts: Int? = null, cadenceRpm: Int? = null) {
        val ts = nowMs()
        synchronized(lock) {
            if (!screenOn) {
                ftmsPacketsWhileScreenOff++
                val prev = lastFtmsPacketMs
                if (prev != null && ts >= prev) {
                    val gap = ts - prev
                    if (gap > maxFtmsGapMsWhileScreenOff) {
                        maxFtmsGapMsWhileScreenOff = gap
                    }
                }
                lastFtmsPacketMs = ts
                if (ftmsPacketsWhileScreenOff == 1L || ftmsPacketsWhileScreenOff % 30L == 0L) {
                    appendEventLocked(
                        "screen_off_ftms_sample",
                        ts,
                        mapOf(
                            "count" to ftmsPacketsWhileScreenOff,
                            "maxGapMs" to maxFtmsGapMsWhileScreenOff,
                            "powerWatts" to (powerWatts ?: -1),
                            "cadenceRpm" to (cadenceRpm ?: -1)
                        )
                    )
                }
            } else {
                lastFtmsPacketMs = ts
            }
        }
    }

    fun recordHrPacket(bpm: Int? = null) {
        val ts = nowMs()
        synchronized(lock) {
            if (!screenOn) {
                hrPacketsWhileScreenOff++
                val prev = lastHrPacketMs
                if (prev != null && ts >= prev) {
                    val gap = ts - prev
                    if (gap > maxHrGapMsWhileScreenOff) {
                        maxHrGapMsWhileScreenOff = gap
                    }
                }
                lastHrPacketMs = ts
                if (hrPacketsWhileScreenOff == 1L || hrPacketsWhileScreenOff % 30L == 0L) {
                    appendEventLocked(
                        "screen_off_hr_sample",
                        ts,
                        mapOf(
                            "count" to hrPacketsWhileScreenOff,
                            "maxGapMs" to maxHrGapMsWhileScreenOff,
                            "bpm" to (bpm ?: -1)
                        )
                    )
                }
            } else {
                lastHrPacketMs = ts
            }
        }
    }

    fun recordDisconnect(address: String, status: Int) {
        val ts = nowMs()
        synchronized(lock) {
            if (!screenOn) {
                disconnectsWhileScreenOff++
            }
            appendEventLocked(
                "ble_disconnect",
                ts,
                mapOf(
                    "address" to redactAddress(address),
                    "status" to status,
                    "screenOn" to screenOn
                )
            )
        }
    }

    fun recordReconnect(address: String, mode: String) {
        val ts = nowMs()
        synchronized(lock) {
            if (!screenOn) {
                reconnectsWhileScreenOff++
            }
            appendEventLocked(
                "ble_reconnect",
                ts,
                mapOf(
                    "address" to redactAddress(address),
                    "mode" to mode,
                    "screenOn" to screenOn
                )
            )
        }
    }

    fun recordTaskRemoved(stillRiding: Boolean) {
        val ts = nowMs()
        synchronized(lock) {
            taskRemovedCount++
            appendEventLocked(
                "on_task_removed",
                ts,
                mapOf(
                    "stillRiding" to stillRiding,
                    "stopWithTask" to false,
                    "screenOn" to screenOn
                )
            )
        }
    }

    fun recordCustomEvent(event: String, details: Map<String, Any?> = emptyMap()) {
        val ts = nowMs()
        synchronized(lock) {
            appendEventLocked(event, ts, details)
        }
    }

    fun snapshot(): Snapshot {
        val ts = nowMs()
        synchronized(lock) {
            val activeDuration = if (!screenOn && screenOffStartedAtMs != null && ts >= screenOffStartedAtMs!!) {
                ts - screenOffStartedAtMs!!
            } else {
                0L
            }
            return Snapshot(
                screenOn = screenOn,
                screenOffStartedAtMs = screenOffStartedAtMs,
                totalScreenOffMs = accumulatedScreenOffMs + activeDuration,
                ftmsPacketsWhileScreenOff = ftmsPacketsWhileScreenOff,
                hrPacketsWhileScreenOff = hrPacketsWhileScreenOff,
                maxFtmsGapMsWhileScreenOff = maxFtmsGapMsWhileScreenOff,
                maxHrGapMsWhileScreenOff = maxHrGapMsWhileScreenOff,
                disconnectsWhileScreenOff = disconnectsWhileScreenOff,
                reconnectsWhileScreenOff = reconnectsWhileScreenOff,
                taskRemovedCount = taskRemovedCount,
                recentEventCount = recentEvents.size
            )
        }
    }

    fun summaryJson(): String {
        val snap = snapshot()
        val root = snap.toJson()
        val arr = JSONArray()
        synchronized(lock) {
            for (line in recentEvents.takeLast(25)) {
                arr.put(line)
            }
        }
        root.put("recentEvents", arr)
        return root.toString()
    }

    fun recentLines(): List<String> = synchronized(lock) { recentEvents.toList() }

    private fun appendEventLocked(event: String, tsMs: Long, fields: Map<String, Any?>) {
        val json = JSONObject().apply {
            put("tsMs", tsMs)
            put("event", event)
            for ((k, v) in fields) {
                put(k, v ?: JSONObject.NULL)
            }
        }
        val line = json.toString()
        recentEvents.addLast(line)
        while (recentEvents.size > maxRecentEvents) {
            recentEvents.removeFirst()
        }
        logFile?.let { file ->
            runCatching {
                file.parentFile?.mkdirs()
                file.appendText(line + "\n")
            }
        }
    }

    private fun redactAddress(address: String): String {
        val trimmed = address.trim()
        return if (trimmed.length >= 5) "**:${trimmed.takeLast(5)}" else "***"
    }
}

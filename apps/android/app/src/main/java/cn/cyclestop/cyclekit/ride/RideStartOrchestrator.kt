package cn.cyclestop.cyclekit.ride

import org.json.JSONObject

data class RideStartExecutionResult(
    val ok: Boolean,
    val responseJson: String,
    val launchKind: String? = null,
    val activeWorkoutId: String? = null,
    val activeRouteId: String? = null,
    val errorCode: String? = null,
    val errorDetail: String? = null
)

/**
 * Atomic create+start lifecycle coordinator for `CycleKitCoreEngine` inside the `:ride` process.
 *
 * Prevents orphaned `ActivityState::Created` deadlocks by:
 * 1. Checking `engineSnapshot` before `activity.create`:
 *    - Automatically cleaning up any abandoned unstarted `created` activity.
 *    - Returning structured `ACTIVITY_ALREADY_ACTIVE` if a live `waiting_for_motion`/`running`/`paused`
 *      session already exists (never destroying an ongoing ride silently).
 *    - Failing fast with `TRAINER_NOT_CONNECTED` before `activity.create` when no trainer is connected.
 * 2. Rolling back via `activity.end` (`start_failed_rollback`) whenever `activity.create` succeeded
 *    but `activity.start` fails or throws, keeping the engine cleanly ready for retry.
 */
class RideStartOrchestrator(
    private val commandAssembler: RideSessionCommandAssembler,
    private val getEngineSnapshotJson: () -> String,
    private val dispatchCommandJson: (String) -> String,
    private val nowMs: () -> Long = { System.currentTimeMillis() }
) {

    fun execute(launchConfigJson: String): RideStartExecutionResult {
        val assembled = when (val res = commandAssembler.assembleStartCommands(launchConfigJson)) {
            is RideStartAssemblyResult.Failure -> {
                return failureResult(stage = "assemble", code = res.code, detail = res.detail)
            }
            is RideStartAssemblyResult.Success -> res
        }

        // 1. Inspect authoritative engine state BEFORE calling activity.create
        val snapshotObj = runCatching { JSONObject(getEngineSnapshotJson()) }.getOrNull()
        val existingState = snapshotObj
            ?.optJSONObject("activity")
            ?.optString("state", "")
            ?.trim()
            ?.lowercase()
            .orEmpty()
        val trainerConn = snapshotObj
            ?.optJSONObject("devices")
            ?.optString("trainer_connection", "")
            ?.trim()
            ?.lowercase()
            .orEmpty()

        if (existingState == "created") {
            // Orphaned unstarted activity from an interrupted prior attempt — roll back cleanly.
            runCatching { dispatchRollbackEnd("abandoned_created_cleanup") }
        } else if (existingState in LIVE_ACTIVITY_STATES) {
            return failureResult(
                stage = "precheck",
                code = ERROR_ACTIVITY_ALREADY_ACTIVE,
                detail = "当前已有进行中的骑行会话（$existingState），可恢复进入座舱，或先结束并卸阻旧会话后再重新开骑",
                extraFields = mapOf("activityState" to existingState)
            )
        }

        if (trainerConn.isNotEmpty() && trainerConn != "connected") {
            return failureResult(
                stage = "precheck",
                code = ERROR_TRAINER_NOT_CONNECTED,
                detail = "骑行台尚未连接，请先前往「设备」页连接骑行台后再开始骑行"
            )
        }

        // 2. Dispatch activity.create
        val createResp = try {
            dispatchCommandJson(assembled.createCommandJson)
        } catch (t: Throwable) {
            val msg = t.message ?: t.javaClass.simpleName
            return failureResult(stage = "activity.create", code = "ACTIVITY_CREATE_FAILED", detail = msg)
        }

        val createCheck = RideSessionCommandAssembler.parseEngineCommandResponse(createResp)
        if (!createCheck.ok) {
            val code = createCheck.errorCode ?: "ACTIVITY_CREATE_REJECTED"
            val detail = createCheck.errorMessage ?: createResp
            return failureResult(stage = "activity.create", code = code, detail = detail)
        }

        // 3. Dispatch activity.start — roll back the Created activity atomically on ANY failure
        val startResp = try {
            dispatchCommandJson(assembled.startCommandJson)
        } catch (t: Throwable) {
            val msg = t.message ?: t.javaClass.simpleName
            val rolledBack = runCatching { dispatchRollbackEnd("start_failed_rollback") }.isSuccess
            val mappedCode = if (msg.contains("trainer is not connected", ignoreCase = true)) {
                ERROR_TRAINER_NOT_CONNECTED
            } else {
                "ACTIVITY_START_FAILED"
            }
            val friendlyDetail = if (mappedCode == ERROR_TRAINER_NOT_CONNECTED) {
                "骑行台尚未连接，请先前往「设备」页连接骑行台后再开始骑行"
            } else {
                msg
            }
            return failureResult(
                stage = "activity.start",
                code = mappedCode,
                detail = friendlyDetail,
                extraFields = mapOf("rolledBack" to rolledBack)
            )
        }

        val startCheck = RideSessionCommandAssembler.parseEngineCommandResponse(startResp)
        if (!startCheck.ok) {
            val rawCode = startCheck.errorCode ?: "ACTIVITY_START_REJECTED"
            val rawDetail = startCheck.errorMessage ?: startResp
            val rolledBack = runCatching { dispatchRollbackEnd("start_failed_rollback") }.isSuccess
            val isDisconnected = rawDetail.contains("trainer is not connected", ignoreCase = true)
            val code = if (isDisconnected) ERROR_TRAINER_NOT_CONNECTED else rawCode
            val detail = if (isDisconnected) {
                "骑行台尚未连接，请先前往「设备」页连接骑行台后再开始骑行"
            } else {
                rawDetail
            }
            return failureResult(
                stage = "activity.start",
                code = code,
                detail = detail,
                extraFields = mapOf("rolledBack" to rolledBack)
            )
        }

        val extracted = RideSessionCommandAssembler.extractFinishedRidePayload(createResp, startResp)
        val okJson = JSONObject().apply {
            put("ok", true)
            put("launchKind", assembled.launchKind)
            put("activityId", extracted.optString("activityId", ""))
        }.toString()

        return RideStartExecutionResult(
            ok = true,
            responseJson = okJson,
            launchKind = assembled.launchKind,
            activeWorkoutId = assembled.activeWorkoutId,
            activeRouteId = assembled.activeRouteId
        )
    }

    private fun dispatchRollbackEnd(reason: String) {
        val reqId = "cyclekit-rollback-${nowMs()}"
        val endCmd = JSONObject().apply {
            put("method", "activity.end")
            put("requestId", reqId)
            put(
                "params",
                JSONObject().apply {
                    put("request_id", reqId)
                    put("reason", reason)
                }
            )
        }.toString()
        dispatchCommandJson(endCmd)
    }

    private fun failureResult(
        stage: String,
        code: String,
        detail: String,
        extraFields: Map<String, Any> = emptyMap()
    ): RideStartExecutionResult {
        val json = JSONObject().apply {
            put("ok", false)
            put("stage", stage)
            put("error", code)
            put("detail", detail)
            for ((k, v) in extraFields) {
                put(k, v)
            }
        }.toString()
        return RideStartExecutionResult(
            ok = false,
            responseJson = json,
            errorCode = code,
            errorDetail = detail
        )
    }

    companion object {
        const val ERROR_TRAINER_NOT_CONNECTED: String = "TRAINER_NOT_CONNECTED"
        const val ERROR_ACTIVITY_ALREADY_ACTIVE: String = "ACTIVITY_ALREADY_ACTIVE"

        private val LIVE_ACTIVITY_STATES = setOf(
            "waiting_for_motion",
            "running",
            "paused",
            "ending"
        )
    }
}

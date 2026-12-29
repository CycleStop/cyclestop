package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.auth.LocalRideActionBridgeOutcome
import org.json.JSONArray
import org.json.JSONObject

data class LocalRideDeletionSyncOutcome(
    val result: LocalRideDeleteResult,
    val updatedRecords: List<LocalRideRecord>,
    val updatedWals: List<PendingWalRecord>,
    val pendingLocalRidesJson: JSONArray,
    val bridgeOutcome: LocalRideActionBridgeOutcome,
)

/**
 * Coordinates safe local `.fit` ride deletion across [OfflineCatalogRepository] and
 * [ExplicitFitUploadQueue], rescans authoritative disk state, and produces an
 * immediately pushable `localPendingRides` Bridge v2 payload.
 */
class LocalRideDeletionCoordinator(
    private val catalogRepository: OfflineCatalogRepository,
    private val uploadQueue: ExplicitFitUploadQueue,
) {
    fun deleteAndRescan(
        activityId: String,
        ownerScope: String,
        isRecording: (activityId: String, fitFilePath: String?) -> Boolean = { _, _ -> false },
    ): LocalRideDeletionSyncOutcome {
        val result = catalogRepository.deleteLocalRideRecord(
            activityId = activityId,
            ownerScope = ownerScope,
            isUploading = { fitPath -> uploadQueue.isUploadInProgress(fitPath) },
            isRecording = isRecording,
            onBeforeUnlinkCleanup = { fitPath -> uploadQueue.removeTaskIfNotUploading(fitPath) },
        )
        val updatedRecords = catalogRepository.scanLocalRideRecords(ownerScope = ownerScope)
        val updatedWals = catalogRepository.scanPendingWalRecords(ownerScope = ownerScope)
        val scopedTasks = uploadQueue.tasks.value.filterValues { it.ownerScope == ownerScope }
        val pendingJson = buildPendingLocalRidesJson(updatedRecords, scopedTasks)
        return LocalRideDeletionSyncOutcome(
            result = result,
            updatedRecords = updatedRecords,
            updatedWals = updatedWals,
            pendingLocalRidesJson = pendingJson,
            bridgeOutcome = toBridgeOutcome(result),
        )
    }

    companion object {
        fun buildPendingLocalRidesJson(
            records: List<LocalRideRecord>,
            scopedUploadTasks: Map<String, FitUploadTask>,
        ): JSONArray {
            val pendingArr = JSONArray()
            for (rec in records) {
                val task = scopedUploadTasks[rec.fitFilePath]
                if (task?.status == FitUploadStatus.UPLOADED) continue
                pendingArr.put(
                    JSONObject().apply {
                        put("activityId", rec.id)
                        put("title", rec.title)
                        put("endedAt", rec.startedAtIso)
                        put("durationSeconds", rec.durationSeconds)
                        put("distanceM", rec.distanceMeters)
                        put("avgPowerW", rec.avgPowerW)
                        put("loadValue", rec.loadPoints)
                        put("isWalFallback", false)
                        put("fitAvailable", rec.fitFilePath.isNotBlank())
                        put(
                            "uploadStatus",
                            when (task?.status) {
                                FitUploadStatus.UPLOADING, FitUploadStatus.QUEUED -> "uploading"
                                FitUploadStatus.FAILED -> "failed"
                                else -> "pending"
                            },
                        )
                        put("uploadError", task?.lastError ?: JSONObject.NULL)
                    },
                )
            }
            return pendingArr
        }

        fun toBridgeOutcome(result: LocalRideDeleteResult): LocalRideActionBridgeOutcome = when (result.status) {
            LocalRideDeleteStatus.DELETED -> LocalRideActionBridgeOutcome(
                ok = true,
                status = "deleted",
            )
            LocalRideDeleteStatus.ALREADY_DELETED -> LocalRideActionBridgeOutcome(
                ok = true,
                status = "already_deleted",
            )
            LocalRideDeleteStatus.NOT_FOUND -> LocalRideActionBridgeOutcome(
                ok = false,
                status = "not_found",
                errorCode = result.code ?: "ACTIVITY_NOT_FOUND",
                message = result.message ?: "未找到对应的本地活动记录。",
            )
            LocalRideDeleteStatus.BLOCKED_UPLOADING -> LocalRideActionBridgeOutcome(
                ok = false,
                status = "blocked",
                errorCode = result.code ?: "UPLOAD_IN_PROGRESS",
                message = result.message ?: "该活动正在上传中，请等待上传完成后再删除。",
            )
            LocalRideDeleteStatus.BLOCKED_RECORDING -> LocalRideActionBridgeOutcome(
                ok = false,
                status = "blocked",
                errorCode = result.code ?: "RECORDING_IN_PROGRESS",
                message = result.message ?: "该活动正在录制中，请先结束骑行后再删除。",
            )
            LocalRideDeleteStatus.INVALID_ID -> LocalRideActionBridgeOutcome(
                ok = false,
                status = "failed",
                errorCode = result.code ?: "INVALID_ACTIVITY_ID",
                message = result.message ?: "无效的本地活动 ID。",
            )
            LocalRideDeleteStatus.FAILED -> LocalRideActionBridgeOutcome(
                ok = false,
                status = "failed",
                errorCode = result.code ?: "DELETE_FAILED",
                message = result.message ?: "删除本地活动失败，请稍后重试。",
            )
        }
    }
}

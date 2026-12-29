package cn.cyclestop.cyclekit.catalog

import cn.cyclestop.cyclekit.auth.MobileAccountController
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files

class LocalRideDeletionCoordinatorTest {

    private fun createEmptyRepo(dataDir: File): OfflineCatalogRepository {
        val emptyCatalog = Files.createTempDirectory("empty-catalog-").toFile().apply {
            File(this, "workouts").mkdirs()
            File(this, "segments").mkdirs()
            File(this, "worlds").mkdirs()
        }
        return OfflineCatalogRepository(
            assetSource = DirectoryCatalogAssetSource(emptyCatalog),
            cyclekitDataDir = dataDir,
        )
    }

    @Test
    fun deletesFitSidecarsAndUploadTaskThenPushesUpdatedPendingLocalRidesList() = runBlocking {
        val dataDir = Files.createTempDirectory("android-delete-normal-").toFile()
        try {
            val userHash = MobileAccountController.sha256Hex64("rider-delete-1")
            val userScope = "user:$userHash"
            val resultsDir = File(dataDir, "users/$userHash/activity-results").apply { mkdirs() }

            val targetFit = File(resultsDir, "ride-stem-001.fit").apply {
                writeBytes("FIT_TARGET_BYTES".toByteArray(StandardCharsets.UTF_8))
            }
            val targetReady = File("${targetFit.absolutePath}.ready").apply { writeText("ok", StandardCharsets.UTF_8) }
            val targetMeta = File(resultsDir, "ride-stem-001.meta.json").apply {
                writeText(
                    JSONObject()
                        .put("id", "act-local-001")
                        .put("title", "短坡北坡爬坡")
                        .put("startedAtIso", "2026-12-23T08:00:00Z")
                        .put("durationSeconds", 1500)
                        .put("distanceMeters", 11200.0)
                        .put("avgPowerW", 220)
                        .put("loadPoints", 38)
                        .toString(),
                    StandardCharsets.UTF_8,
                )
            }
            val targetWal = File(resultsDir, "ride-stem-001.recording.ndjson").apply {
                writeText("{\"tick\":1}\n", StandardCharsets.UTF_8)
            }

            val keepFit = File(resultsDir, "act-local-002.fit").apply {
                writeBytes("FIT_KEEP_BYTES".toByteArray(StandardCharsets.UTF_8))
            }
            File("${keepFit.absolutePath}.ready").writeText("ok", StandardCharsets.UTF_8)
            File(resultsDir, "act-local-002.meta.json").writeText(
                JSONObject()
                    .put("id", "act-local-002")
                    .put("title", "湖岸环线")
                    .put("startedAtIso", "2026-12-23T09:00:00Z")
                    .put("durationSeconds", 2400)
                    .put("distanceMeters", 24500.0)
                    .put("avgPowerW", 205)
                    .put("loadPoints", 52)
                    .toString(),
                StandardCharsets.UTF_8,
            )

            val repo = createEmptyRepo(dataDir)
            val queue = ExplicitFitUploadQueue(
                queueFile = File(dataDir, "upload-queue.json"),
                transport = FitUploadTransport { _, _ -> FitUploadOutcome.PermanentFailure("HTTP 500") },
                dispatcher = Dispatchers.Unconfined,
                initialOwnerScope = userScope,
            )
            try {
                // Failed upload task should be cleaned up on delete
                queue.enqueueExplicitUpload(targetFit.absolutePath, "短坡北坡爬坡", userScope)
                queue.drainPendingTasks()
                assertEquals(FitUploadStatus.FAILED, queue.tasks.value[targetFit.absolutePath]?.status)

                val coordinator = LocalRideDeletionCoordinator(repo, queue)
                val outcome = coordinator.deleteAndRescan(
                    activityId = "act-local-001",
                    ownerScope = userScope,
                )

                assertEquals(LocalRideDeleteStatus.DELETED, outcome.result.status)
                assertTrue(outcome.result.removedFit)
                assertTrue(outcome.bridgeOutcome.ok)
                assertEquals("deleted", outcome.bridgeOutcome.status)

                // All files for target ride must be gone
                assertFalse(targetFit.exists())
                assertFalse(targetReady.exists())
                assertFalse(targetMeta.exists())
                assertFalse(targetWal.exists())
                assertFalse(queue.tasks.value.containsKey(targetFit.absolutePath))

                // Surviving ride stays intact and is the only item in refreshed pendingLocalRides
                assertTrue(keepFit.exists())
                assertEquals(1, outcome.updatedRecords.size)
                assertEquals("act-local-002", outcome.updatedRecords.first().id)
                assertEquals(1, outcome.pendingLocalRidesJson.length())
                assertEquals("act-local-002", outcome.pendingLocalRidesJson.getJSONObject(0).getString("activityId"))

                // Repeat delete of the same activityId is idempotent
                val repeat = coordinator.deleteAndRescan(
                    activityId = "act-local-001",
                    ownerScope = userScope,
                )
                assertEquals(LocalRideDeleteStatus.ALREADY_DELETED, repeat.result.status)
                assertTrue(repeat.bridgeOutcome.ok)
                assertEquals("already_deleted", repeat.bridgeOutcome.status)
                assertEquals(1, repeat.pendingLocalRidesJson.length())
            } finally {
                queue.close()
            }
        } finally {
            dataDir.deleteRecursively()
        }
    }

    @Test
    fun cleansOrphanSidecarsWhenFitAlreadyMissingAndReportsNotFoundOrInvalidId() {
        val dataDir = Files.createTempDirectory("android-delete-edge-").toFile()
        try {
            val guestResultsDir = File(dataDir, "guest/activity-results").apply { mkdirs() }
            val orphanMeta = File(guestResultsDir, "orphan-ride-01.meta.json").apply {
                writeText("""{"id":"orphan-ride-01","title":"孤儿记录"}""", StandardCharsets.UTF_8)
            }
            val orphanReady = File(guestResultsDir, "orphan-ride-01.fit.ready").apply {
                writeText("ok", StandardCharsets.UTF_8)
            }

            val repo = createEmptyRepo(dataDir)
            val queue = ExplicitFitUploadQueue(
                queueFile = File(dataDir, "upload-queue.json"),
                transport = FitUploadTransport { _, _ -> FitUploadOutcome.Uploaded("cloud-1") },
                dispatcher = Dispatchers.Unconfined,
                initialOwnerScope = "guest",
            )
            try {
                val coordinator = LocalRideDeletionCoordinator(repo, queue)
                val orphanOutcome = coordinator.deleteAndRescan("orphan-ride-01", "guest")
                assertEquals(LocalRideDeleteStatus.DELETED, orphanOutcome.result.status)
                assertFalse(orphanOutcome.result.removedFit)
                assertFalse(orphanMeta.exists())
                assertFalse(orphanReady.exists())

                val missingOutcome = coordinator.deleteAndRescan("does-not-exist-999", "guest")
                assertEquals(LocalRideDeleteStatus.NOT_FOUND, missingOutcome.result.status)
                assertFalse(missingOutcome.bridgeOutcome.ok)
                assertEquals("ACTIVITY_NOT_FOUND", missingOutcome.bridgeOutcome.errorCode)

                val invalidOutcome = coordinator.deleteAndRescan("../escape", "guest")
                assertEquals(LocalRideDeleteStatus.INVALID_ID, invalidOutcome.result.status)
                assertFalse(invalidOutcome.bridgeOutcome.ok)
                assertEquals("INVALID_ACTIVITY_ID", invalidOutcome.bridgeOutcome.errorCode)
            } finally {
                queue.close()
            }
        } finally {
            dataDir.deleteRecursively()
        }
    }

    @Test
    fun blocksDeletionWhileUploadingOrRecordingAndPreservesFitFile() = runBlocking {
        val dataDir = Files.createTempDirectory("android-delete-guards-").toFile()
        try {
            val guestResultsDir = File(dataDir, "guest/activity-results").apply { mkdirs() }
            val fitFile = File(guestResultsDir, "active-upload-01.fit").apply {
                writeBytes("FIT_UPLOADING_BYTES".toByteArray(StandardCharsets.UTF_8))
            }
            File("${fitFile.absolutePath}.ready").writeText("ok", StandardCharsets.UTF_8)

            val uploadStarted = CompletableDeferred<Unit>()
            val allowUploadFinish = CompletableDeferred<Unit>()
            val repo = createEmptyRepo(dataDir)
            val queue = ExplicitFitUploadQueue(
                queueFile = File(dataDir, "upload-queue.json"),
                transport = FitUploadTransport { _, _ ->
                    uploadStarted.complete(Unit)
                    allowUploadFinish.await()
                    FitUploadOutcome.Uploaded("cloud-999")
                },
                dispatcher = Dispatchers.IO,
                initialOwnerScope = "guest",
            )
            try {
                val coordinator = LocalRideDeletionCoordinator(repo, queue)

                // Guard 1: active recording blocks delete
                val recordingBlocked = coordinator.deleteAndRescan(
                    activityId = "active-upload-01",
                    ownerScope = "guest",
                    isRecording = { _, _ -> true },
                )
                assertEquals(LocalRideDeleteStatus.BLOCKED_RECORDING, recordingBlocked.result.status)
                assertFalse(recordingBlocked.bridgeOutcome.ok)
                assertEquals("RECORDING_IN_PROGRESS", recordingBlocked.bridgeOutcome.errorCode)
                assertTrue(fitFile.exists())

                // Guard 2: in-flight upload blocks delete
                val uploadJob = launch(Dispatchers.IO) {
                    queue.enqueueExplicitUpload(fitFile.absolutePath, "上传中活动", "guest")
                    queue.drainPendingTasks()
                }
                uploadStarted.await()

                val uploadBlocked = coordinator.deleteAndRescan(
                    activityId = "active-upload-01",
                    ownerScope = "guest",
                )
                assertEquals(LocalRideDeleteStatus.BLOCKED_UPLOADING, uploadBlocked.result.status)
                assertFalse(uploadBlocked.bridgeOutcome.ok)
                assertEquals("UPLOAD_IN_PROGRESS", uploadBlocked.bridgeOutcome.errorCode)
                assertTrue(fitFile.exists())

                allowUploadFinish.complete(Unit)
                uploadJob.join()
            } finally {
                queue.close()
            }
        } finally {
            dataDir.deleteRecursively()
        }
    }
}

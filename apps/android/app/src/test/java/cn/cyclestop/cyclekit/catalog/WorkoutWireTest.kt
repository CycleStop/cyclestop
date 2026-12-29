package cn.cyclestop.cyclekit.catalog

import org.junit.Assert.*
import org.junit.Test

class WorkoutWireTest {
    @Test fun validateBeforeNormalizingAndRejectConflict() {
        val raw = """{ "id":"example", "metrics":{"${WorkoutWire.LEGACY_LOAD}":42} }"""
        val hash = OfficialCatalogSyncClient.computeContentHash(raw)
        val view = WorkoutWire.verified("example", hash, raw)!!
        assertEquals(42, view.getJSONObject("metrics").getInt("trainingLoad"))
        assertFalse(view.getJSONObject("metrics").has(WorkoutWire.LEGACY_LOAD))
        assertNull(WorkoutWire.verified("example", hash, raw + " "))
        assertNull(WorkoutWire.verified("other", hash, raw))
        assertEquals(hash, OfficialCatalogSyncClient.computeContentHash(raw))
        for (value in listOf(42, 43)) {
            val dual = raw.replace(":42", ":42, \"trainingLoad\":$value")
            assertEquals(value == 42, OfficialCatalogSyncClient.verifyCanonicalPayload(
                "example", OfficialCatalogSyncClient.computeContentHash(dual), dual))
        }
    }
}

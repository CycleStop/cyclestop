package cn.cyclestop.cyclekit.catalog

import org.json.JSONObject

/** Parse a new view only after validating the original UTF-8 payload. */
internal object WorkoutWire {
    internal const val LEGACY_LOAD = "tss"

    fun verified(id: String, hash: String, raw: String): JSONObject? {
        if (!OfficialCatalogSyncClient.verifyCanonicalIdentity(id, hash, raw)) return null
        val view = JSONObject(raw)
        val metrics = view.optJSONObject("metrics") ?: return view
        if (metrics.has(LEGACY_LOAD)) {
            val legacy = metrics.opt(LEGACY_LOAD) as? Number ?: return null
            if (!legacy.toDouble().isFinite()) return null
            if (metrics.has("trainingLoad")) {
                val current = metrics.opt("trainingLoad") as? Number ?: return null
                if (current.toString().toBigDecimal().compareTo(legacy.toString().toBigDecimal()) != 0) return null
            }
            metrics.put("trainingLoad", legacy)
            metrics.remove(LEGACY_LOAD)
        }
        return view
    }
}

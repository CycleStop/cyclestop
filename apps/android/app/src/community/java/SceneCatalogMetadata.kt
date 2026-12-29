package cn.cyclestop.cyclekit.catalog

// Community scenes are grouped by the verified pack registry.
object SceneCatalogMetadata {
    val SCENE_ORDER = listOf("synthetic-catalog")
    val MEDAL_SCENE_ORDER = emptyList<String>()
    val METADATA_BY_SCENE_ID = SCENE_ORDER.associateWith {
        SceneMetadataSpec(it, "示例路线", "", "", "", true, false, "")
    }
    fun resolveSceneId(id: String?) = id?.takeIf { it in SCENE_ORDER } ?: "default-loop"
    fun resolveMedalSceneId(sceneId: String?) = sceneId.orEmpty()
    fun isSceneMedalEarned(sceneId: String, earnedSceneIds: Set<String>) = sceneId in earnedSceneIds
    fun countEarnedMedals(earnedSceneIds: Set<String>) = MEDAL_SCENE_ORDER.count { it in earnedSceneIds }
}

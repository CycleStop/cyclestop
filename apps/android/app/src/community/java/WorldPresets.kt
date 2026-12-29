package cn.cyclestop.cyclekit.viewport

object WorldPresets {
    val CANONICAL_WORLDS = listOf(
        CycleKit3dWorldPreset("synthetic-short-climb", "短坡", "benchmark"),
        CycleKit3dWorldPreset("synthetic-alpine-hairpins", "发卡弯", "stress")
    )
}

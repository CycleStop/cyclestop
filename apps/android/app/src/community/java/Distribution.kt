package cn.cyclestop.cyclekit

import cn.cyclestop.cyclekit.auth.CommunityOAuthConfig

object Distribution {
    val pairedSegments = emptyMap<String, String>()
    const val SPRING = "spring"
    const val SUMMER = "summer"
    const val SEASON = "season"
    const val LOOP = "synthetic-loop"
    const val SECOND_SCENE = "synthetic-alpine-hairpins"
    const val FIRST_SCENE = "synthetic-short-climb"
    const val DATA = "cyclekit-data"
    const val PREFS = "cyclestop_cyclekit_preferences"
    const val PROFILE = "cyclestop_cyclekit_account_profile_hint"
    const val KEY = "cn.cyclestop.cyclekit.auth.oauth_vault.v1"
    const val CHANNEL = "cyclekit_ride_connected_device"
    const val PACKAGE = "cn.cyclestop.cyclekit"
    const val SOURCE = "community"
    const val BRIDGE = "cyclekitAuthBridge"
    val ISSUER = CommunityOAuthConfig.WEB
    val API = CommunityOAuthConfig.API
    const val CLIENT = CommunityOAuthConfig.CLIENT
    const val REDIRECT = CommunityOAuthConfig.REDIRECT
    const val FEATURED_WORLD = "synthetic-short-climb"
    const val FEATURED_SEGMENT = "csp-synth-short-climb"
    const val CAMERA_WORLD = "synthetic-alpine-hairpins"
    val scopes = CommunityOAuthConfig.scopes
    val syncOrigins = emptySet<String>()
}

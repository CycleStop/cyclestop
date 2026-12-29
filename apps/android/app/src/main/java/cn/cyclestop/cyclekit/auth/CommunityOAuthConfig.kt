package cn.cyclestop.cyclekit.auth

object CommunityOAuthConfig {
    private const val PROD_WEB = "https://cyclestop.cloud"
    private const val PROD_API = "https://api.cyclestop.cloud"
    private const val DEV_WEB = "https://dev.cyclestop.cloud"
    private const val DEV_API = "https://api-dev.cyclestop.cloud"
    val WEB = if (cn.cyclestop.cyclekit.BuildConfig.COMMUNITY_DEV) DEV_WEB else PROD_WEB
    val API = if (cn.cyclestop.cyclekit.BuildConfig.COMMUNITY_DEV) DEV_API else PROD_API
    val ISSUER = "$API/oauth"
    val RESOURCE = "$API/community"
    const val CLIENT = "cyclestop-community-android"
    const val REDIRECT = "cn.cyclestop.cyclekit://oauth/callback"
    const val LABEL = "Community Build · Powered by CycleStop Open Core（非官方签名发行版）"
    val scopes = listOf("read:profile", "read:training_load", "read:workouts", "write:activities")
}

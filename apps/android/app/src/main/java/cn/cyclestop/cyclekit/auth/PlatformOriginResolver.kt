package cn.cyclestop.cyclekit.auth

import android.content.Context
import android.content.Intent
import cn.cyclestop.cyclekit.BuildConfig
import cn.cyclestop.cyclekit.cloud.AndroidCloudConfigResolver
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Public open-source origin resolver:
 * - Defaults to empty origin (`""`) in offline `NoCloud` mode (zero outbound endpoints).
 * - Resolves exclusively from externally configured custom cloud JSON when explicitly enabled.
 */
object PlatformOriginResolver {
    private val revisionFlow = MutableStateFlow(0)

    fun originRevisionFlow(@Suppress("UNUSED_PARAMETER") context: Context): StateFlow<Int> =
        revisionFlow.asStateFlow()

    fun resolveDocumentOrigin(@Suppress("UNUSED_PARAMETER") context: Context): String {
        val resolved = AndroidCloudConfigResolver.resolve(
            packMode = BuildConfig.PACK_MODE,
            cloudModeOverride = BuildConfig.CLOUD_MODE,
            adapterOverride = BuildConfig.RUNTIME_ADAPTER,
            allowLoopback = BuildConfig.DEBUG,
        )
        return if (resolved.cloudMode == cn.cyclestop.cyclekit.cloud.AndroidCloudMode.OFFICIAL) CycleKitAuthConstants.DEFAULT_OAUTH_PLATFORM_ORIGIN else resolved.effectiveIssuerOrigin()
    }

    fun resolveApiBaseOrigin(): String {
        val resolved = AndroidCloudConfigResolver.resolve(
            packMode = BuildConfig.PACK_MODE,
            cloudModeOverride = BuildConfig.CLOUD_MODE,
            adapterOverride = BuildConfig.RUNTIME_ADAPTER,
            allowLoopback = BuildConfig.DEBUG,
        )
        return if (resolved.cloudMode == cn.cyclestop.cyclekit.cloud.AndroidCloudMode.OFFICIAL) CycleKitAuthConstants.DEFAULT_OAUTH_API_ORIGIN else resolved.effectiveApiOrigin()
    }

    fun isLoopbackHttpAllowed(@Suppress("UNUSED_PARAMETER") context: Context): Boolean = BuildConfig.DEBUG

    fun applyLaunchIntentOverride(@Suppress("UNUSED_PARAMETER") context: Context, @Suppress("UNUSED_PARAMETER") intent: Intent?) = Unit
}

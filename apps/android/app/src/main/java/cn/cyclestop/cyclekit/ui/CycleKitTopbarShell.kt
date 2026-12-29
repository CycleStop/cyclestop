package cn.cyclestop.cyclekit.ui

import cn.cyclestop.cyclekit.auth.AccountSessionState
import cn.cyclestop.cyclekit.ride.RideUiSnapshot
import java.util.Locale

/**
 * Shared device indicator status and compact profile formatting helpers consumed by
 * `CycleKitRailShell`, `TopPullDownSheet`, `AvatarAccountSheet`, `HomeScreen`, and `MainActivity`.
 * (Legacy 4-Tab `CycleKitTopbarShell` composable removed in Tablet Batch 4 after 6-channel cutover.)
 */
enum class DeviceDotState {
    OK,
    WARN,
    ERR,
    OFF,
}

fun resolveTrainerDotState(rideState: RideUiSnapshot): DeviceDotState = when {
    rideState.trainerAddress != null && rideState.controlDisabledReason != null -> DeviceDotState.WARN
    rideState.trainerAddress != null -> DeviceDotState.OK
    else -> DeviceDotState.OFF
}

fun resolveHrDotState(rideState: RideUiSnapshot): DeviceDotState =
    if (rideState.hrAddress != null) DeviceDotState.OK else DeviceDotState.OFF

fun resolveSensorDotState(rideState: RideUiSnapshot): DeviceDotState =
    if (rideState.cpsAddress != null || rideState.cscAddress != null ||
        rideState.powerW > 0 || rideState.cadenceRpm > 0
    ) {
        DeviceDotState.OK
    } else {
        DeviceDotState.OFF
    }

internal fun formatRiderWeightLabel(weightKg: Double): String {
    val safe = if (weightKg.isFinite() && weightKg > 0.0) weightKg else 70.0
    val rounded = kotlin.math.round(safe * 10.0) / 10.0
    return if (rounded % 1.0 == 0.0) {
        "体重 ${rounded.toInt()} kg"
    } else {
        String.format(Locale.US, "体重 %.1f kg", rounded)
    }
}

internal fun resolveAvatarInitial(accountState: AccountSessionState): String {
    if (!accountState.isAuthenticated) return "登"
    val trimmed = accountState.displayName.trim()
    if (trimmed.isEmpty()) return "C"
    val firstCodePoint = trimmed.codePointAt(0)
    return String(Character.toChars(firstCodePoint)).uppercase(Locale.ROOT)
}

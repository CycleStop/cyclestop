package cn.cyclestop.cyclekit.ride

import cn.cyclestop.cyclekit.Distribution

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import cn.cyclestop.cyclekit.MainActivity
import cn.cyclestop.cyclekit.R
import java.util.Locale

object RideNotificationHelper {
    const val CHANNEL_ID = Distribution.CHANNEL
    const val NOTIFICATION_ID = 1001
    const val ACTION_END_AND_RELEASE = "${Distribution.PACKAGE}.ride.ACTION_END_AND_RELEASE"
    const val ACTION_HIDE_FLOATING_OVERLAY = "${Distribution.PACKAGE}.ride.ACTION_HIDE_FLOATING_OVERLAY"
    const val EXTRA_RESTORE_FROM_OVERLAY = "${Distribution.PACKAGE}.extra.RESTORE_FROM_OVERLAY"

    internal fun formatNotificationTitle(statusNote: String): String =
        "CycleStop · $statusNote"

    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: return
        val existing = manager.getNotificationChannel(CHANNEL_ID)
        if (existing != null) return

        val channel = NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.ride_notification_channel_name),
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = context.getString(R.string.ride_notification_channel_desc)
            setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
    }

    fun buildNotification(
        context: Context,
        powerW: Int,
        targetW: Int,
        heartRateBpm: Int,
        elapsedSeconds: Long,
        loadPoints: Double,
        statusNote: String = "骑行控阻运行中"
    ): Notification {
        ensureChannel(context)

        val openAppIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP or
                Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
            putExtra(EXTRA_RESTORE_FROM_OVERLAY, true)
        }
        val openPending = PendingIntent.getActivity(
            context,
            100,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val endReleaseIntent = Intent().setClassName(context, "${cn.cyclestop.cyclekit.Distribution.PACKAGE}.ride.RideForegroundService").apply {
            action = ACTION_END_AND_RELEASE
        }
        val endReleasePending = PendingIntent.getService(
            context,
            101,
            endReleaseIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val mins = elapsedSeconds / 60L
        val secs = elapsedSeconds % 60L
        val elapsedStr = String.format(Locale.US, "%02d:%02d", mins, secs)
        val lpStr = String.format(Locale.US, "%.1f", loadPoints)
        val hrText = if (heartRateBpm > 0) "${heartRateBpm} bpm" else "-- bpm"
        val targetText = if (targetW > 0) " / 目标 ${targetW}W" else ""

        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification_cyclekit)
            .setContentTitle(formatNotificationTitle(statusNote))
            .setContentText("功率 ${powerW}W$targetText · 心率 $hrText · 用时 $elapsedStr · 负荷 $lpStr")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openPending)
            .addAction(
                0,
                context.getString(R.string.ride_notification_action_end_release),
                endReleasePending
            )
            .build()
    }
}

package com.github.kr328.clash.service.clash.module

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.os.Build
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import com.github.kr328.clash.common.compat.pendingIntentFlags
import com.github.kr328.clash.common.compat.startForegroundCompat
import com.github.kr328.clash.common.constants.Components
import com.github.kr328.clash.common.constants.Intents
import com.github.kr328.clash.common.util.NotificationGroups
import com.github.kr328.clash.service.R
import com.github.kr328.clash.service.StatusProvider
import kotlinx.coroutines.channels.Channel

class StaticNotificationModule(service: Service) : Module<Unit>(service) {
    private val builder = statusBuilder(service, running = true)

    override suspend fun run() {
        val loaded = receiveBroadcast(capacity = Channel.CONFLATED) {
            addAction(Intents.ACTION_PROFILE_LOADED)
        }

        while (true) {
            loaded.receive()

            val profileName = StatusProvider.currentProfile ?: service.getString(R.string.roytools_no_profile)

            val notification = builder
                .setContentTitle(profileName)
                .setContentText(service.getText(R.string.running))
                .build()

            service.startForegroundCompat(R.id.nf_clash_status, notification)
            NotificationGroups.refresh(service, NotificationGroups.RUNTIME)
        }
    }

    companion object {
        fun statusBuilder(context: Context, running: Boolean): NotificationCompat.Builder {
            val smallIcon = if (running) R.drawable.ic_roytools_notice_active else R.drawable.ic_roytools_notice_idle
            val artwork = if (running) R.drawable.roytools_notice_active else R.drawable.roytools_notice_idle
            val intent = Intent().setComponent(Components.MAIN_ACTIVITY)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            return NotificationCompat.Builder(context, statusChannel(context))
                .setSmallIcon(smallIcon)
                .setLargeIcon(BitmapFactory.decodeResource(context.resources, artwork))
                .setColor(context.getColor(if (running) R.color.proxy_notice_active else R.color.proxy_notice_idle))
                .setGroup(NotificationGroups.RUNTIME)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(PendingIntent.getActivity(context, R.id.nf_clash_status, intent,
                    pendingIntentFlags(PendingIntent.FLAG_UPDATE_CURRENT)))
        }

        private fun statusChannel(context: Context): String {
            val id = NotificationGroups.PROXY_STATUS_CHANNEL
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return id
            val manager = context.getSystemService(NotificationManager::class.java)
            if (manager.getNotificationChannel(id) != null) return id

            val name = context.getText(R.string.clash_service_status_channel)
            val oldId = NotificationGroups.LEGACY_PROXY_STATUS_CHANNEL
            val previous = manager.getNotificationChannel(oldId)
            if (previous != null && !usesOriginalSettings(previous, name)) return oldId

            // LOW channels can be excluded from the collapsed status bar. This channel
            // represents connection state, with neither sound nor vibration on updates.
            manager.createNotificationChannel(NotificationChannel(id, name, NotificationManager.IMPORTANCE_DEFAULT).apply {
                setSound(null, null)
                enableVibration(false)
            })
            if (previous != null && manager.activeNotifications.none {
                    it.notification.channelId == oldId && it.notification.flags and Notification.FLAG_FOREGROUND_SERVICE != 0
                }) manager.deleteNotificationChannel(oldId)
            return id
        }

        @RequiresApi(Build.VERSION_CODES.O)
        private fun usesOriginalSettings(channel: NotificationChannel, name: CharSequence): Boolean {
            // Before Android 10 the public API cannot tell if the user chose the
            // channel's existing importance. Keep that channel on those devices.
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || channel.hasUserSetImportance()) return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && channel.hasUserSetSound()) return false
            val original = NotificationChannel(channel.id, name, NotificationManager.IMPORTANCE_LOW)
            return channel.importance == original.importance && channel.sound == original.sound &&
                channel.shouldVibrate() == original.shouldVibrate() && channel.shouldShowLights() == original.shouldShowLights() &&
                channel.canShowBadge() == original.canShowBadge() && channel.canBypassDnd() == original.canBypassDnd() &&
                channel.lockscreenVisibility == original.lockscreenVisibility && channel.canBubble() == original.canBubble()
        }

        fun notifyLoadingNotification(service: Service) {
            val notification = statusBuilder(service, running = false)
                .setContentTitle(service.getText(R.string.loading))
                .build()

            service.startForegroundCompat(R.id.nf_clash_status, notification)
            NotificationGroups.refresh(service, NotificationGroups.RUNTIME)
        }

        fun finishForeground(service: Service) {
            ServiceCompat.stopForeground(service, ServiceCompat.STOP_FOREGROUND_DETACH)
            notifyIdle(service)
        }

        fun notifyIdle(context: Context) {
            val manager = NotificationManagerCompat.from(context)
            if (!manager.areNotificationsEnabled()) return
            val idle = statusBuilder(context, running = false)
                .setContentTitle("RoyTools")
                .setContentText(context.getText(R.string.roytools_proxy_status_idle))
                .build()
            manager.notify(R.id.nf_clash_status, idle)
            NotificationGroups.refresh(context, NotificationGroups.RUNTIME)
        }
    }
}

package __PACKAGE__.accessibility

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.app.NotificationManager.IMPORTANCE_LOW

/**
 * Keeps the Rápido Cash reading status visible with a fixed notification
 * ("Verificando se a acessibilidade está ativa") so Android does not silently drop the service.
 */
class RapidocashMonitorService : Service() {

    companion object {
        const val CHANNEL_ID = "rapidocash_monitor"
        const val NOTIFICATION_ID = 4242
        const val ACTION_REFRESH = "__PACKAGE__.accessibility.MONITOR_REFRESH"
        private const val ACCESSIBILITY_DETAILS_SETTINGS = "android.settings.ACCESSIBILITY_DETAILS_SETTINGS"
        private const val CHECK_INTERVAL_MS = 15_000L

        fun start(context: Context) {
            val intent = Intent(context, RapidocashMonitorService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
                // Android may refuse while the app is in background; the accessibility service retries.
            }
        }
    }

    private val handler = Handler(Looper.getMainLooper())

    private val ticker = object : Runnable {
        override fun run() {
            updateNotification()
            handler.postDelayed(this, CHECK_INTERVAL_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureChannel()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NOTIFICATION_ID,
                    buildNotification(null),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                )
            } else {
                startForeground(NOTIFICATION_ID, buildNotification(null))
            }
        } catch (_: Exception) {
            stopSelf()
            return START_NOT_STICKY
        }
        handler.removeCallbacks(ticker)
        updateNotification()
        handler.postDelayed(ticker, CHECK_INTERVAL_MS)
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacks(ticker)
        super.onDestroy()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ID,
                    "Leitura automática da corrida",
                    IMPORTANCE_LOW,
                ).apply {
                    description = "Mostra se a leitura do valor final da corrida está ativa."
                    setShowBadge(false)
                },
            )
        }
    }

    private fun settingsIntent(): PendingIntent {
        // String literal instead of Settings.ACTION_ACCESSIBILITY_DETAILS_SETTINGS: the constant
        // is missing from some compile SDKs and broke the release build. Older Android versions
        // without the details screen go to the accessibility list instead.
        val settingsIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val component = ComponentName(this, RapidocashAccessibilityService::class.java)
            val uri = Uri.parse("package:$packageName/${component.shortClassName}")
            Intent(ACCESSIBILITY_DETAILS_SETTINGS)
                .setData(uri)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        } else {
            Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return PendingIntent.getActivity(
            this,
            1,
            settingsIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun openAppIntent(): PendingIntent {
        val launch = packageManager.getLaunchIntentForPackage(packageName)
            ?: Intent(Intent.ACTION_MAIN).setPackage(packageName)
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(
            this,
            2,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun buildNotification(enabled: Boolean?): Notification {
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val text = when (enabled) {
            true -> "Leitura ligada e botão na tela: o Pix abre sozinho ao finalizar a corrida."
            false -> "Acessibilidade desligada. Toque para religar."
            null -> "Verificando se a acessibilidade está ativa…"
        }
        return builder
            .setContentTitle("Rápido Cash — verificando se a acessibilidade está ativa")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setContentIntent(openAppIntent())
            .apply {
                if (enabled == false) {
                    addAction(
                        Notification.Action.Builder(
                            android.graphics.drawable.Icon.createWithResource(this@RapidocashMonitorService, android.R.drawable.ic_menu_view),
                            "Religar",
                            settingsIntent(),
                        ).build(),
                    )
                }
            }
            .build()
    }

    private fun updateNotification() {
        // "Connected" means the Android service is actually running right now, which is what
        // makes the automatic read and the floating button work.
        val enabled = RapidocashAccessibilityService.connected &&
            RapidocashAccessibilityService.isServiceEnabled(this)
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(NOTIFICATION_ID, buildNotification(enabled))
    }
}

/** Restarts the monitor (and re-checks accessibility) after the phone reboots. */
class RapidocashBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED ||
            intent.action == Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            RapidocashMonitorService.start(context)
        }
    }
}

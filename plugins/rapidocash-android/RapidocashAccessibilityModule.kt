package __PACKAGE__.accessibility

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class RapidocashAccessibilityModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context) {

    override fun getName() = "RapidocashAccessibility"

    @ReactMethod
    fun getState(promise: Promise) {
        try {
            val prefs = context.getSharedPreferences(RapidocashAccessibilityService.PREFS, Context.MODE_PRIVATE)
            val result = Arguments.createMap()
            result.putBoolean("enabled", RapidocashAccessibilityService.isServiceEnabled(context))
            result.putBoolean("serviceConnected", RapidocashAccessibilityService.connected)
            result.putBoolean("bubbleShown", RapidocashFloatingBubble.isShown())
            result.putString("lastCapture", prefs.getString(RapidocashAccessibilityService.KEY_LAST_CAPTURE, null))
            result.putString("lastRideScreen", prefs.getString(RapidocashAccessibilityService.KEY_LAST_RIDE_SCREEN, null))
            result.putString("lastFocus", prefs.getString(RapidocashAccessibilityService.KEY_LAST_FOCUS, null))
            result.putString("lastBubble", prefs.getString(RapidocashAccessibilityService.KEY_LAST_BUBBLE, null))
            result.putString("recentApps", prefs.getString(RapidocashAccessibilityService.KEY_RECENT_APPS, "{}"))
            result.putDouble(
                "lastSeenAt",
                prefs.getLong(RapidocashAccessibilityService.KEY_LAST_SEEN, 0L).toDouble(),
            )
            val powerManager = context.getSystemService(Context.POWER_SERVICE) as PowerManager
            result.putBoolean("batteryOptimizationIgnored", powerManager.isIgnoringBatteryOptimizations(context.packageName))
            promise.resolve(result)
        } catch (error: Exception) {
            promise.reject("accessibility_state_failed", error)
        }
    }

    @ReactMethod
    fun clearDiagnostics(promise: Promise) {
        try {
            context.getSharedPreferences(RapidocashAccessibilityService.PREFS, Context.MODE_PRIVATE)
                .edit()
                .remove(RapidocashAccessibilityService.KEY_LAST_CAPTURE)
                .remove(RapidocashAccessibilityService.KEY_RECENT_APPS)
                .remove(RapidocashAccessibilityService.KEY_LAST_RIDE_SCREEN)
                .remove(RapidocashAccessibilityService.KEY_LAST_FOCUS)
                .remove(RapidocashAccessibilityService.KEY_LAST_BUBBLE)
                .apply()
            promise.resolve(true)
        } catch (error: Exception) {
            promise.reject("accessibility_clear_failed", error)
        }
    }

    @ReactMethod
    fun startMonitor() {
        RapidocashMonitorService.start(context)
    }

    @ReactMethod
    fun openBatterySettings() {
        try {
            val request = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                .setData(Uri.parse("package:${context.packageName}"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(request)
        } catch (_: Exception) {
            val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(fallback)
        }
    }

    @ReactMethod
    fun openNotificationSettings() {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(Uri.parse("package:${context.packageName}"))
            }
            context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
            // Nothing else to do.
        }
    }

    @ReactMethod
    fun openSettings() {
        try {
            val component = ComponentName(context, RapidocashAccessibilityService::class.java)
            val uri = Uri.parse("package:${context.packageName}/${component.shortClassName}")
            // String literal instead of Settings.ACTION_ACCESSIBILITY_DETAILS_SETTINGS: the constant
            // is missing from some compile SDKs and broke the release build.
            val intent = Intent(ACCESSIBILITY_DETAILS_SETTINGS)
                .setData(uri)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
        } catch (_: Exception) {
            val fallback = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(fallback)
        }
    }

    private companion object {
        const val ACCESSIBILITY_DETAILS_SETTINGS = "android.settings.ACCESSIBILITY_DETAILS_SETTINGS"
    }
}

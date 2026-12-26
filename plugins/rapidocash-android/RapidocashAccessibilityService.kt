package __PACKAGE__.accessibility

import android.accessibilityservice.AccessibilityService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.Locale
import org.json.JSONObject

/**
 * Reads only the final ride value shown by the supported driver apps and opens Rápido Cash
 * on the Pix screen already filled with that value. Everything else on screen is ignored.
 */
class RapidocashAccessibilityService : AccessibilityService() {

    companion object {
        const val PREFS = "rapidocash_accessibility"
        const val KEY_LAST_CAPTURE = "last_capture"
        const val KEY_RECENT_APPS = "recent_final_screens"
        const val KEY_LAST_SEEN = "last_seen"

        /** Package prefixes of supported ride apps (RapidoCar uses several package variants). */
        val MONITORED_PREFIXES = listOf(
            "com.taxis99",
            "com.99.taxi",
            "didiglobal.com.didi99",
            "rapido",
            "rapidocar",
            "logurbano",
            "log.urbano",
            "moovecar",
            "moove.car",
            "urbanonorte",
            "urbano.norte",
            "televo",
            "te.levo",
        )

        val FINAL_MARKERS = listOf(
            "finalizar corrida",
            "corrida finalizada",
            "corrida concluída",
            "corrida concluida",
            "corrida encerrada",
            "resumo da corrida",
            "valor final",
            "valor da corrida",
            "total da corrida",
            "total a receber",
            "valor a receber",
            "você recebeu",
            "voce recebeu",
            "ganhos da corrida",
            "corrida paga",
            "forma de pagamento",
        )

        private val AMOUNT_PATTERN = Regex("(?:R\\$\\s*)?(\\d{1,3}(?:\\.\\d{3})*,\\d{2}|\\d{2,5},\\d{2})")
        private const val REPEAT_WINDOW_MS = 30_000L
        private const val MAX_NODES = 3000

        fun isServiceEnabled(context: Context): Boolean {
            val enabled = Settings.Secure.getInt(
                context.contentResolver,
                Settings.Secure.ACCESSIBILITY_ENABLED,
                0,
            ) == 1
            if (!enabled) return false
            val services = Settings.Secure.getString(
                context.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            ) ?: return false
            val component = ComponentName(context, RapidocashAccessibilityService::class.java)
            val shortName = component.shortClassName
            return services.split(':').any { entry ->
                if (entry.isBlank()) return@any false
                val parsed = ComponentName.unflattenFromString(entry)
                when {
                    parsed != null -> parsed.packageName == context.packageName &&
                        parsed.className == component.className
                    else -> entry.startsWith("${context.packageName}/$shortName")
                }
            }
        }

        fun isMonitored(packageName: String): Boolean {
            val pkg = packageName.lowercase(Locale.ROOT)
            return MONITORED_PREFIXES.any { pkg.contains(it) }
        }
    }

    private var lastKey: String? = null
    private var lastSentAt = 0L

    override fun onServiceConnected() {
        super.onServiceConnected()
        RapidocashMonitorService.start(this)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val sourcePackage = event.packageName?.toString() ?: return
        if (sourcePackage == packageName) return

        val text = collectScreenText(event)
        if (text.isBlank()) return
        val normalized = text.lowercase(Locale.ROOT)
        val marker = FINAL_MARKERS.firstOrNull { normalized.contains(it) } ?: return

        val amounts = AMOUNT_PATTERN.findAll(text)
            .mapNotNull { it.groupValues.getOrNull(1)?.replace(".", "")?.toDoubleOrNull() }
            .filter { it > 0.0 && it < 10_000.0 }
            .toList()
        if (amounts.isEmpty()) return

        val monitored = isMonitored(sourcePackage)
        rememberFinalScreen(sourcePackage, monitored, normalized)
        if (!monitored) return

        // The final fare is the highest fare shown on the completion screen
        // (sub-values such as tips or the already charged amount are smaller).
        val amount = amounts.max()
        val now = SystemClock.elapsedRealtime()
        val key = "$sourcePackage|$amount"
        if (key == lastKey && now - lastSentAt < REPEAT_WINDOW_MS) return
        lastKey = key
        lastSentAt = now

        val amountParam = String.format(Locale.US, "%.2f", amount)
        saveCapture(sourcePackage, amountParam, marker, text)

        val uri = Uri.Builder()
            .scheme("__SCHEME__")
            .authority("capture")
            .appendQueryParameter("amount", amountParam)
            .appendQueryParameter("source", sourcePackage)
            .appendQueryParameter("sourcePackage", sourcePackage)
            .build()
        openRapidoCash(uri)
    }

    private fun collectScreenText(event: AccessibilityEvent): String {
        val builder = StringBuilder()
        try {
            val root = rootInActiveWindow
            if (root != null) {
                root.refresh()
                collectNode(root, builder, 0)
                root.recycle()
            }
        } catch (_: Exception) {
            // Some apps block window content; fall back to the event payload.
        }
        if (builder.length < 12) {
            event.text?.forEach { builder.append(' ').append(it) }
            event.contentDescription?.let { builder.append(' ').append(it) }
        }
        return builder.toString()
    }

    private fun collectNode(node: AccessibilityNodeInfo, builder: StringBuilder, depth: Int) {
        if (depth > 40 || builder.length > 12_000) return
        node.text?.let { builder.append(' ').append(it) }
        node.contentDescription?.let { builder.append(' ').append(it) }
        for (index in 0 until minOf(node.childCount, MAX_NODES)) {
            val child = node.getChild(index) ?: continue
            collectNode(child, builder, depth + 1)
            child.recycle()
        }
    }

    private fun rememberFinalScreen(sourcePackage: String, monitored: Boolean, screenText: String) {
        val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.edit().putLong(KEY_LAST_SEEN, System.currentTimeMillis()).apply()
        if (monitored) return
        // Unrecognized app showing a ride-completion screen: keep it for on-device diagnosis.
        try {
            val current = JSONObject(prefs.getString(KEY_RECENT_APPS, "{}") ?: "{}")
            val entry = JSONObject().put("time", System.currentTimeMillis())
                .put("sample", screenText.take(160))
            current.put(sourcePackage, entry)
            while (current.length() > 8) {
                current.remove(current.keys().asSequence().minByOrNull { current.getJSONObject(it).optLong("time") })
            }
            prefs.edit().putString(KEY_RECENT_APPS, current.toString()).apply()
        } catch (_: Exception) {
            // Diagnosis is best effort only.
        }
    }

    private fun saveCapture(sourcePackage: String, amount: String, marker: String, screenText: String) {
        val payload = JSONObject()
            .put("amount", amount)
            .put("package", sourcePackage)
            .put("marker", marker)
            .put("sample", screenText.take(120))
            .put("time", System.currentTimeMillis())
        getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_LAST_CAPTURE, payload.toString())
            .apply()
    }

    private fun openRapidoCash(uri: Uri) {
        try {
            val launch = packageManager.getLaunchIntentForPackage(packageName)
            val intent = launch ?: Intent(Intent.ACTION_VIEW, uri).setPackage(packageName)
            intent.data = uri
            intent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED,
            )
            startActivity(intent)
        } catch (_: Exception) {
            try {
                val fallback = Intent(Intent.ACTION_VIEW, uri).setPackage(packageName)
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                startActivity(fallback)
            } catch (_: Exception) {
                // Nothing else can be done without the user reopening the app.
            }
        }
    }

    override fun onInterrupt() = Unit
}

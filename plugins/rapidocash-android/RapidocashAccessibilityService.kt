package __PACKAGE__.accessibility

import android.accessibilityservice.AccessibilityService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/**
 * Reads only the final ride value shown by the supported driver apps and opens Rápido Cash
 * on the Pix screen already filled with that value. Also keeps the round floating button that
 * opens the charge manually when the automatic read misses.
 *
 * Detection runs on accessibility events and on a short timer, so a completion screen that
 * fires no useful event (or coalesced events) is still read.
 */
class RapidocashAccessibilityService : AccessibilityService() {

    companion object {
        const val PREFS = "rapidocash_accessibility"
        const val KEY_LAST_CAPTURE = "last_capture"
        const val KEY_RECENT_APPS = "recent_final_screens"
        const val KEY_LAST_SEEN = "last_seen"
        const val KEY_LAST_RIDE_SCREEN = "last_ride_screen"
        const val KEY_LAST_FOCUS = "last_focus"

        @Volatile
        var connected = false
            private set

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

        /** Texts of the ride-completion screen, in any supported app. */
        val FINAL_MARKERS = listOf(
            "viagem finalizada",
            "viagem concluída",
            "viagem concluida",
            "viagem encerrada",
            "viagem paga",
            "corrida finalizada",
            "corrida concluída",
            "corrida concluida",
            "corrida encerrada",
            "resumo da corrida",
            "resumo da viagem",
            "valor final",
            "valor da corrida",
            "valor da viagem",
            "total da corrida",
            "total da viagem",
            "total a receber",
            "valor a receber",
            "você recebeu",
            "voce recebeu",
            "você ganhou",
            "voce ganhou",
            "ganhos da corrida",
            "ganhos da viagem",
            "corrida paga",
            "viagem paga",
            "forma de pagamento",
        )

        /** Texts that only appear while a ride is still running: never open Pix then. */
        val ACTIVE_RIDE_MARKERS = listOf(
            "a caminho do passageiro",
            "aguardando o passageiro",
            "aguardando passageiro",
            "finalizar corrida",
            "finalizar viagem",
            "cheguei ao destino",
            "chegue ao destino",
            "iniciar corrida",
            "iniciar viagem",
            "aceitar corrida",
            "aceite a viagem",
        )

        /** Ride words that let an unknown app be treated as a driver app on a completion screen. */
        private val RIDE_WORDS = listOf("viagem", "corrida", "passageiro", "destino", "tarifa")

        private val AMOUNT_PATTERN = Regex("(?:R\\$\\s*)?(\\d{1,3}(?:\\.\\d{3})*,\\d{2}|\\d{2,5},\\d{2})")
        private const val REPEAT_WINDOW_MS = 60_000L
        private const val MIN_GAP_MS = 6_000L
        private const val STABLE_MS = 900L
        private const val TICK_MS = 700L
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

        fun appNameFor(packageName: String): String? {
            val pkg = packageName.lowercase(Locale.ROOT)
            return when {
                pkg.contains("taxis99") || pkg.contains("99.taxi") || pkg.contains("didi99") -> "99"
                pkg.contains("rapido") -> "RapidoCar"
                pkg.contains("logurbano") || pkg.contains("log.urbano") -> "LOG Urbano"
                pkg.contains("moove") -> "MooveCar"
                pkg.contains("urbanonorte") || pkg.contains("urbano.norte") -> "Urbano Norte"
                pkg.contains("televo") || pkg.contains("te.levo") -> "Te Levo"
                else -> null
            }
        }

        fun readPrefs(context: Context) =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        /** Deep-link scheme of this app, filled by the config plugin. */
        private const val SCHEME = "__SCHEME__"
    }

    private val handler = Handler(Looper.getMainLooper())
    private var lastKey: String? = null
    private var lastSentAt = 0L
    private var pendingKey: String? = null
    private var pendingSince = 0L
    private var lastFocusPackage: String? = null
    private var evaluating = false

    private val ticker = object : Runnable {
        override fun run() {
            try {
                tick()
            } catch (_: Exception) {
                // The timer must survive any single failure.
            }
            handler.postDelayed(this, TICK_MS)
        }
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        connected = true
        RapidocashMonitorService.start(this)
        handler.removeCallbacks(ticker)
        handler.postDelayed(ticker, TICK_MS)
        updateBubble()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        connected = false
        handler.removeCallbacks(ticker)
        RapidocashFloatingBubble.hide(this)
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        connected = false
        handler.removeCallbacks(ticker)
        RapidocashFloatingBubble.hide(this)
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        val sourcePackage = event.packageName?.toString() ?: return
        if (sourcePackage == packageName) return
        if (event.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            updateFocus(sourcePackage)
        }
        if (!isMonitored(sourcePackage)) return
        evaluate(sourcePackage)
    }

    /** Timer path: finds the app on screen even when its completion screen fires no event. */
    private fun tick() {
        if (!connected) return
        val root = try {
            rootInActiveWindow
        } catch (_: Exception) {
            null
        } ?: run {
            updateBubble()
            return
        }
        val focused = try {
            root.packageName?.toString()
        } finally {
            root.recycle()
        }
        updateBubble()
        if (focused == null || focused == packageName) return
        updateFocus(focused)
        evaluate(focused)
    }

    private fun updateFocus(packageName: String) {
        if (packageName == lastFocusPackage) return
        lastFocusPackage = packageName
        try {
            val payload = JSONObject().put("package", packageName).put("time", System.currentTimeMillis())
            readPrefs(this).edit().putString(KEY_LAST_FOCUS, payload.toString()).apply()
        } catch (_: Exception) {
            // Diagnosis is best effort only.
        }
    }

    private fun updateBubble() {
        val ownApp = lastFocusPackage == packageName
        if (connected && !ownApp) {
            if (!RapidocashFloatingBubble.isShown()) {
                RapidocashFloatingBubble.show(this) { onBubbleTapped() }
            }
        } else if (RapidocashFloatingBubble.isShown()) {
            RapidocashFloatingBubble.hide(this)
        }
    }

    /** Floating button: read the screen right now and open the Pix screen. */
    fun onBubbleTapped() {
        val pkg = try {
            rootInActiveWindow?.packageName?.toString()
        } catch (_: Exception) {
            null
        }
        var amount: Double? = null
        var marker: String? = null
        if (pkg != null && pkg != packageName) {
            val text = collectScreenText(null, pkg)
            val normalized = text.lowercase(Locale.ROOT)
            marker = FINAL_MARKERS.firstOrNull { normalized.contains(it) }
            amount = amountsIn(text).maxOrNull()
            rememberRideScreen(pkg, normalized, marker, amountsIn(text), true, "manual")
        }
        val amountParam = amount?.let { String.format(Locale.US, "%.2f", it) }
        saveCapture(pkg ?: "manual", amountParam ?: "0.00", marker ?: "manual", amountParam != null, true)
        val uri = Uri.Builder()
            .scheme(SCHEME)
            .authority("capture")
            .appendQueryParameter("manual", "1")
            .appendQueryParameter("source", pkg ?: packageName)
            .appendQueryParameter("sourcePackage", pkg ?: packageName)
            .apply { if (amountParam != null) appendQueryParameter("amount", amountParam) }
            .build()
        openRapidoCash(uri)
    }

    private fun evaluate(sourcePackage: String) {
        if (evaluating || sourcePackage == packageName) return
        evaluating = true
        try {
            val text = collectScreenText(null, sourcePackage)
            if (text.length < 6) return
            val normalized = text.lowercase(Locale.ROOT)
            val monitored = isMonitored(sourcePackage)
            val rideLike = monitored || RIDE_WORDS.any { normalized.contains(it) }

            val marker = FINAL_MARKERS.firstOrNull { normalized.contains(it) }
            if (marker == null) {
                pendingKey = null
                return
            }
            if (ACTIVE_RIDE_MARKERS.any { normalized.contains(it) }) {
                pendingKey = null
                rememberRideScreen(sourcePackage, normalized, marker, emptyList(), false, "corrida em andamento")
                return
            }
            val amounts = amountsIn(text)
            if (amounts.isEmpty()) {
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, "sem valor")
                return
            }
            if (!rideLike) {
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, "aplicativo não reconhecido")
                return
            }

            // The final fare is the highest fare shown on the completion screen
            // (sub-values such as tips or the already charged amount are smaller).
            val amount = amounts.max()
            val key = "$sourcePackage|$amount"
            val now = SystemClock.elapsedRealtime()
            if (pendingKey != key) {
                pendingKey = key
                pendingSince = now
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, "lendo")
                return
            }
            if (now - pendingSince < STABLE_MS) return
            if (key == lastKey && now - lastSentAt < REPEAT_WINDOW_MS) return
            if (now - lastSentAt < MIN_GAP_MS) return
            lastKey = key
            lastSentAt = now

            val amountParam = String.format(Locale.US, "%.2f", amount)
            rememberRideScreen(sourcePackage, normalized, marker, amounts, true, "capturado")
            saveCapture(sourcePackage, amountParam, marker, true, false)

            val uri = Uri.Builder()
                .scheme(SCHEME)
                .authority("capture")
                .appendQueryParameter("amount", amountParam)
                .appendQueryParameter("source", sourcePackage)
                .appendQueryParameter("sourcePackage", sourcePackage)
                .build()
            openRapidoCash(uri)
        } finally {
            evaluating = false
        }
    }

    private fun amountsIn(text: String): List<Double> =
        AMOUNT_PATTERN.findAll(text)
            .mapNotNull { it.groupValues.getOrNull(1)?.replace(".", "")?.toDoubleOrNull() }
            .filter { it > 0.0 && it < 10_000.0 }
            .toList()

    private fun collectScreenText(event: AccessibilityEvent?, expectedPackage: String): String {
        val builder = StringBuilder()
        try {
            val root = rootInActiveWindow
            if (root != null) {
                val rootPackage = root.packageName?.toString()
                if (rootPackage == null || rootPackage == expectedPackage) {
                    collectNode(root, builder, 0)
                }
                root.recycle()
            }
        } catch (_: Exception) {
            // Some apps block window content; fall back to the event payload.
        }
        if (builder.length < 12 && event != null) {
            event.text?.forEach { builder.append(' ').append(it) }
            event.contentDescription?.let { builder.append(' ').append(it) }
        }
        return builder.toString()
    }

    private fun collectNode(node: AccessibilityNodeInfo, builder: StringBuilder, depth: Int) {
        if (depth > 40 || builder.length > 12_000) return
        node.text?.let { builder.append(' ').append(it) }
        node.contentDescription?.let { builder.append(' ').append(it) }
        val count = minOf(node.childCount, MAX_NODES)
        for (index in 0 until count) {
            val child = node.getChild(index) ?: continue
            collectNode(child, builder, depth + 1)
            child.recycle()
        }
    }

    private fun rememberRideScreen(
        sourcePackage: String,
        screenText: String,
        marker: String?,
        amounts: List<Double>,
        captured: Boolean,
        reason: String,
    ) {
        val prefs = readPrefs(this)
        prefs.edit().putLong(KEY_LAST_SEEN, System.currentTimeMillis()).apply()
        try {
            val amountList = JSONArray()
            amounts.forEachIndexed { index, amount -> amountList.put(index, amount) }
            val screen = JSONObject()
                .put("package", sourcePackage)
                .put("app", appNameFor(sourcePackage) ?: JSONObject.NULL)
                .put("known", isMonitored(sourcePackage))
                .put("marker", marker ?: JSONObject.NULL)
                .put("amounts", amountList)
                .put("captured", captured)
                .put("reason", reason)
                .put("sample", screenText.trim().take(160))
                .put("time", System.currentTimeMillis())
            prefs.edit().putString(KEY_LAST_RIDE_SCREEN, screen.toString()).apply()
        } catch (_: Exception) {
            // Diagnosis is best effort only.
        }
        if (isMonitored(sourcePackage) || marker != null) return
        // Unrecognized app with ride words: keep it for on-device diagnosis.
        try {
            val current = JSONObject(prefs.getString(KEY_RECENT_APPS, "{}") ?: "{}")
            val entry = JSONObject().put("time", System.currentTimeMillis())
                .put("sample", screenText.trim().take(160))
            current.put(sourcePackage, entry)
            while (current.length() > 8) {
                current.remove(current.keys().asSequence().minByOrNull { current.getJSONObject(it).optLong("time") })
            }
            prefs.edit().putString(KEY_RECENT_APPS, current.toString()).apply()
        } catch (_: Exception) {
            // Diagnosis is best effort only.
        }
    }

    private fun saveCapture(
        sourcePackage: String,
        amount: String,
        marker: String,
        withAmount: Boolean,
        manual: Boolean,
    ) {
        val payload = JSONObject()
            .put("amount", amount)
            .put("package", sourcePackage)
            .put("app", appNameFor(sourcePackage) ?: JSONObject.NULL)
            .put("marker", marker)
            .put("hasAmount", withAmount)
            .put("manual", manual)
            .put("time", System.currentTimeMillis())
        readPrefs(this).edit().putString(KEY_LAST_CAPTURE, payload.toString()).apply()
    }

    private fun openRapidoCash(uri: Uri) {
        // A launcher intent (getLaunchIntentForPackage) is ACTION_MAIN: with the app already
        // open, Expo Router ignores its data and only brings the start screen forward, losing
        // the capture. ACTION_VIEW + package goes through the VIEW intent filter, so the
        // activity receives the link in onNewIntent (app open/background) or onCreate (closed).
        try {
            val intent = Intent(Intent.ACTION_VIEW, uri).setPackage(packageName)
            intent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP,
            )
            startActivity(intent)
        } catch (_: Exception) {
            try {
                // Last resort: open the app without the value; the floating button can be used.
                val fallback = packageManager.getLaunchIntentForPackage(packageName)
                    ?: Intent(Intent.ACTION_VIEW, uri).setPackage(packageName)
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                startActivity(fallback)
            } catch (_: Exception) {
                // Nothing else can be done without the user reopening the app.
            }
        }
    }

    override fun onInterrupt() = Unit
}

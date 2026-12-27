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
 * The screen is read from every window the accessibility service can see, not only from
 * rootInActiveWindow: the floating button itself is a window on top, so the active window can
 * be the Rápido Cash overlay instead of the driver app. The window whose package is a
 * supported driver app (exact package name) is the one read.
 */
class RapidocashAccessibilityService : AccessibilityService() {

    companion object {
        const val PREFS = "rapidocash_accessibility"
        const val KEY_LAST_CAPTURE = "last_capture"
        const val KEY_RECENT_APPS = "recent_final_screens"
        const val KEY_LAST_SEEN = "last_seen"
        const val KEY_LAST_RIDE_SCREEN = "last_ride_screen"
        const val KEY_LAST_FOCUS = "last_focus"
        const val KEY_LAST_BUBBLE = "last_bubble"

        const val REASON_CAPTURED = "capturado"
        const val REASON_READING = "lendo"
        const val REASON_REPEATED = "repetido"
        const val REASON_COOLDOWN = "aguardando"
        const val REASON_NO_MARKER = "sem marcador final"
        const val REASON_ACTIVE_RIDE = "corrida em andamento"
        const val REASON_NO_AMOUNT = "sem valor"
        const val REASON_NO_TEXT = "tela sem texto"
        const val REASON_UNSUPPORTED = "pacote não cadastrado"
        const val REASON_NO_WINDOW = "nenhuma janela lida"
        const val REASON_MANUAL = "botão flutuante"
        const val REASON_MANUAL_NO_MARKER = "botão flutuante sem marcador"

        @Volatile
        var connected = false
            private set

        /**
         * Exact driver app package names from Google Play. The automatic capture only runs for
         * these packages; the RapidoCar prefix covers other package variants of the same app.
         */
        val SUPPORTED_PACKAGES: Map<String, String> = linkedMapOf(
            "com.app99.driver" to "99",
            "com.taxis99" to "99",
            "br.com.devbase.rapidocar.prestador" to "RapidoCar",
            "br.com.devbase.logurbano.prestador" to "LOG Urbano",
            "br.com.logurbano.driver" to "LOG Urbano",
            "br.com.moovecar.taxi.drivermachine" to "MooveCar",
            "br.com.urbanonorte.taxi.drivermachine" to "Urbano Norte",
            "br.com.televomobilearaxa.taxi.drivermachine" to "Te Levo",
        )

        /** Families of the same app published under another suffix. */
        val SUPPORTED_PREFIXES: List<Pair<String, String>> = listOf(
            "br.com.devbase.rapidocar." to "RapidoCar",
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

        /** Ride words that make an unknown app worth showing in the diagnostics. */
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

        /** Exact package (or known variant) of a supported driver app. */
        fun appNameFor(packageName: String?): String? {
            if (packageName == null) return null
            val pkg = packageName.trim().lowercase(Locale.ROOT)
            SUPPORTED_PACKAGES[pkg]?.let { return it }
            return SUPPORTED_PREFIXES.firstOrNull { pkg.startsWith(it.first) }?.second
        }

        fun isMonitored(packageName: String?): Boolean = appNameFor(packageName) != null

        fun readPrefs(context: Context) =
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        /** Deep-link scheme of this app, filled by the config plugin. */
        private const val SCHEME = "__SCHEME__"
    }

    /** One screen read: which window package was read, its text and every window seen. */
    private class ScreenRead(
        val packageName: String?,
        val text: String,
        val windows: List<String>,
    )

    private val handler = Handler(Looper.getMainLooper())
    private var lastKey: String? = null
    private var lastSentAt = 0L
    private var pendingKey: String? = null
    private var pendingSince = 0L
    private var lastFocusPackage: String? = null
    private var evaluating = false
    private var lastUnknownLogged: String? = null

    private val ticker = object : Runnable {
        override fun run() {
            safeTick()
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
        when (event.eventType) {
            AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED,
            AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED,
            AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED,
            -> safeTick()
        }
    }

    /** Timer and event path: reads the supported window on screen, if any. */
    private fun safeTick() {
        try {
            tick()
        } catch (_: Exception) {
            // The timer must survive any single failure.
        }
    }

    private fun tick() {
        if (!connected) return
        val screen = readScreen()
        val topPackage = screen.windows.firstOrNull()
        if (topPackage != null && topPackage != packageName) updateFocus(topPackage)
        updateBubble()
        val pkg = screen.packageName ?: return
        if (pkg == packageName) return
        if (isMonitored(pkg)) {
            lastUnknownLogged = null
            evaluate(pkg, screen.text)
        } else if (lastUnknownLogged != pkg) {
            val normalized = screen.text.lowercase(Locale.ROOT)
            if (looksLikeRideScreen(normalized)) {
                // Unsupported app with ride words: keep it in the diagnostics for support.
                lastUnknownLogged = pkg
                rememberRideScreen(
                    pkg,
                    normalized,
                    FINAL_MARKERS.firstOrNull { normalized.contains(it) },
                    amountsIn(screen.text),
                    false,
                    REASON_UNSUPPORTED,
                    screen.windows,
                )
            }
        }
    }

    /**
     * Reads every window the service can see and picks the one to read: the first supported
     * driver app window (windows are listed with the top one first). Windows of this app (the
     * floating button overlay) are skipped. Without a supported window the first other window
     * is returned for the diagnostics only.
     */
    private fun readScreen(): ScreenRead {
        val seen = ArrayList<String>()
        var target: String? = null
        val texts = HashMap<String, StringBuilder>()

        try {
            val list = windows ?: emptyList()
            for (window in list) {
                val root = windowRoot(window) ?: continue
                try {
                    val pkg = root.packageName?.toString() ?: continue
                    seen.add(pkg)
                    if (pkg == packageName) continue
                    if (target == null || (!isMonitored(target) && isMonitored(pkg))) {
                        target = pkg
                    }
                    if (texts[pkg] == null) texts[pkg] = StringBuilder()
                } finally {
                    root.recycle()
                }
            }
            val chosen = target
            if (chosen != null) {
                for (window in list) {
                    val root = windowRoot(window) ?: continue
                    try {
                        if (root.packageName?.toString() == chosen) {
                            texts[chosen]?.let { collectNode(root, it, 0) }
                        }
                    } finally {
                        root.recycle()
                    }
                }
            }
        } catch (_: Exception) {
            // Some apps block window listing; fall back to the active window below.
        }

        if (target == null) {
            val root = try {
                rootInActiveWindow
            } catch (_: Exception) {
                null
            }
            if (root != null) {
                try {
                    val pkg = root.packageName?.toString()
                    if (pkg != null) {
                        if (seen.isEmpty()) seen.add(pkg)
                        if (pkg != packageName) {
                            target = pkg
                            val builder = StringBuilder()
                            collectNode(root, builder, 0)
                            texts[pkg] = builder
                        }
                    }
                } finally {
                    root.recycle()
                }
            }
        }

        val chosen = target
        return ScreenRead(chosen, chosen?.let { texts[it]?.toString() } ?: "", seen)
    }

    private fun windowRoot(window: android.view.accessibility.AccessibilityWindowInfo): AccessibilityNodeInfo? =
        try {
            window.root
        } catch (_: Exception) {
            null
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

    /**
     * Floating button: read the driver app window right now and open the Pix screen. On the
     * final screen the highest value is used even if no marker is found; with nothing readable
     * the Pix screen opens with the value field ready to type.
     */
    fun onBubbleTapped() {
        val screen = readScreen()
        val pkg = screen.packageName
        val normalized = screen.text.lowercase(Locale.ROOT)
        val marker = FINAL_MARKERS.firstOrNull { normalized.contains(it) }
        val amounts = amountsIn(screen.text)
        val amount = amounts.maxOrNull()
        val reason = when {
            pkg == null -> REASON_NO_WINDOW
            !isMonitored(pkg) -> REASON_UNSUPPORTED
            amount == null -> REASON_NO_AMOUNT
            marker == null -> REASON_MANUAL_NO_MARKER
            else -> REASON_MANUAL
        }
        if (pkg != null) {
            rememberRideScreen(pkg, normalized, marker, amounts, amount != null, reason, screen.windows)
        }
        val amountParam = amount?.let { String.format(Locale.US, "%.2f", it) }
        saveCapture(pkg ?: "manual", amountParam ?: "0.00", marker ?: "manual", amountParam != null, true)
        saveBubbleCapture(pkg, amountParam, marker, reason, screen.windows)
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

    private fun looksLikeRideScreen(normalized: String): Boolean =
        FINAL_MARKERS.any { normalized.contains(it) } || RIDE_WORDS.any { normalized.contains(it) }

    private fun evaluate(sourcePackage: String, text: String) {
        if (evaluating || sourcePackage == packageName) return
        evaluating = true
        try {
            val normalized = text.lowercase(Locale.ROOT)
            if (normalized.length < 6) {
                rememberRideScreen(sourcePackage, normalized, null, emptyList(), false, REASON_NO_TEXT, emptyList())
                return
            }
            val marker = FINAL_MARKERS.firstOrNull { normalized.contains(it) }
            val amounts = amountsIn(text)
            if (marker == null) {
                // Without the completion marker the Pix never opens on its own.
                pendingKey = null
                rememberRideScreen(sourcePackage, normalized, null, amounts, false, REASON_NO_MARKER, emptyList())
                return
            }
            if (ACTIVE_RIDE_MARKERS.any { normalized.contains(it) }) {
                pendingKey = null
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, REASON_ACTIVE_RIDE, emptyList())
                return
            }
            if (amounts.isEmpty()) {
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, REASON_NO_AMOUNT, emptyList())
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
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, REASON_READING, emptyList())
                return
            }
            if (now - pendingSince < STABLE_MS) return
            if (key == lastKey && now - lastSentAt < REPEAT_WINDOW_MS) {
                rememberRideScreen(sourcePackage, normalized, marker, amounts, true, REASON_REPEATED, emptyList())
                return
            }
            if (now - lastSentAt < MIN_GAP_MS) {
                rememberRideScreen(sourcePackage, normalized, marker, amounts, false, REASON_COOLDOWN, emptyList())
                return
            }
            lastKey = key
            lastSentAt = now

            val amountParam = String.format(Locale.US, "%.2f", amount)
            rememberRideScreen(sourcePackage, normalized, marker, amounts, true, REASON_CAPTURED, emptyList())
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
        windows: List<String>,
    ) {
        val prefs = readPrefs(this)
        prefs.edit().putLong(KEY_LAST_SEEN, System.currentTimeMillis()).apply()
        try {
            val amountList = JSONArray()
            amounts.forEachIndexed { index, amount -> amountList.put(index, amount) }
            val windowList = JSONArray()
            windows.forEachIndexed { index, pkg -> windowList.put(index, pkg) }
            val screen = JSONObject()
                .put("package", sourcePackage)
                .put("app", appNameFor(sourcePackage) ?: JSONObject.NULL)
                .put("known", isMonitored(sourcePackage))
                .put("marker", marker ?: JSONObject.NULL)
                .put("amounts", amountList)
                .put("windows", windowList)
                .put("captured", captured)
                .put("reason", reason)
                .put("sample", screenText.trim().take(200))
                .put("time", System.currentTimeMillis())
            prefs.edit().putString(KEY_LAST_RIDE_SCREEN, screen.toString()).apply()
        } catch (_: Exception) {
            // Diagnosis is best effort only.
        }
        if (isMonitored(sourcePackage) || marker == null) return
        // Unrecognized app showing a completion screen: keep it for on-device diagnosis.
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

    /** Last floating button tap: package read, value (or none), reason and time. */
    private fun saveBubbleCapture(
        sourcePackage: String?,
        amount: String?,
        marker: String?,
        reason: String,
        windows: List<String>,
    ) {
        try {
            val windowList = JSONArray()
            windows.forEachIndexed { index, pkg -> windowList.put(index, pkg) }
            val payload = JSONObject()
                .put("package", sourcePackage ?: JSONObject.NULL)
                .put("app", appNameFor(sourcePackage) ?: JSONObject.NULL)
                .put("amount", amount ?: JSONObject.NULL)
                .put("marker", marker ?: JSONObject.NULL)
                .put("hasAmount", amount != null)
                .put("reason", reason)
                .put("windows", windowList)
                .put("time", System.currentTimeMillis())
            readPrefs(this).edit().putString(KEY_LAST_BUBBLE, payload.toString()).apply()
        } catch (_: Exception) {
            // Diagnosis is best effort only.
        }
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

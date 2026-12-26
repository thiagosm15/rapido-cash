package __PACKAGE__.accessibility

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import kotlin.math.abs
import kotlin.math.min

/**
 * Round black button with the Rápido Cash symbol (lightning bolt, verified check and money)
 * in green. Drawn with code so it has no text. Lives in an accessibility overlay window,
 * so it stays above every other app while the accessibility service is on.
 */
object RapidocashFloatingBubble {

    private var view: BubbleView? = null

    fun isShown(): Boolean = view != null

    @SuppressLint("ClickableViewAccessibility")
    fun show(service: RapidocashAccessibilityService, onTap: () -> Unit) {
        if (view != null) return
        val wm = service.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val size = (60 * service.resources.displayMetrics.density).toInt()
        val bubble = BubbleView(service, wm, onTap)
        val params = WindowManager.LayoutParams(
            size,
            size,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            android.graphics.PixelFormat.TRANSLUCENT,
        )
        val prefs = RapidocashAccessibilityService.readPrefs(service)
        val metrics = service.resources.displayMetrics
        params.gravity = Gravity.TOP or Gravity.START
        params.x = prefs.getInt(BubbleView.KEY_X, 0).coerceIn(0, metrics.widthPixels - size)
        params.y = prefs.getInt(BubbleView.KEY_Y, metrics.heightPixels / 3)
            .coerceIn(0, metrics.heightPixels - size)
        bubble.params = params
        try {
            wm.addView(bubble, params)
            view = bubble
        } catch (_: Exception) {
            view = null
        }
    }

    fun hide(service: RapidocashAccessibilityService) {
        val bubble = view ?: return
        view = null
        try {
            val wm = service.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.removeView(bubble)
        } catch (_: Exception) {
            // Already detached.
        }
    }
}

@SuppressLint("ViewConstructor")
class BubbleView(
    context: Context,
    private val windowManager: WindowManager,
    private val onTap: () -> Unit,
) : View(context) {

    companion object {
        const val KEY_X = "bubble_x"
        const val KEY_Y = "bubble_y"
        private const val GREEN = 0xFF22C55E.toInt()
        private const val BLACK = 0xFF0B0F0D.toInt()
    }

    lateinit var params: WindowManager.LayoutParams

    private val density = resources.displayMetrics.density
    private fun dp(value: Float) = value * density

    private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = GREEN
        style = Paint.Style.STROKE
        strokeWidth = dp(2f)
    }
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = BLACK
        setShadowLayer(dp(6f), 0f, dp(2f), 0x66000000)
    }
    private val greenPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = GREEN
        style = Paint.Style.FILL
    }
    private val strokeGreenPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = GREEN
        style = Paint.Style.STROKE
        strokeWidth = dp(1.6f)
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val checkPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = BLACK
        style = Paint.Style.STROKE
        strokeWidth = dp(1.8f)
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val moneyTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = GREEN
        textSize = dp(9f)
        typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        textAlign = Paint.Align.CENTER
    }
    private val bolt = Path()
    private val check = Path()
    private val moneyNote = RectF()
    private val badge = RectF()

    private var downRawX = 0f
    private var downRawY = 0f
    private var startX = 0
    private var startY = 0
    private var dragging = false

    init {
        setLayerType(LAYER_TYPE_SOFTWARE, null)
        isClickable = true
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat()
        val h = height.toFloat()
        val c = min(w, h) / 2f
        val centerX = c
        val centerY = c
        val radius = c - dp(5f)

        canvas.drawCircle(centerX, centerY, radius, fillPaint)
        canvas.drawCircle(centerX, centerY, radius, ringPaint)

        // Lightning bolt, left half of the circle.
        val bx = centerX - dp(8f)
        val by = centerY - dp(11f)
        bolt.reset()
        bolt.moveTo(bx + dp(5f), by)
        bolt.lineTo(bx - dp(3f), by + dp(11f))
        bolt.lineTo(bx + dp(1f), by + dp(11f))
        bolt.lineTo(bx - dp(1f), by + dp(20f))
        bolt.lineTo(bx + dp(8f), by + dp(7f))
        bolt.lineTo(bx + dp(3f), by + dp(7f))
        bolt.close()
        canvas.drawPath(bolt, greenPaint)

        // Money note with "R$", right half.
        moneyNote.set(centerX + dp(2f), centerY - dp(9f), centerX + dp(15f), centerY + dp(3f))
        canvas.drawRoundRect(moneyNote, dp(2.5f), dp(2.5f), strokeGreenPaint)
        val textY = moneyNote.centerY() - (moneyTextPaint.descent() + moneyTextPaint.ascent()) / 2f
        canvas.drawText("R$", moneyNote.centerX(), textY, moneyTextPaint)

        // Verified badge, bottom right.
        val badgeR = dp(6.5f)
        badge.set(
            centerX + dp(4f) - badgeR,
            centerY + dp(1f) - badgeR,
            centerX + dp(4f) + badgeR,
            centerY + dp(1f) + badgeR,
        )
        canvas.drawRoundRect(badge, dp(2f), dp(2f), greenPaint)
        check.reset()
        check.moveTo(badge.centerX() - dp(3f), badge.centerY())
        check.lineTo(badge.centerX() - dp(1f), badge.centerY() + dp(2f))
        check.lineTo(badge.centerX() + dp(3f), badge.centerY() - dp(2.2f))
        canvas.drawPath(check, checkPaint)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                downRawX = event.rawX
                downRawY = event.rawY
                startX = params.x
                startY = params.y
                dragging = false
                alpha = 0.85f
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = (event.rawX - downRawX).toInt()
                val dy = (event.rawY - downRawY).toInt()
                if (!dragging && abs(dx) + abs(dy) > dp(8f)) dragging = true
                if (dragging) {
                    moveTo(startX + dx, startY + dy)
                }
                return true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                alpha = 1f
                if (dragging) {
                    savePosition()
                } else if (event.actionMasked == MotionEvent.ACTION_UP) {
                    performClick()
                }
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean {
        super.performClick()
        onTap()
        return true
    }

    private fun moveTo(x: Int, y: Int) {
        val metrics = resources.displayMetrics
        params.x = x.coerceIn(0, metrics.widthPixels - width)
        params.y = y.coerceIn(0, metrics.heightPixels - height)
        try {
            windowManager.updateViewLayout(this, params)
        } catch (_: Exception) {
            // The window may be gone while the service is stopping.
        }
    }

    private fun savePosition() {
        try {
            RapidocashAccessibilityService.readPrefs(context).edit()
                .putInt(KEY_X, params.x)
                .putInt(KEY_Y, params.y)
                .apply()
        } catch (_: Exception) {
            // Position is cosmetic only.
        }
    }
}

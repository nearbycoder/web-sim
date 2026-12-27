package dev.websim.focus

import android.app.Activity
import android.content.SharedPreferences
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.*

// Edit a headline or a duration in minutes, then run again.
private const val FOCUS_TITLE = "Time to focus."
private const val BREAK_TITLE = "Take a break."
private class Preset(val name: String, val minutes: Int)
private val presets = arrayOf(Preset("Focus", 25), Preset("Short break", 5), Preset("Long break", 15))
private const val PAPER = 0xfffffaf0.toInt()
private const val INK = 0xff172952.toInt()
private const val BLUE = 0xff1f52e0.toInt()
private const val SKY = 0xffe3ebff.toInt()
private const val HONEY = 0xffffc438.toInt()

class MainActivity : Activity(), Runnable {
    private enum class Phase { Ready, Running, Paused, Complete }
    private var phase = Phase.Ready
    private var index = 0
    private var end = 0L
    private var left = 0L
    private val focus get() = index == 0
    private val duration get() = presets[index].minutes * 60_000L
    private val active get() = phase == Phase.Running || phase == Phase.Paused
    private lateinit var history: SharedPreferences
    private lateinit var title: TextView
    private lateinit var clock: TextView
    private lateinit var status: TextView
    private lateinit var dial: Dial
    private lateinit var choices: Array<LinearLayout>
    private lateinit var totals: Array<LinearLayout>
    private lateinit var primary: Button
    private lateinit var reset: Button

    @Suppress("DEPRECATION")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.statusBarColor = PAPER
        var icons = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        if (Build.VERSION.SDK_INT >= 26) {
            window.navigationBarColor = PAPER
            icons = icons or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        }
        window.decorView.systemUiVisibility = icons
        history = getSharedPreferences("focus", MODE_PRIVATE)
        phase = Phase.values()[history.getInt("phase", 0)]
        index = history.getInt("index", 0)
        end = history.getLong("end", 0)
        left = history.getLong("left", 0)
        buildScreen()
    }

    override fun onResume() {
        super.onResume()
        render()
    }

    override fun onPause() {
        clock.removeCallbacks(this)
        super.onPause()
    }

    private fun save() {
        history.edit().putInt("index", index).putInt("phase", phase.ordinal)
            .putLong("end", end).putLong("left", left).apply()
        render()
    }

    private fun toggle() {
        val now = System.currentTimeMillis()
        if (phase == Phase.Running) {
            if (now >= end) return finishSession()
            left = end - now
            phase = Phase.Paused
        } else {
            end = now + if (active) left else duration
            phase = Phase.Running
        }
        save()
    }

    private fun resetTimer() {
        if (phase == Phase.Running && System.currentTimeMillis() >= end) return finishSession()
        phase = Phase.Ready
        save()
    }

    private fun finishSession() {
        phase = Phase.Complete
        val edit = history.edit()
        if (focus) {
            edit.putInt("sessions", history.getInt("sessions", 0) + 1)
            edit.putInt("minutes", history.getInt("minutes", 0) + presets[index].minutes)
        } else edit.putInt("breaks", history.getInt("breaks", 0) + 1)
        edit.putInt("phase", phase.ordinal).apply()
        render()
    }

    // A delayed update always catches up to the original end time.
    override fun run() {
        if (phase == Phase.Running) {
            left = min(duration, end - System.currentTimeMillis())
            if (left <= 0) return finishSession()
            clock.postDelayed(this, (left - 1) % 1000 + 1)
        } else if (!active) left = if (phase == Phase.Ready) duration else 0

        val seconds = (left + 999) / 1000
        clock.text = digits(seconds / 60) + ":" + digits(seconds % 60)
        clock.contentDescription = "${seconds / 60} min, ${seconds % 60} sec remaining"
        dial.fraction = left.toFloat() / duration
        dial.invalidate()
    }

    private fun digits(n: Long) = if (n < 10) "0$n" else "$n"

    private fun render() {
        clock.removeCallbacks(this)
        title.text = if (phase == Phase.Complete) "Nicely done!" else if (focus) FOCUS_TITLE else BREAK_TITLE
        status.text = if (phase == Phase.Running) (if (focus) "Focusing" else "Resting") else phase.name
        primary.text = when (phase) {
            Phase.Running -> "Pause"
            Phase.Paused -> "Resume"
            else -> if (focus) "Start focus" else "Start break"
        }
        reset.visibility = if (active) View.VISIBLE else View.GONE
        for (i in choices.indices) {
            val choice = choices[i]
            val selected = index == i
            choice.isEnabled = !active
            val preset = presets[i]
            choice.contentDescription = "${preset.name}, ${preset.minutes} minutes" + if (selected) ", selected" else ""
            choice.background = rounded(if (selected) BLUE else SKY, 16)
            for (row in 0..1) (choice.getChildAt(row) as TextView).setTextColor(if (selected) -1 else INK)
        }
        stat(0, "sessions", "Completed focus sessions")
        stat(1, "minutes", "Minutes focused")
        stat(2, "breaks", "Completed breaks")
        run()
    }

    private fun stat(i: Int, key: String, description: String) {
        val number = history.getInt(key, 0)
        totals[i].contentDescription = "$description, $number"
        (totals[i].getChildAt(0) as TextView).text = number.toString()
    }

    private fun dp(n: Int) = (n * resources.displayMetrics.density).roundToInt()
    private fun rounded(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }
    private fun stack(horizontal: Boolean = false) = LinearLayout(this).apply {
        orientation = if (horizontal) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
        gravity = Gravity.CENTER
    }
    private fun label(text: String, size: Int, color: Int = INK, bold: Boolean = true) = TextView(this).apply {
        this.text = text
        textSize = size.toFloat()
        setTextColor(color)
        gravity = Gravity.CENTER
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }
    private fun button(text: String, fill: Int, color: Int) = Button(this).apply {
        this.text = text
        isAllCaps = false
        textSize = 18f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(color)
        background = rounded(fill, 28)
        setPadding(0, 0, 0, 0)
        gravity = Gravity.CENTER
    }
    private fun LinearLayout.share(child: View, gap: Int = 0) {
        val params = LinearLayout.LayoutParams(0, MATCH_PARENT, 1f)
        params.leftMargin = dp(gap)
        addView(child, params)
    }
    private fun LinearLayout.gap(height: Int) = addView(View(this@MainActivity), MATCH_PARENT, dp(height))

    private fun buildScreen() {
        val config = resources.configuration
        val w = config.screenWidthDp
        val h = config.screenHeightDp
        val wide = w > h && w >= 500
        val gap = if (h < (if (wide) 480 else 680)) 12 else 24
        val side = if (wide) minOf(320, h - 78, w * 2 / 5)
                   else minOf(320, w - 48, h - 316 - gap * 3).coerceAtLeast(148)

        val root = stack(wide)
        root.fitsSystemWindows = true
        root.setBackgroundColor(PAPER)
        val panel = if (wide) stack() else root
        val width = min(if (wide) 400 else 420, w - 44 - if (wide) side + gap + 40 else 0)
        title = label("", if (width < 285) 30 else 36).apply { gravity = Gravity.LEFT or Gravity.CENTER_VERTICAL }
        panel.addView(title, dp(width), dp(46))
        panel.gap(14)
        val options = stack(true)
        choices = Array(presets.size) { i ->
            stack().apply {
                addView(label(presets[i].name, if (width < 302) 12 else 14), MATCH_PARENT, dp(21))
                addView(label("${presets[i].minutes} min", 13, INK, false), MATCH_PARENT, dp(19))
                isFocusable = true
                setOnClickListener {
                    index = i
                    resetTimer()
                }
                options.share(this, if (i == 0) 0 else 6)
            }
        }
        panel.addView(options, dp(width), dp(58))
        panel.gap(gap)

        val face = FrameLayout(this)
        dial = Dial()
        face.addView(dial)
        val readout = stack()
        readout.gap(side * 15 / 100)
        clock = label("", side * 22 / 100)
        status = label("", max(13, side * 57 / 1000), BLUE)
        status.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        readout.addView(clock, MATCH_PARENT, dp(side * 28 / 100))
        readout.addView(status, MATCH_PARENT, dp(max(20, side * 8 / 100)))
        face.addView(readout)
        root.addView(face, dp(side), dp(side))
        if (wide) {
            root.addView(View(this), dp(gap), 1)
            root.addView(panel, dp(width), MATCH_PARENT)
        } else panel.gap(gap)

        val actions = stack(true)
        primary = button("", BLUE, -1).apply { setOnClickListener { toggle() } }
        reset = button("Reset", SKY, INK).apply { setOnClickListener { resetTimer() } }
        actions.share(primary)
        actions.share(reset, 10)
        panel.addView(actions, dp(width), dp(54))
        panel.gap(gap)
        val stats = stack(true).apply { background = rounded(SKY, 20) }
        val labels = arrayOf("Sessions", "Focus min", "Breaks")
        totals = Array(labels.size) { i ->
            stack().apply {
                addView(label("", 24), MATCH_PARENT, dp(31))
                addView(label(labels[i], 13, INK, false), MATCH_PARENT, dp(21))
                stats.share(this)
            }
        }
        panel.addView(stats, dp(width), dp(72))
        setContentView(root)
    }

    private inner class Dial : View(this@MainActivity) {
        var fraction = 1f
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        override fun onDraw(canvas: Canvas) {
            val d = width.toFloat()
            val x = d / 2
            paint.style = Paint.Style.STROKE
            paint.strokeCap = Paint.Cap.ROUND
            paint.strokeWidth = d * 0.05f
            paint.color = SKY
            canvas.drawCircle(x, x, d * 0.465f, paint)
            paint.color = BLUE
            val margin = d * 0.035f
            val sweep = 360f * fraction
            canvas.drawArc(margin, margin, d - margin, d - margin, 270 - sweep, sweep, false, paint)
            paint.style = Paint.Style.FILL
            for (i in 0..11) {
                val a = i * PI / 6
                canvas.drawCircle(x + cos(a).toFloat() * d * 0.39f, x + sin(a).toFloat() * d * 0.39f, d * 0.007f, paint)
            }
            val y = d * 0.28f
            val r = d * 0.078f
            paint.color = HONEY
            canvas.drawCircle(x, y, r, paint)
            paint.strokeWidth = r * 0.15f
            for (i in 0..7) {
                val dx = cos(i * PI / 4).toFloat() * r
                val dy = sin(i * PI / 4).toFloat() * r
                canvas.drawLine(x + dx * 1.25f, y + dy * 1.25f, x + dx * 1.5f, y + dy * 1.5f, paint)
            }
            paint.color = INK
            canvas.drawCircle(x - r * 0.32f, y - r * 0.14f, r * 0.085f, paint)
            canvas.drawCircle(x + r * 0.32f, y - r * 0.14f, r * 0.085f, paint)
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = r * 0.09f
            val smile = r * 0.43f
            canvas.drawArc(x - smile, y - smile, x + smile, y + smile, 32f, 116f, false, paint)
        }
    }
}

package dev.example.pocketnotes

import android.app.Activity
import android.content.SharedPreferences
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.text.StaticLayout
import android.text.TextPaint
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.inputmethod.*
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.*

private const val PAPER = 0xfffaf9f6.toInt()
private const val INK = 0xff222327.toInt()
private const val MUTED = 0xff60606c.toInt()
private const val INDIGO = 0xff4f46e5.toInt()
private const val LAVENDER = 0xffeeecfe.toInt()
private const val RED = 0xffa1293b.toInt()
private const val LIST = -2
private const val NEW = -1
private const val LIMIT = 50

private fun String.characters() = Character.codePointCount(this, 0, length)

class MainActivity : Activity() {
    private lateinit var notes: SharedPreferences
    private lateinit var keyboard: InputMethodManager
    private lateinit var heading: Field
    private lateinit var body: Field
    private lateinit var message: TextView
    private var editing = LIST
    private var confirming = false
    private var page = 0
    private val count get() = notes.getInt("count", 0)
    private val panelWidth get() = min(540, resources.configuration.screenWidthDp - 40)

    @Suppress("DEPRECATION")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        window.statusBarColor = PAPER
        var flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        if (Build.VERSION.SDK_INT >= 26) {
            flags = flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            window.navigationBarColor = PAPER
        }
        window.decorView.systemUiVisibility = flags
        notes = getSharedPreferences("notes", MODE_PRIVATE)
        keyboard = getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager
        page = state?.getInt("page") ?: 0
        val index = state?.getInt("editing") ?: LIST
        if (index == LIST) showList() else edit(index, state)
    }

    override fun onSaveInstanceState(state: Bundle) {
        super.onSaveInstanceState(state)
        state.putInt("page", page)
        state.putInt("editing", editing)
        if (editing != LIST) {
            state.putString("title", heading.value)
            state.putString("body", body.value)
            state.putBoolean("confirm", confirming)
        }
    }

    @Deprecated("Handle back on all supported Android versions")
    override fun onBackPressed() {
        if (confirming) confirm(false)
        else if (editing != LIST) showList()
        else finish()
    }

    private fun stored(key: String, index: Int) = notes.getString(key + index, "").orEmpty()

    private fun save() {
        val title = heading.value.trim()
        if (title.isEmpty() && body.value.isBlank()) {
            feedback("Enter a title or a note.")
            return
        }
        val index = if (editing == NEW) count else editing
        notes.edit().putString("title$index", title).putString("body$index", body.value)
            .putInt("count", max(count, index + 1)).apply()
        if (editing == NEW) page = 0
        showList()
    }

    private fun delete() {
        val last = count - 1
        val change = notes.edit()
        for (i in editing until last) {
            change.putString("title$i", stored("title", i + 1))
            change.putString("body$i", stored("body", i + 1))
        }
        change.remove("title$last").remove("body$last").putInt("count", last).apply()
        showList()
    }

    private fun dp(n: Int) = (n * resources.displayMetrics.density).roundToInt()
    private fun rounded(color: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(16).toFloat()
    }
    private fun column(row: Boolean = false) = LinearLayout(this).apply {
        orientation = if (row) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
        gravity = if (row) Gravity.CENTER_VERTICAL else Gravity.CENTER_HORIZONTAL
    }
    private fun label(value: String, size: Int, color: Int = INK, bold: Boolean = false) = TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(color)
        gravity = Gravity.LEFT or Gravity.CENTER_VERTICAL
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }
    private fun button(value: String, fill: Int = INDIGO, color: Int = -1, action: () -> Unit): TextView {
        val control = if (fill == PAPER) TextView(this) else Button(this)
        return control.apply {
            text = value
            isAllCaps = false
            textSize = 16f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            isFocusable = true
            setTextColor(color)
            background = rounded(fill)
            setPadding(0, 0, 0, 0)
            setOnClickListener { action() }
        }
    }
    private fun LinearLayout.row(view: View, h: Int) = addView(view, MATCH_PARENT, dp(h))
    private fun LinearLayout.gap(h: Int) = row(View(this@MainActivity), h)
    private fun LinearLayout.flex(view: View) = addView(view, LinearLayout.LayoutParams(0, MATCH_PARENT, 1f))
    private fun screen(content: LinearLayout) {
        val root = column()
        root.fitsSystemWindows = true
        root.setBackgroundColor(PAPER)
        root.addView(content, dp(panelWidth), MATCH_PARENT)
        setContentView(root)
    }

    private inner class Paper : View(this@MainActivity) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        override fun onDraw(canvas: Canvas) {
            canvas.scale(width / 80f, height / 80f)
            val save = canvas.save()
            canvas.rotate(-12f, 40f, 40f)
            paint.color = 0xffd1cdfa.toInt()
            canvas.drawRoundRect(10f, 11f, 60f, 69f, 10f, 10f, paint)
            canvas.restoreToCount(save)
            canvas.rotate(7f, 40f, 40f)
            paint.color = -1
            canvas.drawRoundRect(20f, 11f, 70f, 69f, 10f, 10f, paint)
            paint.color = INDIGO
            canvas.drawRoundRect(30f, 26f, 53f, 30f, 2f, 2f, paint)
            paint.color = 0xffb9b5f7.toInt()
            canvas.drawRoundRect(30f, 36f, 60f, 39f, 2f, 2f, paint)
            canvas.drawRoundRect(30f, 45f, 48f, 48f, 2f, 2f, paint)
        }
    }

    private fun preview(value: String, size: Int, bold: Boolean = false): TextView {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        if (bold) paint.typeface = Typeface.DEFAULT_BOLD
        paint.textSize = dp(size).toFloat()
        val room = dp(panelWidth - 38).toFloat()
        val display = if (paint.measureText(value) <= room) value else {
            var stop = paint.breakText(value, true, room - paint.measureText("…"), null)
            if (stop > 0 && value[stop - 1].isHighSurrogate()) stop--
            value.substring(0, stop) + "…"
        }
        return label(display, size, if (bold) INK else MUTED, bold)
    }

    private fun showList() {
        if (editing != LIST) keyboard.hideSoftInputFromWindow(body.windowToken, 0)
        editing = LIST
        confirming = false
        val height = resources.configuration.screenHeightDp
        val compact = height < 480
        val perPage = ((height - if (compact) 180 else 220) / 92).coerceIn(1, 10)
        val lastPage = max(0, (count - 1) / perPage)
        page = min(page, lastPage)
        val list = column()
        list.gap(if (compact) 8 else 24)
        val toolbar = column(true)
        val heading = column()
        heading.row(label("Pocket Notes", min(30, (panelWidth - 114) / 7), bold = true), 38)
        heading.row(label(if (count == 1) "1 note" else "$count notes", 16, MUTED), 24)
        toolbar.flex(heading)
        if (count < LIMIT) toolbar.addView(button("New note") { edit(NEW) }, dp(110), dp(48))
        else toolbar.addView(label("Notebook full", 15, MUTED))
        list.row(toolbar, 62)
        list.gap(if (compact) 10 else 20)
        if (count == 0) {
            val empty = column()
            empty.gravity = Gravity.CENTER
            empty.background = rounded(LAVENDER)
            if (!compact) empty.addView(Paper(), dp(80), dp(80))
            empty.gap(6)
            empty.addView(label("No notes yet", 22, INK, true).apply { gravity = Gravity.CENTER })
            empty.gap(6)
            empty.addView(label("Create your first note.", 16, MUTED).apply { gravity = Gravity.CENTER })
            list.row(empty, if (compact) 112 else 200)
        }
        for (position in page * perPage until min(count, (page + 1) * perPage)) {
            val index = count - 1 - position
            val title = stored("title", index).ifEmpty { "Untitled" }
            val summary = stored("body", index).substringBefore('\n')
            val card = column()
            card.gravity = Gravity.CENTER_VERTICAL
            card.background = rounded(LAVENDER)
            card.setPadding(dp(18), 0, dp(18), 0)
            card.row(preview(title, 18, true), 28)
            if (summary.isNotEmpty()) card.row(preview(summary, 15), 24)
            card.contentDescription = title
            card.isFocusable = true
            card.setOnClickListener { edit(index) }
            list.row(card, 80)
            list.gap(12)
        }
        if (lastPage > 0) {
            val pages = column(true)
            pages.flex(button("Previous", LAVENDER, INDIGO) { page--; showList() }.apply { isEnabled = page > 0 })
            pages.addView(label("${page + 1} / ${lastPage + 1}", 15, MUTED).apply { gravity = Gravity.CENTER }, dp(76), MATCH_PARENT)
            pages.flex(button("Next", LAVENDER, INDIGO) { page++; showList() }.apply { isEnabled = page < lastPage })
            list.row(pages, 48)
        }
        screen(list)
    }

    private lateinit var footer: LinearLayout
    private fun feedback(warning: String? = null) {
        message.setTextColor(if (warning == null) MUTED else RED)
        message.text = warning ?: "${body.value.characters()} / 1000"
    }

    private fun confirm(show: Boolean) {
        confirming = show
        footer.removeAllViews()
        if (show) {
            keyboard.hideSoftInputFromWindow(body.windowToken, 0)
            footer.flex(button("Keep", LAVENDER, INDIGO) { confirm(false) })
            footer.addView(View(this), dp(10), 1)
            footer.flex(button("Delete note", RED) { delete() })
        } else if (editing != NEW) {
            footer.flex(button("Delete", PAPER, RED) { confirm(true) })
        }
        feedback(if (show) "Delete this note?" else null)
    }

    private fun edit(index: Int, state: Bundle? = null) {
        editing = index
        val compact = resources.configuration.screenHeightDp < 480
        val editor = column()
        val toolbar = column(true)
        toolbar.addView(button("Cancel", PAPER, INDIGO) { showList() }, dp(80), MATCH_PARENT)
        toolbar.flex(label(if (index == NEW) "New note" else "Edit note", 19, bold = true).apply { gravity = Gravity.CENTER })
        toolbar.addView(button("Save") { save() }, dp(80), MATCH_PARENT)
        editor.gap(if (compact) 4 else 12)
        editor.row(toolbar, 48)
        editor.gap(if (compact) 4 else 14)
        heading = Field("Title", state?.getString("title") ?: stored("title", index), false)
        body = Field("Note", state?.getString("body") ?: stored("body", index), true)
        editor.row(heading, if (compact) 48 else 56)
        editor.gap(if (compact) 4 else 10)
        editor.addView(body, LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f))
        message = label("", 15, RED).apply {
            gravity = Gravity.CENTER
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }
        editor.row(message, if (compact) 24 else 32)
        footer = column(true)
        if (index != NEW) editor.row(footer, 48)
        editor.gap(if (compact) 4 else 12)
        screen(editor)
        confirm(state?.getBoolean("confirm") == true)
    }

    // A custom text surface keeps the Android keyboard, hardware keys and
    // cursor in sync. Android selection offsets count UTF-16 code units.
    private inner class Field(val hint: String, initial: String, val multiline: Boolean) : View(this@MainActivity) {
        var value = initial
        private var start = initial.length
        private var end = start
        private val inset = dp(15)
        private val ink = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize = dp(if (multiline) 17 else 20).toFloat()
            if (!multiline) typeface = Typeface.DEFAULT_BOLD
        }
        private var layout: StaticLayout? = null
        private var dx = 0f
        private var dy = 0f
        private var offset = 0f
        private var touchY = 0f
        private var touchOffset = 0f
        private var scrolling = false
        private var reveal = false

        init {
            contentDescription = hint
            isFocusableInTouchMode = true
            setOnFocusChangeListener { _, _ -> invalidate() }
            setOnClickListener { open() }
            setOnTouchListener { _, event ->
                if (event.actionMasked == MotionEvent.ACTION_DOWN) {
                    touchY = event.y
                    touchOffset = offset
                    scrolling = false
                } else if (multiline && event.actionMasked == MotionEvent.ACTION_MOVE && abs(touchY - event.y) > dp(5)) {
                    scrolling = true
                    offset = touchOffset + touchY - event.y
                    invalidate()
                } else if (event.actionMasked == MotionEvent.ACTION_UP && !scrolling) {
                    val lines = layout
                    if (lines != null && value.isNotEmpty()) {
                        val line = lines.getLineForVertical((event.y - dy).toInt())
                        val cursor = lines.getOffsetForHorizontal(line, event.x - dx)
                        select(cursor, cursor)
                    }
                    performClick()
                }
                true
            }
        }

        fun open() {
            if (confirming) confirm(false)
            if (requestFocus()) keyboard.showSoftInput(this, 0)
        }
        override fun onCheckIsTextEditor() = true

        override fun onDraw(canvas: Canvas) {
            val radius = dp(16).toFloat()
            ink.color = if (isFocused) INDIGO else LAVENDER
            canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, ink)
            val border = dp(2).toFloat()
            ink.color = -1
            canvas.drawRoundRect(border, border, width - border, height - border, radius, radius, ink)
            ink.color = if (value.isEmpty()) MUTED else INK
            val text = if (value.isEmpty()) hint else value
            val room = max(1, width - inset * 2)
            val lines = StaticLayout.Builder.obtain(text, 0, text.length, ink, if (multiline) room else dp(3000))
                .setIncludePad(false).build()
            layout = lines
            val row = lines.getLineForOffset(end)
            val x = lines.getPrimaryHorizontal(end)
            val top = lines.getLineTop(row).toFloat()
            val bottom = lines.getLineBottom(row).toFloat()
            dx = inset - if (isFocused) max(0f, x - room) else 0f
            if (reveal) {
                offset = min(top, max(offset, bottom + 2 * inset - height))
                reveal = false
            }
            offset = offset.coerceIn(0f, max(0, lines.height + 2 * inset - height).toFloat())
            dy = if (multiline) inset - offset else (height - lines.height) / 2f
            val save = canvas.save()
            canvas.clipRect(inset - dp(2), dp(4), width - inset + dp(2), height - dp(4))
            canvas.translate(dx, dy)
            if (isFocused && start != end) {
                val first = min(start, end)
                val last = max(start, end)
                val firstLine = lines.getLineForOffset(first)
                val lastLine = lines.getLineForOffset(last)
                ink.color = 0xffd8d5ff.toInt()
                for (i in firstLine..lastLine) {
                    val a = if (i == firstLine) lines.getPrimaryHorizontal(first) else lines.getLineLeft(i)
                    val b = if (i == lastLine) lines.getPrimaryHorizontal(last) else lines.getLineRight(i)
                    canvas.drawRect(min(a, b), lines.getLineTop(i).toFloat(), max(a, b), lines.getLineBottom(i).toFloat(), ink)
                }
                ink.color = INK
            }
            lines.draw(canvas)
            if (isFocused) {
                ink.color = INDIGO
                canvas.drawRect(x, top, x + border, bottom, ink)
            }
            canvas.restoreToCount(save)
        }

        private fun select(a: Int, b: Int): Boolean {
            if (min(a, b) < 0 || max(a, b) > value.length) return false
            start = a
            end = b
            reveal = true
            keyboard.updateSelection(this, a, b, -1, -1)
            invalidate()
            return true
        }

        private fun replace(text: String, position: Int = 1): Boolean {
            val left = min(start, end)
            val right = max(start, end)
            val limit = if (multiline) 1000 else 80
            val insert = if (multiline) text else text.replace('\n', ' ')
            val updated = value.substring(0, left) + insert + value.substring(right)
            if (updated.characters() > limit) {
                feedback("$hint is limited to $limit characters.")
                return false
            }
            value = updated
            val next = (left + position + if (position > 0) insert.length - 1 else 0).coerceIn(0, value.length)
            if (!confirming) feedback()
            return select(next, next)
        }

        override fun onKeyDown(code: Int, event: KeyEvent): Boolean {
            if (code == KeyEvent.KEYCODE_A && event.isCtrlPressed) return select(0, value.length)
            when (code) {
                KeyEvent.KEYCODE_DEL -> {
                    if (start == end && start > 0) start = Character.offsetByCodePoints(value, start, -1)
                    return replace("")
                }
                KeyEvent.KEYCODE_ENTER -> if (multiline) return replace("\n") else body.open()
                KeyEvent.KEYCODE_DPAD_LEFT -> if (end > 0) {
                    val next = Character.offsetByCodePoints(value, end, -1)
                    return select(next, next)
                }
                KeyEvent.KEYCODE_DPAD_RIGHT -> if (end < value.length) {
                    val next = Character.offsetByCodePoints(value, end, 1)
                    return select(next, next)
                }
                else -> {
                    val char = event.unicodeChar
                    if (char > 0) return replace(String(Character.toChars(char)))
                    return super.onKeyDown(code, event)
                }
            }
            return true
        }

        override fun onCreateInputConnection(info: EditorInfo): InputConnection {
            info.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
                if (multiline) InputType.TYPE_TEXT_FLAG_MULTI_LINE else 0
            info.imeOptions = if (multiline) EditorInfo.IME_ACTION_NONE else EditorInfo.IME_ACTION_NEXT
            info.hintText = hint
            info.initialSelStart = start
            info.initialSelEnd = end
            return object : BaseInputConnection(this, true) {
                private var composing = -1
                private var until = -1
                override fun getExtractedText(request: ExtractedTextRequest, flags: Int) = ExtractedText().apply {
                    text = value
                    partialStartOffset = -1
                    selectionStart = start
                    selectionEnd = end
                }
                override fun getTextBeforeCursor(n: Int, flags: Int) = value.substring(max(0, min(start, end) - n), min(start, end))
                override fun getTextAfterCursor(n: Int, flags: Int) = value.substring(max(start, end), min(value.length, max(start, end) + min(n, value.length)))
                override fun getSelectedText(flags: Int) = value.substring(min(start, end), max(start, end))
                override fun setSelection(a: Int, b: Int) = select(a, b)
                override fun setComposingRegion(a: Int, b: Int): Boolean {
                    composing = min(a, b).coerceIn(0, value.length)
                    until = max(a, b).coerceIn(0, value.length)
                    return true
                }
                override fun finishComposingText(): Boolean {
                    composing = -1
                    return true
                }
                override fun commitText(text: CharSequence, position: Int): Boolean {
                    if (composing >= 0) select(composing, until)
                    finishComposingText()
                    return replace(text.toString(), position)
                }
                override fun setComposingText(text: CharSequence, position: Int): Boolean {
                    val from = if (composing >= 0) composing else min(start, end)
                    return commitText(text, position) && setComposingRegion(from, from + text.length)
                }
                override fun deleteSurroundingText(before: Int, after: Int): Boolean {
                    finishComposingText()
                    val first = min(start, end)
                    val last = max(start, end)
                    val left = max(0, first - before)
                    val right = min(value.length, last + min(after, value.length))
                    value = value.substring(0, left) + value.substring(first, last) + value.substring(right)
                    if (!confirming) feedback()
                    return select(left, left + last - first)
                }
                override fun performEditorAction(action: Int): Boolean {
                    if (!multiline) body.open() else keyboard.hideSoftInputFromWindow(windowToken, 0)
                    return true
                }
            }
        }
    }
}

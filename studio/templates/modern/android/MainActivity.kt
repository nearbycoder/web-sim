package dev.websim.hello

import android.app.Activity
import android.os.Bundle
import android.view.Gravity
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(savedState: Bundle?) {
        super.onCreate(savedState)
        val title = TextView(this)
        title.text = "Hello"
        title.textSize = 32f
        title.gravity = Gravity.CENTER
        setContentView(title)
    }
}

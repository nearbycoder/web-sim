package example.touch;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** A touch pad consumes MotionEvents. A separate button uses Android's click recognizers. */
public final class Probe extends Activity implements View.OnTouchListener,
        View.OnClickListener, View.OnLongClickListener {
    private TextView state, arrow, direction, rawX, rawY, duration;
    private TextView tapCount, holdCount, swipeCount;
    private LinearLayout pad;
    private int taps, holds, swipes, startX, startY, threshold;
    private int ink, muted, accent;
    private boolean compact, dragged;

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void surface(View view, int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(radius));
        view.setBackground(background);
    }

    private LinearLayout stack(boolean vertical) {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(vertical ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        layout.setGravity(Gravity.CENTER);
        return layout;
    }

    private TextView label(String text, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER);
        view.setTextSize(size);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private TextView reading(LinearLayout row, String name, int color) {
        LinearLayout cell = stack(true);
        cell.addView(label(name, compact ? 12 : 14, muted, false), MATCH_PARENT, WRAP_CONTENT);
        TextView value = label("—", compact ? 20 : 24, color, true);
        cell.addView(value, MATCH_PARENT, WRAP_CONTENT);
        row.addView(cell, new LinearLayout.LayoutParams(0, MATCH_PARENT, 1));
        return value;
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved != null) {
            taps = saved.getInt("taps");
            holds = saved.getInt("holds");
            swipes = saved.getInt("swipes");
        }
        Configuration config = getResources().getConfiguration();
        boolean dark = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        compact = config.screenHeightDp < 460;
        boolean split = config.screenWidthDp >= 660 && config.screenWidthDp * 6 >= config.screenHeightDp * 5;
        threshold = dp(10);
        int paper = dark ? 0xff10191c : 0xfff3f7f8;
        int panel = dark ? 0xff1d2a2f : 0xffffffff;
        int mint = dark ? 0xff123f39 : 0xffc6f5e5;
        ink = dark ? 0xfff3f9fa : 0xff13262e;
        muted = dark ? 0xffb4c9d0 : 0xff496270;
        accent = dark ? 0xff80efcb : 0xff00634e;

        LinearLayout root = stack(true);
        root.setBackgroundColor(paper);
        int contentHeight = split ? 560 : (config.screenWidthDp >= 600 ? 1040 : 850);
        int inset = dp(Math.max(20, (config.screenWidthDp - (split ? 960 : 640)) / 2));
        int edge = dp(Math.max(compact ? 10 : 24, (config.screenHeightDp - contentHeight) / 2));
        root.setPadding(inset, edge, inset, edge);

        LinearLayout header = stack(false);
        TextView title = label("Touch Lab", compact ? 24 : 32, ink, true);
        title.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        header.addView(title, new LinearLayout.LayoutParams(0, MATCH_PARENT, 1));
        state = label("Ready", 14, accent, true);
        surface(state, mint, 18);
        header.addView(state, dp(104), dp(36));
        root.addView(header, MATCH_PARENT, dp(compact ? 38 : 50));
        int gap = dp(compact ? 10 : 18);
        root.addView(new View(this), MATCH_PARENT, gap);

        LinearLayout body = stack(!split);
        root.addView(body, new LinearLayout.LayoutParams(MATCH_PARENT, 0, 1));
        pad = stack(true);
        surface(pad, mint, 28);
        pad.setContentDescription("Gesture pad");
        pad.setOnClickListener(this);
        pad.setOnTouchListener(this);
        arrow = label("↔", compact ? 56 : 80, accent, true);
        direction = label("Swipe here", compact ? 19 : 23, accent, true);
        pad.addView(arrow, MATCH_PARENT, WRAP_CONTENT);
        pad.addView(direction, MATCH_PARENT, WRAP_CONTENT);
        body.addView(pad, new LinearLayout.LayoutParams(split ? 0 : MATCH_PARENT, split ? MATCH_PARENT : 0, 1));
        body.addView(new View(this), split ? gap : MATCH_PARENT, split ? MATCH_PARENT : gap);

        LinearLayout readings = stack(true);
        if (split) body.addView(readings, new LinearLayout.LayoutParams(0, MATCH_PARENT, 1));
        else body.addView(readings, MATCH_PARENT, WRAP_CONTENT);
        LinearLayout motion = stack(false);
        surface(motion, panel, 20);
        rawX = reading(motion, "Raw X", ink);
        rawY = reading(motion, "Raw Y", ink);
        duration = reading(motion, "Time (ms)", ink);
        readings.addView(motion, MATCH_PARENT, dp(compact ? 70 : 90));

        LinearLayout totals = stack(false);
        tapCount = reading(totals, "Taps", accent);
        holdCount = reading(totals, "Holds", accent);
        swipeCount = reading(totals, "Swipes", accent);
        readings.addView(totals, MATCH_PARENT, dp(compact ? 74 : 98));
        tapCount.setText(Integer.toString(taps));
        holdCount.setText(Integer.toString(holds));
        swipeCount.setText(Integer.toString(swipes));

        Button button = new Button(this);
        button.setText("Tap or hold");
        button.setAllCaps(false);
        button.setTextSize(18);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setTextColor(paper);
        surface(button, accent, 28);
        button.setOnClickListener(this);
        button.setOnLongClickListener(this);
        readings.addView(button, MATCH_PARENT, dp(56));
        setContentView(root);
    }

    private void gesture(String symbol, String name) {
        arrow.setText(symbol);
        direction.setText(name);
    }

    @Override public boolean onTouch(View view, MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_CANCEL) {
            gesture("↔", "Swipe here");
            state.setText("Canceled");
            return true;
        }
        int x = Math.round(event.getX()), y = Math.round(event.getY());
        rawX.setText(Integer.toString(Math.round(event.getRawX())));
        rawY.setText(Integer.toString(Math.round(event.getRawY())));
        duration.setText(Long.toString(event.getEventTime() - event.getDownTime()));
        if (action == MotionEvent.ACTION_DOWN) {
            startX = x;
            startY = y;
            dragged = false;
            state.setText("Tracking");
            gesture("•", "Touch down");
        } else if (action == MotionEvent.ACTION_MOVE || action == MotionEvent.ACTION_UP) {
            int dx = x - startX, dy = y - startY;
            if (Math.max(Math.abs(dx), Math.abs(dy)) >= threshold) {
                dragged = true;
                if (Math.abs(dx) > Math.abs(dy)) gesture(dx > 0 ? "→" : "←", dx > 0 ? "Right" : "Left");
                else gesture(dy > 0 ? "↓" : "↑", dy > 0 ? "Down" : "Up");
            }
            if (action == MotionEvent.ACTION_UP) {
                if (dragged) {
                    state.setText("Released");
                    swipeCount.setText(Integer.toString(++swipes));
                } else {
                    view.performClick();
                }
            }
        }
        return true;
    }

    @Override public void onClick(View view) {
        if (view == pad) gesture("•", "Tap");
        state.setText("Tapped");
        tapCount.setText(Integer.toString(++taps));
    }

    @Override public boolean onLongClick(View view) {
        state.setText("Held");
        holdCount.setText(Integer.toString(++holds));
        return true;
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt("taps", taps);
        out.putInt("holds", holds);
        out.putInt("swipes", swipes);
    }
}

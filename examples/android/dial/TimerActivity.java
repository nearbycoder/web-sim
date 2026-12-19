package example.dial;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** Plain Android application. The drag surface and animation live in classes.dex. */
public final class TimerActivity extends Activity implements View.OnClickListener {
    private static final long MINUTE = 60_000L;
    private int minutes;
    private long left, deadline;
    private int ink, subtle, ring, accent, paper;
    private float density;
    private Button action;
    private Dial dial;
    private TextView hint;

    private int dp(int n) { return Math.round(n * density); }

    private TextView label(String value, int size, int color, boolean bold) {
        TextView text = new TextView(this);
        text.setGravity(Gravity.CENTER);
        text.setText(value);
        text.setTextSize(size);
        text.setTextColor(color);
        if (bold) text.setTypeface(Typeface.DEFAULT_BOLD);
        return text;
    }

    private Button button(String name, int background, int foreground) {
        Button button = new Button(this);
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(background);
        shape.setCornerRadius(dp(30));
        button.setBackground(shape);
        button.setText(name);
        button.setTextColor(foreground);
        button.setTextSize(18);
        button.setAllCaps(false);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setOnClickListener(this);
        return button;
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        density = getResources().getDisplayMetrics().density;
        Configuration config = getResources().getConfiguration();
        boolean dark = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        boolean split = config.screenWidthDp > config.screenHeightDp;
        int margin = dp(Math.max(20, (config.screenWidthDp - (split ? 1000 : 620))/2));
        int inset = dp(config.screenHeightDp < 530 ? 14 : 34);
        paper = dark ? 0xff151917 : 0xfffaf9f5;
        ink = dark ? 0xfff5f5ec : 0xff1c2823;
        subtle = dark ? 0xffb9c2b9 : 0xff647168;
        ring = dark ? 0xff373e39 : 0xffe5e9e1;
        accent = dark ? 0xffff895f : 0xffdf552b;
        getWindow().setStatusBarColor(paper);
        getWindow().setNavigationBarColor(paper);

        minutes = getSharedPreferences("timer",MODE_PRIVATE).getInt("minutes",25);
        left = minutes * MINUTE;
        if (saved != null) {
            minutes = saved.getInt("minutes");
            left = saved.getLong("left");
            deadline = saved.getLong("deadline");
        }

        LinearLayout root = new LinearLayout(this);
        root.setBackgroundColor(paper);
        root.setOrientation(split ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        root.setPadding(margin,inset,margin,inset);
        root.setGravity(Gravity.CENTER);
        LinearLayout controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        controls.setGravity(Gravity.CENTER);
        LinearLayout title = split ? controls : root;
        title.addView(label("Focus timer",30,ink,true),MATCH_PARENT,dp(50));
        hint = label("",16,subtle,false);
        title.addView(hint,MATCH_PARENT,dp(36));

        dial = new Dial();
        if (split) {
            root.addView(dial,new LinearLayout.LayoutParams(0,MATCH_PARENT,1.15f));
            root.addView(new View(this),dp(20),MATCH_PARENT);
            root.addView(controls,new LinearLayout.LayoutParams(0,MATCH_PARENT,1));
            controls.addView(new View(this),MATCH_PARENT,dp(24));
        } else {
            root.addView(dial,new LinearLayout.LayoutParams(MATCH_PARENT,0,1));
            root.addView(controls,MATCH_PARENT,WRAP_CONTENT);
        }
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.addView(button("Reset",ring,ink),new LinearLayout.LayoutParams(0,MATCH_PARENT,1));
        row.addView(new View(this),dp(12),MATCH_PARENT);
        action = button("Start",ink,paper);
        row.addView(action,new LinearLayout.LayoutParams(0,MATCH_PARENT,1));
        controls.addView(row,MATCH_PARENT,dp(58));
        updateLabels();
        setContentView(root);
    }

    private void updateLabels() {
        action.setText(deadline != 0 ? "Pause" : left < minutes * MINUTE && left != 0 ? "Resume" : "Start");
        hint.setText(deadline != 0 ? "One task at a time" : left == 0 ? "Session complete" : "Drag the dial to set the time");
        dial.invalidate();
    }

    @Override public void onClick(View view) {
        if (view != action) {
            deadline = 0;
            left = minutes * MINUTE;
        } else if (deadline != 0) {
            left = Math.max(0L,deadline-SystemClock.elapsedRealtime());
            deadline = 0;
        } else {
            if (left == 0) left = minutes * MINUTE;
            deadline = SystemClock.elapsedRealtime() + left;
        }
        updateLabels();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt("minutes",minutes);
        out.putLong("left",left);
        out.putLong("deadline",deadline);
    }

    private final class Dial extends View implements View.OnTouchListener {
        private final Paint brush = new Paint(Paint.ANTI_ALIAS_FLAG);
        private int previous;

        Dial() {
            super(TimerActivity.this);
            setOnTouchListener(this);
            setContentDescription("Duration in minutes");
        }

        @Override public boolean onTouch(View view, MotionEvent event) {
            if (deadline != 0) return false;
            int phase = event.getActionMasked();
            if (phase == MotionEvent.ACTION_DOWN) previous = minutes;
            if (phase == MotionEvent.ACTION_CANCEL) minutes = previous;
            else {
                float x = event.getX() - getWidth()/2f;
                float y = event.getY() - getHeight()/2f;
                if (phase == MotionEvent.ACTION_DOWN && Math.hypot(x,y) < Math.min(getWidth(),getHeight())*0.28) return false;
                double angle = Math.atan2(x,-y);
                if (angle <= 0.0) angle += 2.0*Math.PI;
                minutes = Math.max(1,Math.min(60,(int)Math.round(angle*30.0/Math.PI)));
                if (phase == MotionEvent.ACTION_UP) {
                    getSharedPreferences("timer",MODE_PRIVATE).edit().putInt("minutes",minutes).apply();
                }
            }
            left = minutes * MINUTE;
            updateLabels();
            return true;
        }

        @Override protected void onDraw(Canvas c) {
            super.onDraw(c);
            if (deadline != 0) {
                left = Math.max(0L,deadline-SystemClock.elapsedRealtime());
                if (left == 0) { deadline = 0; updateLabels(); }
                else postInvalidateOnAnimation();
            }
            float r = Math.min(getWidth(),getHeight()) * 0.43f;
            float sweep = left * 360f / (60 * MINUTE);
            int mark = c.save();
            c.translate(getWidth()/2f,getHeight()/2f);
            brush.setStrokeCap(Paint.Cap.ROUND);
            brush.setStyle(Paint.Style.STROKE);
            brush.setStrokeWidth(r * 0.125f);
            brush.setColor(ring);
            c.drawCircle(0,0,r,brush);
            brush.setColor(accent);
            if (left != 0) c.drawArc(-r,-r,r,r,-90,sweep,false,brush);

            int ticks = c.save();
            for (int i=0;i<60;i++) {
                boolean major = i%5 == 0;
                brush.setColor(major ? ink : subtle);
                brush.setStrokeWidth(r * (major ? 0.017f : 0.007f));
                c.drawLine(0,-r*0.83f,0,-r*(major ? 0.76f : 0.80f),brush);
                c.rotate(6f);
            }
            c.restoreToCount(ticks);
            int handle = c.save();
            c.rotate(sweep);
            brush.setStyle(Paint.Style.FILL);
            brush.setColor(accent);
            c.drawCircle(0,-r,r*0.098f,brush);
            brush.setColor(0xffffffff);
            c.drawCircle(0,-r,r*0.06f,brush);
            c.restoreToCount(handle);

            int seconds = (int)((left+999L)/1000L);
            int whole = seconds/60;
            int part = seconds%60;
            String time = (whole<10 ? "0" : "") + whole + (part<10 ? ":0" : ":") + part;
            brush.setTextAlign(Paint.Align.CENTER);
            brush.setColor(ink);
            brush.setTypeface(Typeface.DEFAULT_BOLD);
            brush.setTextSize(r*0.43f);
            c.drawText(time,0,r*0.09f,brush);
            brush.setColor(subtle);
            brush.setTextSize(r*0.112f);
            c.drawText(deadline != 0 ? "IN FOCUS" : left == 0 ? "DONE" : left < minutes*MINUTE ? "PAUSED" : "MINUTES",0,r*0.33f,brush);
            c.restoreToCount(mark);
        }
    }
}

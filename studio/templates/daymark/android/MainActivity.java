package dev.websim.daymark;

import android.app.Activity;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowMetrics;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.time.LocalDate;
import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;

public final class MainActivity extends Activity implements View.OnClickListener {
    // Change the heading or rename a habit and run again.
    private static final String HEADLINE = "Daymark";
    private static final String[] HABITS = {"Drink water", "Take a walk", "Read a book", "Wind down"};
    private static final String[] GOALS = {"8 glasses", "20 minutes", "10 pages", "5 minutes"};

    private static final int PAPER = 0xfff7f6f0, INK = 0xff182b26, GREEN = 0xff135d4d;
    private static final int MINT = 0xffbdefcb, MUTED = 0xff546963, WHITE = 0xffffffff;
    private static final String[] WEEK = {"Monday", "Tuesday", "Wednesday", "Thursday",
                                          "Friday", "Saturday", "Sunday"};
    private static final String[] MONTH = {"Jan", "Feb", "Mar", "Apr", "May", "Jun",
                                          "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"};

    private final LocalDate[] days = new LocalDate[7];
    private final int[] marks = new int[7];
    private int selected = 6;
    private int undo;
    private SharedPreferences history;

    private final LinearLayout[] tiles = new LinearLayout[7], rows = new LinearLayout[4];
    private final TextView[] weekdays = new TextView[7], numbers = new TextView[7], checks = new TextView[4];
    private final View[] segments = new View[4];
    private TextView date, title, total, percent, reset;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        history = getSharedPreferences("daymark", MODE_PRIVATE);
        buildScreen();
        readWeek(LocalDate.now());
        if (state != null && state.getLong("today") == days[6].toEpochDay()) {
            selected = state.getInt("selected");
            undo = state.getInt("undo");
        }
        render();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putLong("today", days[6].toEpochDay());
        out.putInt("selected", selected);
        out.putInt("undo", undo);
    }

    @Override protected void onResume() {
        super.onResume();
        refreshDate();
    }

    private void readWeek(LocalDate today) {
        for (int i = 0; i < 7; i++) {
            days[i] = today.minusDays(6 - i);
            marks[i] = history.getInt("day-" + days[i].toEpochDay(), 0);
        }
        selected = 6;
        undo = 0;
    }

    // A screen left open overnight should never write a stale tap to a new date.
    private boolean refreshDate() {
        LocalDate now = LocalDate.now();
        if (now.toEpochDay() == days[6].toEpochDay()) return false;
        readWeek(now);
        render();
        return true;
    }

    @Override public void onClick(View sender) {
        if (refreshDate()) return;
        for (int i = 0; i < 7; i++) {
            if (tiles[i] == sender) {
                if (selected != i) undo = 0;
                selected = i;
                render();
                return;
            }
        }

        int mask = marks[selected];
        if (sender == reset) {
            marks[selected] = undo;
            undo = mask;
        } else {
            for (int i = 0; i < 4; i++) {
                if (rows[i] == sender) marks[selected] ^= 1 << i;
            }
            undo = 0;
        }
        history.edit().putInt("day-" + days[selected].toEpochDay(), marks[selected]).apply();
        render();
    }

    private String weekday(LocalDate day) {
        return WEEK[day.getDayOfWeek().ordinal()];
    }

    private String displayDate(LocalDate day) {
        return MONTH[day.getMonthValue() - 1] + " " + day.getDayOfMonth() + ", " + day.getYear();
    }

    private void render() {
        for (int i = 0; i < 7; i++) {
            boolean active = i == selected;
            String name = weekday(days[i]);
            weekdays[i].setText(name.substring(0, 1));
            weekdays[i].setTextColor(active ? MINT : MUTED);
            numbers[i].setText(Integer.toString(days[i].getDayOfMonth()));
            numbers[i].setTextColor(active ? WHITE : INK);
            background(tiles[i], active ? GREEN : marks[i] == 15 ? MINT : WHITE, 15);
            tiles[i].setContentDescription((i == 6 ? "Today, " : name + ", ") + displayDate(days[i])
                    + (active ? ", selected" : ""));
        }

        int count = 0;
        for (int i = 0; i < 4; i++) {
            boolean done = (marks[selected] & (1 << i)) != 0;
            if (done) count++;
            checks[i].setText(done ? "✓" : "");
            background(checks[i], done ? GREEN : 0xffe5ede7, 16);
            background(rows[i], done ? 0xffdef4e6 : WHITE, 18);
            rows[i].setContentDescription(HABITS[i] + ", " + GOALS[i] + (done ? ", complete" : ", incomplete"));
        }
        for (int i = 0; i < 4; i++) background(segments[i], i < count ? MINT : 0xff477f71, 4);
        date.setText(displayDate(days[selected]));
        title.setText(selected == 6 ? "Today" : weekday(days[selected]));
        total.setText(count + " of 4 complete");
        percent.setText((count * 25) + "%");
        reset.setText(undo != 0 ? "Undo reset" : "Reset day");
        reset.setVisibility(undo != 0 || count != 0 ? View.VISIBLE : View.INVISIBLE);
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void background(View view, int color, int radius) {
        GradientDrawable fill = new GradientDrawable();
        fill.setColor(color);
        fill.setCornerRadius(dp(radius));
        view.setBackground(fill);
    }

    private LinearLayout stack(int direction) {
        LinearLayout view = new LinearLayout(this);
        view.setOrientation(direction);
        view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    private TextView label(String text, int size, int color, boolean bold, int alignment) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextColor(color);
        view.setTextSize(size);
        view.setGravity(Gravity.CENTER_VERTICAL | alignment);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private void share(LinearLayout line, View child) {
        line.addView(child, new LinearLayout.LayoutParams(0, MATCH_PARENT, 1));
    }

    private void gap(LinearLayout column, int height) {
        column.addView(new View(this), MATCH_PARENT, dp(height));
    }

    private void buildScreen() {
        Configuration config = getResources().getConfiguration();
        int width = config.screenWidthDp, height = config.screenHeightDp;
        int side = 0, top = 0, bottom = 0;
        // Edge-to-edge windows include the bars and camera cutout in their size.
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowMetrics window = getWindowManager().getCurrentWindowMetrics();
            Insets bars = window.getWindowInsets().getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            // Balance both margins when a camera cutout sits on just one side.
            side = Math.max(bars.left, bars.right);
            top = bars.top;
            bottom = bars.bottom;
            float density = getResources().getDisplayMetrics().density;
            width = Math.round((window.getBounds().width() - 2 * side) / density);
            height = Math.round((window.getBounds().height() - top - bottom) / density);
        }
        boolean split = width >= 560 && (height < 540 || width >= 800 && width > height);
        boolean small = !split && height < 675;
        boolean tiny = split ? height < 355 : height < 570;

        LinearLayout root = stack(split ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        root.setBackgroundColor(PAPER);
        int inset = side + dp(Math.max(20, (width - (split ? 884 : 444)) / 2));
        if (split) inset = Math.max(inset, dp(44));
        root.setPadding(inset, top, inset, bottom);

        LinearLayout overview = root, list = root;
        if (split) {
            overview = stack(LinearLayout.VERTICAL);
            list = stack(LinearLayout.VERTICAL);
            share(root, overview);
            root.addView(new View(this), dp(24), MATCH_PARENT);
            share(root, list);
        }

        LinearLayout heading = stack(LinearLayout.HORIZONTAL);
        share(heading, label(HEADLINE, tiny || small ? 27 : 32, INK, true, Gravity.LEFT));
        date = label("", 14, MUTED, false, Gravity.RIGHT);
        heading.addView(date, dp(112), MATCH_PARENT);
        overview.addView(heading, MATCH_PARENT, dp(tiny ? 36 : 46));
        gap(overview, tiny ? 8 : small ? 12 : 20);

        LinearLayout week = stack(LinearLayout.HORIZONTAL);
        for (int i = 0; i < 7; i++) {
            if (i != 0) week.addView(new View(this), dp(5), MATCH_PARENT);
            tiles[i] = stack(LinearLayout.VERTICAL);
            tiles[i].setOnClickListener(this);
            weekdays[i] = label("", 12, MUTED, true, Gravity.CENTER);
            numbers[i] = label("", 16, INK, true, Gravity.CENTER);
            tiles[i].addView(weekdays[i], MATCH_PARENT, dp(18));
            tiles[i].addView(numbers[i], MATCH_PARENT, dp(22));
            share(week, tiles[i]);
        }
        overview.addView(week, MATCH_PARENT, dp(tiny ? 46 : small ? 54 : 64));
        gap(overview, tiny ? 8 : small ? 14 : 20);

        LinearLayout panel = stack(LinearLayout.VERTICAL);
        background(panel, GREEN, 22);
        int pad = dp(tiny ? 14 : 20);
        panel.setPadding(pad, 0, pad, 0);
        LinearLayout summary = stack(LinearLayout.HORIZONTAL);
        LinearLayout copy = stack(LinearLayout.VERTICAL);
        title = label("", tiny ? 21 : 24, WHITE, true, Gravity.LEFT);
        total = label("", 15, MINT, false, Gravity.LEFT);
        copy.addView(title, MATCH_PARENT, dp(tiny ? 26 : 32));
        copy.addView(total, MATCH_PARENT, dp(22));
        share(summary, copy);
        percent = label("", tiny || width < 350 ? 30 : 36, MINT, true, Gravity.RIGHT);
        summary.addView(percent, dp(tiny || width < 350 ? 84 : 104), MATCH_PARENT);
        panel.addView(summary, MATCH_PARENT, dp(tiny ? 48 : 54));
        gap(panel, tiny ? 8 : 16);
        LinearLayout meter = stack(LinearLayout.HORIZONTAL);
        for (int i = 0; i < 4; i++) {
            if (i != 0) meter.addView(new View(this), dp(5), MATCH_PARENT);
            segments[i] = new View(this);
            share(meter, segments[i]);
        }
        panel.addView(meter, MATCH_PARENT, dp(7));
        overview.addView(panel, MATCH_PARENT, dp(tiny ? 88 : small ? 104 : 126));
        if (!split) gap(overview, tiny ? 4 : small ? 8 : 16);

        LinearLayout section = stack(LinearLayout.HORIZONTAL);
        share(section, label("Habits", 20, INK, true, Gravity.LEFT));
        reset = label("Reset day", 15, GREEN, true, Gravity.RIGHT);
        reset.setOnClickListener(this);
        section.addView(reset, dp(108), MATCH_PARENT);
        list.addView(section, MATCH_PARENT, dp(44));
        int rowHeight = split ? Math.max(44, Math.min(76, (height - 92) / 4))
                : tiny ? 52 : small ? 62 : height > 745 ? 80 : 70;
        for (int i = 0; i < 4; i++) {
            gap(list, tiny ? 5 : small ? 8 : 10);
            rows[i] = stack(LinearLayout.HORIZONTAL);
            rows[i].setOnClickListener(this);
            rows[i].setPadding(dp(18), 0, dp(16), 0);
            LinearLayout text = stack(LinearLayout.VERTICAL);
            text.addView(label(HABITS[i], 17, INK, true, Gravity.LEFT), MATCH_PARENT, dp(23));
            text.addView(label(GOALS[i], 14, MUTED, false, Gravity.LEFT), MATCH_PARENT, dp(19));
            share(rows[i], text);
            checks[i] = label("", 17, WHITE, true, Gravity.CENTER);
            rows[i].addView(checks[i], dp(30), dp(30));
            list.addView(rows[i], MATCH_PARENT, dp(rowHeight));
        }
        setContentView(root);
    }
}

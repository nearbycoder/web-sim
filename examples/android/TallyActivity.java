package example.tally;

import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

public final class TallyActivity extends Activity implements View.OnClickListener {
    private TextView count, caption;
    private Button add;
    private int total;

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private TextView label(LinearLayout parent, String text, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setGravity(Gravity.CENTER);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        parent.addView(view, MATCH_PARENT, WRAP_CONTENT);
        return view;
    }

    private Button button(LinearLayout parent, String title, int ink, int fill) {
        Button view = new Button(this);
        view.setText(title);
        view.setTextColor(ink);
        view.setAllCaps(false);
        view.setTextSize(17);
        view.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable background = new GradientDrawable();
        background.setColor(fill);
        background.setCornerRadius(dp(28));
        view.setBackground(background);
        view.setOnClickListener(this);
        parent.addView(view, MATCH_PARENT, dp(56));
        return view;
    }

    private void space(LinearLayout parent, float weight) {
        parent.addView(new View(this), new LinearLayout.LayoutParams(MATCH_PARENT, 0, weight));
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        total = saved == null
                ? getSharedPreferences("counter", MODE_PRIVATE).getInt("total", 0)
                : saved.getInt("total");

        Configuration config = getResources().getConfiguration();
        boolean dark = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        boolean compact = config.screenHeightDp < 440;
        int paper = dark ? 0xff101815 : 0xfff5faf7;
        int ink = dark ? 0xffecf7f1 : 0xff162923;
        int secondary = dark ? 0xffadc6bb : 0xff52665e;
        int accent = dark ? 0xff8ce6c5 : 0xff00694e;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(paper);
        int inset = dp(Math.max(24, (config.screenWidthDp - 360) / 2));
        int edge = dp(compact ? 4 : 24);
        root.setPadding(inset, edge, inset, edge);

        label(root, "Tally", compact ? 22 : 28, ink, true);
        space(root, 1);
        count = label(root, "", compact ? 64 : 104, accent, true);
        caption = label(root, "", 17, secondary, false);
        space(root, 1.5f);
        add = button(root, "＋ Add one", paper, accent);
        button(root, "Reset", secondary, paper);
        setContentView(root);
        update();
    }

    private void update() {
        count.setText(Integer.toString(total));
        caption.setText(total == 1 ? "Tap recorded" : "Taps recorded");
    }

    @Override public void onClick(View sender) {
        total = sender == add ? total + 1 : 0;
        getSharedPreferences("counter", MODE_PRIVATE).edit().putInt("total", total).apply();
        update();
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        out.putInt("total", total);
    }
}

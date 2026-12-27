package dev.websim.hello;

import android.app.Activity;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.TextView;

public class MainActivity extends Activity {
    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        TextView title = new TextView(this);
        title.setText("Hello");
        title.setTextSize(32);
        title.setGravity(Gravity.CENTER);
        setContentView(title);
    }
}

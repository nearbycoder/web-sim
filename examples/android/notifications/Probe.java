package example.notices;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;

import static android.Manifest.permission.CAMERA;
import static android.Manifest.permission.POST_NOTIFICATIONS;

// An SDK-only Activity for exercising notification delivery in Web Sim.
public final class Probe extends Activity implements View.OnClickListener {
    NotificationManager manager;
    Button button;
    int step;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(
                "events", "Events", NotificationManager.IMPORTANCE_HIGH));
        manager.createNotificationChannel(new NotificationChannel(
                "quiet", "Muted", NotificationManager.IMPORTANCE_NONE));

        button = new Button(this);
        button.setAllCaps(false);
        button.setOnClickListener(this);
        button.setText(manager.areNotificationsEnabled() ? "Post alert" : "Enable alerts");
        setContentView(button);
    }

    private void post(String label) {
        Notification.Builder builder = new Notification.Builder(this, "events")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(label)
                .setContentText("Local message 🪐")
                .setAutoCancel(true)
                .setOngoing(true)
                .setOngoing(false)
                .setOnlyAlertOnce(true);
        Notification notice = builder.build();
        // The published snapshot must retain its original title.
        builder.setContentTitle("Changed after build");
        if ("events".equals(notice.getChannelId())) manager.notify("item", -7, notice);
    }

    @Override public void onClick(View v) {
        if (checkSelfPermission(POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            // CAMERA is deliberately absent from the manifest. The simulator
            // must return a denial in the second slot without a camera prompt.
            String[] query = {POST_NOTIFICATIONS, CAMERA};
            requestPermissions(query, 37);
            query[0] = CAMERA;
            button.setText("Waiting");
        } else if (step == 0) {
            post("New alert");
            button.setText("Alert posted");
            step = 1;
        } else if (step == 1) {
            post("Updated alert");
            button.setText("Alert updated");
            step = 2;
        } else if (step == 2) {
            manager.cancel("item", -7);
            button.setText("Alert removed");
            step = 3;
        } else if (step == 3) {
            // Simulator checks. A missing icon, missing channel and muted
            // channel must all leave the inbox unchanged.
            Notification.Builder b = new Notification.Builder(this, "events")
                    .setContentText("Background");
            manager.notify(40, b.build());
            b.setSmallIcon(android.R.drawable.ic_dialog_info);
            manager.notify(41, b.setChannelId("missing").build());
            manager.notify(42, b.setChannelId("quiet").build());

            // Android distinguishes no tag from an empty tag for the same ID.
            Notification n = b.setChannelId("events").setOngoing(true).build();
            manager.notify(-7, n);
            manager.notify("", -7, n);
            button.setText("Ongoing alerts");
            step = 4;
        } else if (step == 4) {
            manager.cancel(-7);
            button.setText("One remaining");
            step = 5;
        } else {
            manager.cancelAll();
            button.setText("All removed");
            step = 0;
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        super.onRequestPermissionsResult(code, names, results);
        int status = checkSelfPermission(POST_NOTIFICATIONS);
        if (code != 37 || names.length != 2 || results.length != 2
                || !POST_NOTIFICATIONS.equals(names[0]) || !CAMERA.equals(names[1])
                || results[0] != status || results[1] != PackageManager.PERMISSION_DENIED
                || checkCallingOrSelfPermission(POST_NOTIFICATIONS) != status
                || getPackageManager().checkPermission(POST_NOTIFICATIONS, getPackageName()) != status
                || getPackageManager().checkPermission(POST_NOTIFICATIONS, "another.package") != -1
                || manager.areNotificationsEnabled() != (status == PackageManager.PERMISSION_GRANTED)) {
            button.setText("Incorrect result");
            return;
        }
        // Also try after a denial to verify that no notification is delivered.
        post("New alert");
        if (status == PackageManager.PERMISSION_GRANTED) {
            button.setText("Alert posted");
            step = 1;
        } else {
            button.setText(shouldShowRequestPermissionRationale(POST_NOTIFICATIONS)
                    ? "Permission denied" : "Unavailable");
        }
    }
}

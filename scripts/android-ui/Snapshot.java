package local.moki.snapshot;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Bundle;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.DataOutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

// Read-only, one client, disposable emulator. No network or app permissions.
public final class Snapshot extends Instrumentation {
    private String name;

    @Override public void onCreate(Bundle args) {
        name = args.getString("name");
        start();
    }

    private static String text(CharSequence s) {
        return s == null ? "" : s.toString();
    }

    private static void collect(AccessibilityNodeInfo node, JSONArray rows) throws Exception {
        if (node == null || !node.isVisibleToUser()) return;
        Rect r = new Rect();
        node.getBoundsInScreen(r);
        rows.put(new JSONObject()
            .put("text", text(node.getText()))
            .put("content-desc", text(node.getContentDescription()))
            .put("class", text(node.getClassName()))
            .put("resource-id", text(node.getViewIdResourceName()))
            .put("enabled", Boolean.toString(node.isEnabled()))
            .put("clickable", Boolean.toString(node.isClickable()))
            .put("bounds", r.toShortString()));
        for (int i = 0; i < node.getChildCount(); i++) collect(node.getChild(i), rows);
    }

    @Override public void onStart() {
        UiAutomation ui = getUiAutomation();
        AccessibilityServiceInfo info = ui.getServiceInfo();
        info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        ui.setServiceInfo(info);
        try (LocalServerSocket server = new LocalServerSocket(name);
             LocalSocket client = server.accept()) {
            DataOutputStream out = new DataOutputStream(client.getOutputStream());
            while (client.getInputStream().read() == 1) {
                JSONArray rows = new JSONArray();
                ui.clearCache(); // Each tap needs two independent WebView layouts.
                collect(ui.getRootInActiveWindow(), rows);
                byte[] data = rows.toString().getBytes(StandardCharsets.UTF_8);
                out.writeInt(data.length);
                out.write(data);
                out.flush();
            }
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        finish(0, new Bundle());
    }
}

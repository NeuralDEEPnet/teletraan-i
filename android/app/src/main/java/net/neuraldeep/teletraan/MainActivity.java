package net.neuraldeep.teletraan;

import android.app.Activity;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import com.google.zxing.integration.android.IntentIntegrator;
import com.google.zxing.integration.android.IntentResult;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * One screen. What it shows is a page that comes with the app; it never loads anything from elsewhere. The page asks
 * this class to talk with the computer, and never gets to see what lets the phone in.
 */
public class MainActivity extends Activity {
    private WebView page;
    private Secrets secrets;
    private volatile Computer computer;
    /** One thread for looking, and one for doing, so that Stop never waits behind a slow look. */
    private final ExecutorService looking = Executors.newSingleThreadExecutor();
    private final ExecutorService doing = Executors.newCachedThreadPool();

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        secrets = new Secrets(this);
        String kept = secrets.read();
        if (kept != null) {
            try {
                computer = new Computer(kept);
            } catch (Exception e) {
                secrets.forget();
            }
        }

        page = new WebView(this);
        page.getSettings().setJavaScriptEnabled(true);
        page.getSettings().setAllowContentAccess(false);
        page.getSettings().setBlockNetworkLoads(true);
        page.addJavascriptInterface(new Bridge(), "Native");
        page.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
        });
        // Another app that draws over this one can't have a press on "Approve" go through.
        page.setFilterTouchesWhenObscured(true);

        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(0xffcc6c1c);
        frame.addView(page);
        // Newer versions of Android draw under the bars and the keyboard.
        if (Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets space = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                view.setPadding(space.left, space.top, space.right, space.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        page.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        page.onResume();
    }

    @Override
    protected void onPause() {
        page.onPause();
        super.onPause();
    }

    @Override
    public void onBackPressed() {
        page.evaluateJavascript("window.back && window.back()", value -> {
            if (!"true".equals(value)) super.onBackPressed();
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        IntentResult scanned = IntentIntegrator.parseActivityResult(request, result, data);
        if (scanned == null) super.onActivityResult(request, result, data);
        else if (scanned.getContents() != null) pair(scanned.getContents());
    }

    private void tell(String script) {
        runOnUiThread(() -> page.evaluateJavascript(script, null));
    }

    private void pair(String code) {
        doing.execute(() -> {
            try {
                Computer paired = Computer.pair(code, Build.MANUFACTURER + " " + Build.MODEL);
                secrets.keep(paired.text());
                computer = paired;
                tell("window.paired()");
            } catch (Exception e) {
                tell("window.notPaired(" + JSONObject.quote(words(e)) + ")");
            }
        });
    }

    private static String words(Exception e) {
        if (e instanceof javax.net.ssl.SSLException) return "That computer is not the one that you paired. Pair again.";
        if (e instanceof java.net.ConnectException || e instanceof java.net.SocketTimeoutException || e instanceof java.net.NoRouteToHostException) {
            return "Can't reach your computer. Is Teletraan I open there, and are both on the same network?";
        }
        return e.getMessage() == null ? e.toString() : e.getMessage();
    }

    /** All that the page can ask for. */
    private final class Bridge {
        @JavascriptInterface
        public String computer() {
            Computer now = computer;
            return now == null ? "" : now.name();
        }

        @JavascriptInterface
        public void scan() {
            runOnUiThread(() -> new IntentIntegrator(MainActivity.this)
                .setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                .setPrompt("Point at the code on your computer")
                .setBeepEnabled(false)
                .setOrientationLocked(false)
                .initiateScan());
        }

        @JavascriptInterface
        public void pairWith(String code) {
            pair(code);
        }

        @JavascriptInterface
        public void unpair() {
            computer = null;
            secrets.forget();
        }

        @JavascriptInterface
        public void call(int id, String name, String body) {
            if (!name.matches("state|changes|diff|answer|say|stop|stopEverything")) return;
            (name.equals("state") ? looking : doing).execute(() -> {
                Computer now = computer;
                int status = 0;
                String answer;
                try {
                    if (now == null) return;
                    Link.Answer got = now.call(name, body);
                    status = got.status;
                    answer = got.body;
                } catch (Exception e) {
                    answer = "{\"problem\":" + JSONObject.quote(words(e)) + "}";
                }
                tell("window.answered(" + id + "," + status + "," + JSONObject.quote(answer) + ")");
            });
        }
    }
}

package app.stringnote.desktop

import android.graphics.Color
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // App defaults to light theme; JS syncs dark theme via PracticePlugin.setSystemBars.
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      private var queryPending = false

      override fun handleOnBackPressed() {
        val ime = WindowInsetsCompat.Type.ime()
        if (ViewCompat.getRootWindowInsets(webView)?.isVisible(ime) == true) {
          WindowCompat.getInsetsController(window, webView).hide(ime)
          return
        }
        if (queryPending) return
        queryPending = true
        webView.evaluateJavascript(androidBackScript) { handled ->
          queryPending = false
          if (handled != "true" && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            // Let Android handle Back normally when the workbench has no modal or menu.
            isEnabled = false
            try {
              onBackPressedDispatcher.onBackPressed()
            } finally {
              isEnabled = true
            }
          }
        }
      }
    })
  }
}

private val androidBackScript = """
  (() => {
    const focused = document.activeElement;
    const modal = focused?.closest("dialog:modal")
      ?? Array.from(document.querySelectorAll("dialog:modal")).at(-1);
    const menus = '[role=menu][data-state=open], [role=listbox][data-state=open]';
    const menu = focused?.closest(menus) ?? (modal ?? document).querySelector(menus);
    if (menu) {
      const target = menu.contains(focused) ? focused : menu;
      target.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape", code: "Escape", bubbles: true, cancelable: true, composed: true
      }));
      return true;
    }
    if (modal) {
      if (typeof modal.requestClose === "function") modal.requestClose();
      else if (modal.dispatchEvent(new Event("cancel", { cancelable: true }))) modal.close();
      return true;
    }
    return false;
  })()
""".trimIndent()

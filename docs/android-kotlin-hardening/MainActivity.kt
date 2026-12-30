package com.vyajhishob.app

import android.os.Bundle
import android.view.WindowManager
import androidx.activity.OnBackPressedCallback
import com.getcapacitor.BridgeActivity

/**
 * Vyaj Hishob Vahi — Hardened Android Kotlin MainActivity (Stage 7)
 * 1. FLAG_SECURE: Blocks unauthorized screenshots & screen recording on financial ledger screens.
 * 2. OnBackPressedCallback: Routes hardware/gesture back press into WebView history before exiting.
 */
class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        // Prevent screenshots & recent-apps thumbnail leaks of sensitive financial ledgers
        window.setFlags(
            WindowManager.LayoutParams.FLAG_SECURE,
            WindowManager.LayoutParams.FLAG_SECURE
        )

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView != null && webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }
}

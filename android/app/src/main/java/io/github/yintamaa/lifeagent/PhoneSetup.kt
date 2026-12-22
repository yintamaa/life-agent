package io.github.yintamaa.lifeagent

import android.app.Activity
import android.content.Intent
import com.google.zxing.integration.android.IntentIntegrator

internal val updateLabel = "检查更新 · " + BuildConfig.VERSION_NAME

internal fun Activity.checkUpdates(dark: Boolean) {
    startActivity(Intent(this, UpdateActivity::class.java).putExtra(EXTRA_DARK, dark))
}

internal fun Activity.scanHub() {
    IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
        .setPrompt("扫描电脑「设备配对」里的二维码").setBeepEnabled(false).setOrientationLocked(false)
        .setCaptureActivity(PhoneScanner::class.java).initiateScan()
}

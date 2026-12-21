package io.github.yintamaa.lifeagent

import android.app.Activity
import android.content.res.Configuration

// Pass only the current appearance to native screens. Notification launches
// have no workbench, so use the device's own setting.
internal const val EXTRA_DARK = "workbench_dark"
internal fun Activity.usePhoneTheme(): Boolean {
    val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    val dark = intent.getBooleanExtra(EXTRA_DARK, night == Configuration.UI_MODE_NIGHT_YES)
    if (dark) setTheme(R.style.PhoneNight)
    return dark
}

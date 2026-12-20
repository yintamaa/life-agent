package io.github.yintamaa.lifeagent

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Hub address, permissions and live status. Built in code to keep the app dependency-free. */
class SettingsActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var root: LinearLayout
    private lateinit var deviceName: EditText
    private lateinit var backfill: EditText
    private lateinit var status: TextView
    private lateinit var smsState: TextView
    private lateinit var notifyState: TextView
    private lateinit var keepState: TextView
    private val ui = Handler(Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            refresh()
            ui.postDelayed(this, 2000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        actionBar?.setDisplayHomeAsUpEnabled(prefs.configured)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), dp(32))
        }
        setContentView(ScrollView(this).apply { addView(root) })

        section("工作台")
        val hub = prefs.hub
        hint(hub.name.ifBlank { "已保存的工作台" })
        if (hub.pin.isNotEmpty()) {
            val id = io.github.yintamaa.lifeagent.mobile.Invite.digest(hub.token.toByteArray()).take(10)
            hint("配对标识 $id · 在电脑的设备配对页可管理或撤销此手机")
        }
        button("重新配对") { startActivity(Intent(this, WelcomeActivity::class.java)) }
        button("检查更新 · " + BuildConfig.VERSION_NAME) { checkUpdates() }
        deviceName = field("设备名", prefs.deviceName, InputType.TYPE_CLASS_TEXT)
        button("保存设备名") {
            prefs.deviceName = deviceName.text.toString().ifBlank { Build.MODEL ?: "android" }
            deviceName.setText(prefs.deviceName)
            Toast.makeText(this, "设备名已保存", Toast.LENGTH_SHORT).show()
        }
        status = text("")

        section("短信")
        smsState = text("")
        toggle("采集短信（收件箱和已发送）", prefs.smsEnabled) {
            prefs.smsEnabled = it
            if (it) HubService.start(this, HubService.ACTION_SCAN)
        }
        hint("只有开启采集并授予读取权限后，短信才会上传到当前工作台。")
        button("授权读取短信和联系人") {
            requestPermissions(arrayOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS,
                Manifest.permission.READ_CONTACTS), REQ_SMS)
        }
        backfill = field("首次补采最近多少天的短信", prefs.smsBackfillDays.toString(), InputType.TYPE_CLASS_NUMBER)
        button("立即扫描短信") { scanNow() }
        hint("工作台默认过滤常见验证码。小米/红米手机还需在本 App 的权限里允许「通知类短信」，否则读不到银行和快递短信。")

        section("其他 App 的通知")
        notifyState = text("")
        toggle("采集所选 App 的通知", prefs.notifyEnabled) { prefs.notifyEnabled = it }
        button("打开「通知使用权」") { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        button("选择采集哪些 App") { startActivity(Intent(this, AppPickerActivity::class.java)) }
        hint("默认只选部分支付、银行、快递和出行类 App。开启后，所选应用的通知标题和正文会保存到已连接的工作台。")

        section("保持在线")
        keepState = text("")
        hint("审批和任务提醒通过与 hub 的长连接送达，不依赖 Google 推送。国产系统会清理后台，以下三项都要打开。")
        button("允许显示通知") {
            if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
            else openAppDetails()
        }
        button("关闭电池优化") { requestIgnoreBattery() }
        button("打开自启动 / 后台运行设置") { openAutostart() }
        button("发送测试通知") { testPush() }
    }

    override fun onResume() {
        super.onResume()
        ui.post(tick)
    }

    override fun onPause() {
        super.onPause()
        ui.removeCallbacks(tick)
    }

    override fun onNavigateUp(): Boolean {
        finish()
        return true
    }

    private fun scanNow() {
        backfill.text.toString().toIntOrNull()?.let { prefs.smsBackfillDays = it }
        Thread {
            val n = SmsScanner.scan(this)
            Uploader.kick(this)
            runOnUiThread { Toast.makeText(this, "新加入上传队列 $n 条短信", Toast.LENGTH_SHORT).show() }
        }.start()
    }

    private fun testPush() {
        Thread {
            val msg = try {
                val r = HubClient.from(prefs).postJson("/api/push/test", "{}")
                if (r.ok) {
                    // "stream" counts every device on the hub, not just this phone.
                    val stream = JSONObject(r.body).optInt("stream")
                    if (!Status.streamConnected) "本机长连接未连上，收不到这条通知"
                    else "已发出（hub 上 $stream 台设备在线），本机稍后应弹出通知"
                } else HubClient.errorText(r)
            } catch (e: Exception) {
                e.message ?: e.javaClass.simpleName
            }
            runOnUiThread { Toast.makeText(this, msg, Toast.LENGTH_LONG).show() }
        }.start()
    }

    private fun refresh() {
        val fmt = SimpleDateFormat("MM-dd HH:mm:ss", Locale.getDefault())
        val pending = try { Outbox.get(this).count() } catch (e: Exception) { -1 }
        status.text = buildString {
            append("长连接：").append(if (Status.streamConnected) "已连接" else "未连接")
            if (!Status.streamConnected && Status.streamError.isNotEmpty()) append("（").append(Status.streamError).append("）")
            append("\n待上传：").append(pending).append(" 条")
            if (Status.lastUploadAt > 0) append("；最近上传 ").append(fmt.format(Date(Status.lastUploadAt)))
            if (Status.lastUploadError.isNotEmpty()) append("\n上传出错：").append(Status.lastUploadError)
        }
        smsState.text = "读短信权限：" + granted(Manifest.permission.READ_SMS) +
            "；联系人：" + granted(Manifest.permission.READ_CONTACTS)
        val apps = prefs.notificationSelection(prefs.hub).size
        notifyState.text = "通知使用权：" + (if (listenerGranted()) "已授权" else "未授权") + "；已选 $apps 个 App"
        val pm = getSystemService(PowerManager::class.java)
        val notifOk = getSystemService(NotificationManager::class.java).areNotificationsEnabled()
        keepState.text = "显示通知：" + (if (notifOk) "已允许" else "未允许") +
            "；电池优化：" + (if (pm.isIgnoringBatteryOptimizations(packageName)) "已关闭" else "未关闭")
    }

    private fun granted(p: String) =
        if (checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) "已授权" else "未授权"

    private fun listenerGranted(): Boolean {
        val cn = ComponentName(this, NotifyListener::class.java)
        return if (Build.VERSION.SDK_INT >= 27) {
            getSystemService(NotificationManager::class.java).isNotificationListenerAccessGranted(cn)
        } else {
            Settings.Secure.getString(contentResolver, "enabled_notification_listeners")?.contains(cn.flattenToString()) == true
        }
    }

    @Suppress("BatteryLife") // the whole point: stay connected without FCM
    private fun requestIgnoreBattery() {
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    /** Vendor screens for auto-start / background running; falls back to the app's details page. */
    private fun openAutostart() {
        val candidates = listOf(
            "com.miui.securitycenter" to "com.miui.permcenter.autostart.AutoStartManagementActivity",
            "com.huawei.systemmanager" to "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
            "com.huawei.systemmanager" to "com.huawei.systemmanager.optimize.process.ProtectActivity",
            "com.hihonor.systemmanager" to "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity",
            "com.coloros.safecenter" to "com.coloros.safecenter.permission.startup.StartupAppListActivity",
            "com.coloros.safecenter" to "com.coloros.safecenter.startupapp.StartupAppListActivity",
            "com.oplus.safecenter" to "com.oplus.safecenter.permission.startup.StartupAppListActivity",
            "com.vivo.permissionmanager" to "com.vivo.permissionmanager.activity.BgStartUpManagerActivity",
            "com.iqoo.secure" to "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager",
        )
        for ((pkg, cls) in candidates) {
            try {
                startActivity(Intent().setComponent(ComponentName(pkg, cls)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                return
            } catch (e: Exception) {
                // not this vendor
            }
        }
        openAppDetails()
        Toast.makeText(this, "找不到自启动设置，请在应用详情里允许后台运行", Toast.LENGTH_LONG).show()
    }

    private fun openAppDetails() {
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_SMS && checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
            HubService.start(this, HubService.ACTION_SCAN)
        }
        refresh()
    }

    // ---- tiny view helpers ----

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun section(title: String) {
        root.addView(TextView(this).apply {
            text = title
            textSize = 18f
            setPadding(0, dp(20), 0, dp(4))
        })
    }

    private fun text(s: String) = TextView(this).apply {
        text = s
        textSize = 14f
        setPadding(0, dp(4), 0, dp(4))
        root.addView(this)
    }

    private fun hint(s: String) = TextView(this).apply {
        text = s
        textSize = 13f
        alpha = 0.7f
        setPadding(0, dp(2), 0, dp(6))
        root.addView(this)
    }

    private fun field(label: String, value: String, type: Int): EditText {
        hint(label)
        return EditText(this).apply {
            setText(value)
            setSingleLine()
            inputType = if (type == InputType.TYPE_TEXT_VARIATION_URI || type == InputType.TYPE_TEXT_VARIATION_PASSWORD)
                InputType.TYPE_CLASS_TEXT or type else type
            root.addView(this)
        }
    }

    private fun button(label: String, onClick: () -> Unit) {
        root.addView(Button(this).apply {
            text = label
            isAllCaps = false
            setOnClickListener { onClick() }
        }, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    }

    private fun toggle(label: String, on: Boolean, onChange: (Boolean) -> Unit) {
        root.addView(Switch(this).apply {
            text = label
            isChecked = on
            textSize = 15f
            setPadding(0, dp(8), 0, dp(8))
            setOnCheckedChangeListener { _, v -> onChange(v) }
        })
    }

    companion object {
        private const val REQ_SMS = 1
        private const val REQ_NOTIFY = 2
    }
}

class PhoneScanner : com.journeyapps.barcodescanner.CaptureActivity()

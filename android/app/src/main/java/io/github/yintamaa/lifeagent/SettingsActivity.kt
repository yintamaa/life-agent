package io.github.yintamaa.lifeagent

import com.google.zxing.integration.android.IntentIntegrator
import android.Manifest
import android.app.Activity
import android.app.AlertDialog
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
    private lateinit var hubUrl: EditText
    private lateinit var token: EditText
    private lateinit var deviceName: EditText
    private lateinit var backfill: EditText
    private lateinit var result: TextView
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

        section("连接工作台")
        hint("在电脑上打开工作台的手机连接页，扫描二维码。也可以先用示例体验一次审批。")
        button("扫码连接") {
            IntentIntegrator(this).setDesiredBarcodeFormats(IntentIntegrator.QR_CODE)
                .setPrompt("扫描工作台手机连接码").setBeepEnabled(false).setOrientationLocked(false)
                .setCaptureActivity(PhoneScanner::class.java).initiateScan()
        }
        button("离线体验") { tryOffline() }
        button("检查更新 · " + BuildConfig.VERSION_NAME) { checkUpdates() }
        section("手动连接")
        hint("填 hub 的网址，例如 https://mac.你的-tailnet.ts.net。手机需要先连上 Tailscale。")
        hubUrl = field("hub 地址", prefs.hubUrl, InputType.TYPE_TEXT_VARIATION_URI)
        token = field("访问令牌（可选，对应 hub 的 auth.tokens；走 Tailscale 时可留空）", prefs.hub.token,
            InputType.TYPE_TEXT_VARIATION_PASSWORD)
        deviceName = field("设备名", prefs.deviceName, InputType.TYPE_CLASS_TEXT)
        button("保存并连接") { save() }
        result = text("")
        status = text("")

        section("短信")
        smsState = text("")
        toggle("采集短信（收件箱和已发送）", prefs.smsEnabled) { prefs.smsEnabled = it }
        button("授权读取短信和联系人") {
            requestPermissions(arrayOf(Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS,
                Manifest.permission.READ_CONTACTS), REQ_SMS)
        }
        backfill = field("首次补采最近多少天的短信", prefs.smsBackfillDays.toString(), InputType.TYPE_CLASS_NUMBER)
        button("立即扫描短信") { scanNow() }
        hint("验证码短信不会存进 hub。小米/红米手机还需在本 App 的权限里允许「通知类短信」，否则读不到银行和快递短信。")

        section("其他 App 的通知")
        notifyState = text("")
        toggle("采集所选 App 的通知", prefs.notifyEnabled) { prefs.notifyEnabled = it }
        button("打开「通知使用权」") { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        button("选择采集哪些 App") { startActivity(Intent(this, AppPickerActivity::class.java)) }
        hint("默认只选支付、银行、快递和出行类 App。微信、QQ、飞书由 hub 直接读取，这里不重复采集。")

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

    @Deprecated("Activity back handling")
    override fun onBackPressed() {
        if (!prefs.configured) {
            // Nothing to show without a hub: leave the app instead of looping back here.
            finishAffinity()
            return
        }
        @Suppress("DEPRECATION") super.onBackPressed()
    }

    @Deprecated("Activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val scan = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (scan == null) { super.onActivityResult(requestCode, resultCode, data); return }
        scan.contents?.let { code ->
            verifyScan(code) { address ->
                val switching = prefs.configured && prefs.hubUrl != address
                AlertDialog.Builder(this).setTitle("连接已验证")
                    .setMessage(address + if (switching)
                        "\n切换将清除旧待上传队列并重置短信游标。已授权的采集会向新工作台补传，请先确认地址和权限。"
                        else "\n将使用当前网络身份连接，不保存访问令牌。")
                    .setPositiveButton("保存并连接") { _, _ ->
                        token.setText("")
                        apply(address)
                    }.setNegativeButton("取消", null).show()
            }
        }
    }

    private fun save() {
        val url = Prefs.normalizeHubUrl(hubUrl.text.toString())
        if (url.isEmpty()) {
            result.text = "请先填写 hub 地址"
            return
        }
        // Ask before anything is sent: the token goes out with the first request.
        val warn = cleartextWarning(url)
        if (warn.isNotEmpty() && url != prefs.hubUrl) {
            AlertDialog.Builder(this)
                .setTitle("未加密的连接")
                .setMessage(warn)
                .setPositiveButton("仍然使用") { _, _ -> apply(url) }
                .setNegativeButton("取消", null)
                .show()
            return
        }
        apply(url)
    }

    private fun apply(url: String) {
        val oldGen = prefs.hub.gen
        // Address, token and generation change in one commit (see Hub).
        val hub = prefs.setHub(url, token.text.toString())
        val switched = hub.gen != oldGen
        prefs.deviceName = deviceName.text.toString().ifBlank { Build.MODEL ?: "android" }
        backfill.text.toString().toIntOrNull()?.let { prefs.smsBackfillDays = it }
        hubUrl.setText(prefs.hubUrl)
        actionBar?.setDisplayHomeAsUpEnabled(true)
        MainActivity.applyTokenCookie(prefs)
        result.text = "正在连接…"
        Thread {
            if (switched) {
                // A different hub: drop the old hub's backlog (items of the new
                // generation, possibly queued already, stay) and backfill afresh.
                // Wait for a scan still running for the old hub.
                synchronized(SmsScanner) {
                    Outbox.get(this).deleteOtherGens(hub.gen)
                    prefs.smsCursor = -1
                }
            }
            HubService.start(this, HubService.ACTION_RECONNECT)
            HubService.start(this, HubService.ACTION_SCAN)
            val msg = try {
                val r = HubClient.from(prefs).get("/api/device/info")
                if (r.ok) {
                    val o = JSONObject(r.body)
                    buildString {
                        append("已连上 hub（身份：").append(o.optString("user")).append("）")
                        if (!o.optBoolean("ingest")) append("\n⚠ hub 未开启设备接入：在 config.yaml 里设置 device.enabled: true 后重启 hub")
                        if (!o.optBoolean("stream")) append("\n⚠ hub 关闭了推送（push.disabled），收不到审批提醒")
                    }
                } else if (r.code == 404) {
                    "已连上，但这个 hub 版本太旧，没有设备接口，请先升级 hub"
                } else {
                    "连接失败：" + HubClient.errorText(r)
                }
            } catch (e: Exception) {
                "连接失败：" + (e.message ?: e.javaClass.simpleName)
            }
            runOnUiThread {
                if (!isDestroyed && !isFinishing && prefs.hub == hub) {
                    result.text = msg
                    if (msg.startsWith("已连上 hub（")) finish()
                }
            }
        }.start()
    }

    /**
     * Plain http is fine over Tailscale (WireGuard encrypts it) and to this
     * phone or the emulator host; anywhere else the token, SMS and
     * notifications travel in clear text.
     */
    private fun cleartextWarning(url: String): String {
        if (!url.startsWith("http://")) return ""
        val host = Uri.parse(url).host ?: ""
        return if (Prefs.isTrustedPlainHost(host)) "" else "⚠ 这是未加密的 http 地址：令牌、短信和通知会明文传输。建议经 Tailscale 访问，或用 https。"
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
        val apps = (prefs.allowedPackages ?: NotifyFilter.DEFAULT_PACKAGES).size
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

package io.github.yintamaa.lifeagent

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.core.view.ViewCompat
import io.github.yintamaa.lifeagent.mobile.ReminderCheck
import io.github.yintamaa.lifeagent.mobile.ReceiverState
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Connections, reminders and optional phone data sources. */
class SettingsActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var root: LinearLayout
    private lateinit var group: LinearLayout
    private lateinit var deviceName: EditText
    private lateinit var backfill: EditText
    private lateinit var status: TextView
    private var paths: TextView? = null
    private var pathCheck: Button? = null
    private var preferTailscale: Switch? = null
    private var requestedAt = 0L
    private lateinit var receiverState: TextView
    private lateinit var recheck: Button
    private var receiverRequest = 0
    private lateinit var smsState: TextView
    private lateinit var notifyState: TextView
    private lateinit var keepState: TextView
    private lateinit var reminderState: TextView
    private lateinit var reminderButton: Button
    private lateinit var testResult: TextView
    private var renderedAction: ReminderCheck? = null
    private var notificationPermissionDenied = false
    private val ui = Handler(Looper.getMainLooper())
    private val tick = object : Runnable {
        override fun run() {
            refresh()
            ui.postDelayed(this, 2000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        val dark = usePhoneTheme()
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)
        title = "手机设置"
        Notifier.ensureChannels(this)
        actionBar?.setDisplayHomeAsUpEnabled(prefs.configured)
        actionBar?.elevation = 0f
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), 0, dp(14), dp(32))
            // Do not scroll past the connection and update actions to focus the first text field.
            if (savedInstanceState == null) {
                isFocusableInTouchMode = true
                requestFocus()
            }
        }
        setContentView(ScrollView(this).apply { addView(root) })

        val hub = prefs.hub
        section(hub.name.ifBlank { "工作台" })
        status = text("")
        if (hub.pin.isNotEmpty()) {
            val id = io.github.yintamaa.lifeagent.mobile.Invite.digest(hub.token.toByteArray()).take(10)
            hint("配对标识 $id，可在电脑「设备配对」中撤销。")
        }
        val actions = LinearLayout(this).apply {
            orientation = if (resources.configuration.fontScale > 1.15f ||
                resources.configuration.screenWidthDp < 350) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
            group.addView(this)
        }
        button("切换工作台", actions) { startActivity(Intent(this, WelcomeActivity::class.java)) }
        button("重新配对", actions) {
            startActivity(Intent(this, WelcomeActivity::class.java)
                .putExtra(WelcomeActivity.EXTRA_REVOKED, Status.rejected == prefs.hub)
                .putExtra(WelcomeActivity.EXTRA_PAIR, true))
        }
        button(updateLabel, actions) { checkUpdates(dark) }

        section("连接状态")
        if (hub.pin.isNotEmpty()) {
            paths = text("").apply { setLineSpacing(0f, 1.4f) }
            pathCheck = button("立即检测") {
                requestedAt = System.currentTimeMillis()
                pathCheck?.apply { text = "检测中…"; isEnabled = false }
                HubService.start(this, HubService.ACTION_CHECK)
            }
            preferTailscale = toggle("本次优先用 Tailscale", Connections.report(hub).preferTailscale) { enabled ->
                if (prefs.hub == hub && Connections.preferTailscale(hub, enabled)) {
                    requestedAt = System.currentTimeMillis()
                    HubService.start(this, HubService.ACTION_RECONNECT)
                    refresh()
                }
            }
        } else {
            hint("当前使用旧版地址。重新配对后可查看局域网、Tailscale 和公网中继状态。")
        }
        section("审批和任务提醒")
        reminderState = text("")
        reminderButton = button("") { reminderAction() }
        testResult = text("").apply {
            visibility = View.GONE
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        section("这台手机")
        deviceName = field("设备名", prefs.deviceName, InputType.TYPE_CLASS_TEXT)
        button("保存设备名") {
            prefs.deviceName = deviceName.text.toString().ifBlank { Build.MODEL ?: "android" }
            deviceName.setText(prefs.deviceName)
            Toast.makeText(this, "设备名已保存", Toast.LENGTH_SHORT).show()
        }

        section("手机消息接收")
        receiverState = text("").apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        recheck = button("检查电脑接收状态") { checkReceiver() }
        hint("查看会话动态和接收审批提醒不需要采集权限。")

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
        button("选择采集哪些 App") { startActivity(Intent(this, AppPickerActivity::class.java).putExtra(EXTRA_DARK, dark)) }
        hint("默认只选部分支付、银行、快递和出行类 App。开启后，所选应用的通知标题和正文会保存到已连接的工作台。")

        section("后台运行")
        keepState = text("")
        hint("如果锁屏后收不到提醒，可按需允许后台运行或关闭电池优化。")
        button("关闭电池优化") { requestIgnoreBattery() }
        button("打开自启动 / 后台运行设置") { openAutostart() }
    }

    override fun onResume() {
        super.onResume()
        ui.post(tick)
        checkReceiver()
    }

    private fun checkReceiver() {
        val hub = prefs.hub
        val request = ++receiverRequest
        recheck.isEnabled = false
        if (!hub.configured) {
            receiverState.text = "请先连接工作台。"
            return
        }
        receiverState.text = "正在检查电脑接收状态…"
        Thread {
            val result = try {
                val response = HubClient.from(hub).get("/api/device/info")
                ReceiverState.from(response.code, response.body)
            } catch (_: Exception) { ReceiverState.UNKNOWN }
            runOnUiThread {
                if (request == receiverRequest && !isFinishing && !isDestroyed && prefs.hub == hub) {
                    recheck.isEnabled = true
                    receiverState.text = result.message
                }
            }
        }.start()
    }

    override fun onPause() {
        super.onPause()
        receiverRequest++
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

    private fun reminderCheck(stream: Status.Stream?): ReminderCheck {
        val manager = getSystemService(NotificationManager::class.java)
        fun enabled(id: String) = (manager.getNotificationChannel(id)?.importance ?: 0) > 0
        return ReminderCheck.next(manager.areNotificationsEnabled(), enabled(Notifier.CH_APPROVAL),
            enabled(Notifier.CH_TASK), stream?.target)
    }

    private fun refreshReminders(stream: Status.Stream?) {
        if (Status.rejected == prefs.hub) {
            renderedAction = null
            reminderState.text = "授权已失效。请在电脑生成新码，点上方「重新配对」。"
            reminderButton.visibility = View.GONE
            testResult.visibility = View.GONE
            return
        }
        reminderButton.visibility = View.VISIBLE
        val check = reminderCheck(stream)
        val (detail, action) = when (check) {
            ReminderCheck.APP_BLOCKED -> "通知未开启。接收提醒无需读取短信或其他 App 的通知。" to
                if (notificationPermissionDenied) "去系统设置开启通知" else "允许显示通知"
            ReminderCheck.APPROVAL_BLOCKED -> "系统已关闭审批提醒。" to "开启「需要审批」通知"
            ReminderCheck.TASK_BLOCKED -> "系统已关闭任务提醒。" to "开启「任务进展」通知"
            ReminderCheck.DISCONNECTED -> if (Status.remindersUnavailable == prefs.hub)
                "工作台暂未提供提醒。请在电脑检查推送是否开启。" to "重新连接"
                else "暂时收不到提醒。请确认工作台正在运行，手机和电脑能互访。" to "重新连接"
            ReminderCheck.LEGACY -> "此版本工作台只能向所有设备发送测试通知。" to "测试所有设备…"
            ReminderCheck.READY -> "通知已开启，测试只发到这台手机。" to "测试本机提醒"
        }
        if (reminderState.text.toString() != detail) testResult.visibility = View.GONE
        renderedAction = check
        reminderState.text = detail
        reminderButton.text = action
    }

    private fun openNotifications(channel: String? = null) {
        val intent = Intent(if (channel == null) Settings.ACTION_APP_NOTIFICATION_SETTINGS
            else Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
        if (channel != null) intent.putExtra(Settings.EXTRA_CHANNEL_ID, channel)
        runCatching { startActivity(intent) }.onFailure { openAppDetails() }
    }

    private fun reminderAction() {
        val stream = Status.streamFor(prefs.hub)
        // A reconnect between rendering and tapping must not silently turn
        // a request to reconnect into a request to send a notification.
        val action = reminderCheck(stream)
        if (renderedAction != action || Status.rejected == prefs.hub) return refresh()
        when (action) {
            ReminderCheck.APP_BLOCKED -> {
                if (Build.VERSION.SDK_INT >= 33 && !notificationPermissionDenied &&
                    checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_NOTIFY)
                } else openNotifications()
            }
            ReminderCheck.APPROVAL_BLOCKED -> openNotifications(Notifier.CH_APPROVAL)
            ReminderCheck.TASK_BLOCKED -> openNotifications(Notifier.CH_TASK)
            ReminderCheck.DISCONNECTED -> HubService.start(this, HubService.ACTION_RECONNECT)
            ReminderCheck.LEGACY -> AlertDialog.Builder(this)
                .setTitle("向所有设备发测试通知？")
                .setMessage("已订阅的浏览器和其他手机也会收到。更新电脑工作台后即可只测试本机。")
                .setNegativeButton("取消", null)
                .setPositiveButton("发给所有设备") { _, _ -> stream?.let(::testPush) }.show()
            ReminderCheck.READY -> stream?.let(::testPush)
        }
        refreshReminders(Status.streamFor(prefs.hub))
    }

    private fun testPush(stream: Status.Stream) {
        if (!reminderButton.isEnabled || Status.streamFor(prefs.hub) !== stream) return
        val legacy = stream.target.isBlank()
        val expected = if (legacy) ReminderCheck.LEGACY else ReminderCheck.READY
        if (reminderCheck(stream) != expected) return refresh()
        reminderButton.isEnabled = false
        testResult.visibility = View.VISIBLE
        testResult.text = "正在等待工作台发来测试通知…"
        Thread {
            val message = try {
                val client = HubClient.from(stream.hub)
                val response = if (legacy) client.postJson("/api/push/test", "{}")
                    else client.postJson("/api/device/test", JSONObject().put("target", stream.target).toString())
                when {
                    response.code == 401 -> "授权已失效，请重新配对。"
                    response.code == 409 -> "连接已变化或繁忙，请稍后重试。"
                    !response.ok -> "工作台未能发送测试通知，请稍后重试。"
                    legacy -> "已请求工作台发送，请在通知栏确认。旧版无法核对本机送达情况。"
                    else -> awaitTest(stream, JSONObject(response.body).getString("test_id"))
                }
            } catch (_: Exception) {
                "未能确认通知，请检查工作台连接后重试。"
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                reminderButton.isEnabled = true
                refresh()
                if (Status.streamFor(prefs.hub) === stream && reminderCheck(stream) == expected) {
                    testResult.text = message
                } else testResult.visibility = View.GONE
            }
        }.start()
    }

    private fun awaitTest(stream: Status.Stream, id: String): String {
        val until = SystemClock.elapsedRealtime() + 5000
        while (SystemClock.elapsedRealtime() < until && Status.streamFor(prefs.hub) === stream) {
            if (Notifier.testVisible(this, id)) return "本机通知栏已收到测试提醒。点通知可回到「今天」。"
            Thread.sleep(200)
        }
        return "未能在通知栏确认本次提醒。如果没有收到，请检查系统通知设置后重试。"
    }

    private fun refresh() {
        val hub = prefs.hub
        val report = if (hub.pin.isNotEmpty()) Connections.report(hub) else null
        val stream = Status.streamFor(hub)
        refreshReminders(stream)
        val fmt = SimpleDateFormat("MM-dd HH:mm:ss", Locale.getDefault())
        if (report != null) paths?.let { view ->
            preferTailscale?.apply {
                visibility = if (report.hasTailscale && !report.revoked) View.VISIBLE else View.GONE
                isChecked = report.preferTailscale
            }
            val checking = !report.revoked && report.at < requestedAt &&
                System.currentTimeMillis() - requestedAt in 0..15_000L
            pathCheck?.isEnabled = !report.revoked && !checking
            pathCheck?.text = if (checking) "检测中…" else "立即检测"
            val checked = if (report.at > 0) "\n上次检测 " + SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date(report.at)) else ""
            view.text = report.describe() + checked + "\n\n" + report.guidance()
        }
        val pending = try { Outbox.get(this).count(hub.queue) } catch (e: Exception) { -1 }
        status.text = buildString {
            append(when {
                Status.rejected == hub || report?.revoked == true -> "这台手机的授权已失效"
                report != null && report.at > 0 && report.active == null ->
                    "暂时连不上工作台，正在重试"
                stream != null -> "已连接工作台"
                report?.active != null -> "${report.active?.title}已通过连接检测"
                Status.remindersUnavailable == hub -> "提醒服务暂不可用"
                else -> "正在连接工作台"
            })
            if (pending < 0) append("\n暂时无法检查待上传消息")
            else if (pending > 0 || prefs.smsEnabled || prefs.notifyEnabled) append("\n待上传 ").append(pending).append(" 条")
            if (Status.lastUploadAt > 0) append(" · 最近上传 ").append(fmt.format(Date(Status.lastUploadAt)))
            if (Status.lastUploadError.isNotEmpty()) append("\n上传出错：").append(Status.lastUploadError)
        }
        smsState.text = "读短信权限：" + granted(Manifest.permission.READ_SMS) +
            "；联系人：" + granted(Manifest.permission.READ_CONTACTS)
        val apps = prefs.notificationSelection(hub).size
        notifyState.text = "通知使用权：" + (if (listenerGranted()) "已授权" else "未授权") + "；已选 $apps 个 App"
        val pm = getSystemService(PowerManager::class.java)
        keepState.text = "电池优化：" + if (pm.isIgnoringBatteryOptimizations(packageName)) "已关闭" else "未关闭"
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
        if (requestCode == REQ_NOTIFY) {
            notificationPermissionDenied = grantResults.firstOrNull() != PackageManager.PERMISSION_GRANTED
        }
        if (requestCode == REQ_SMS && checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
            HubService.start(this, HubService.ACTION_SCAN)
        }
        refresh()
    }

    // ---- tiny view helpers ----

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun section(title: String) {
        group = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.phone_section)
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        root.addView(group, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
        group.addView(TextView(this).apply {
            setTextAppearance(android.R.style.TextAppearance_Material_Title)
            text = title
            textSize = 17f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, 0, 0, dp(4))
            ViewCompat.setAccessibilityHeading(this, true)
        })
    }

    private fun text(s: String) = TextView(this).apply {
        setTextAppearance(android.R.style.TextAppearance_Material_Body1)
        text = s
        textSize = 15f
        setPadding(0, dp(4), 0, dp(4))
        group.addView(this)
    }

    private fun hint(s: String) = TextView(this).apply {
        text = s
        textSize = 13f
        setLineSpacing(0f, 1.15f)
        setPadding(0, dp(2), 0, dp(6))
        group.addView(this)
    }

    private fun field(label: String, value: String, type: Int): EditText {
        hint(label)
        return EditText(this).apply {
            setText(value)
            setSingleLine()
            inputType = if (type == InputType.TYPE_TEXT_VARIATION_URI || type == InputType.TYPE_TEXT_VARIATION_PASSWORD)
                InputType.TYPE_CLASS_TEXT or type else type
            group.addView(this)
        }
    }

    private fun button(label: String, parent: LinearLayout = group, onClick: () -> Unit): Button {
        val button = Button(this, null, 0, R.style.PhoneAction).apply {
            text = label
            setOnClickListener { onClick() }
        }
        val row = parent.orientation == LinearLayout.HORIZONTAL
        parent.addView(button, if (row) LinearLayout.LayoutParams(0, -2, 1f) else LinearLayout.LayoutParams(-1, -2))
        return button
    }

    private fun toggle(label: String, on: Boolean, onChange: (Boolean) -> Unit): Switch =
        Switch(this).apply {
            text = label
            isChecked = on
            textSize = 15f
            minHeight = dp(48)
            setPadding(0, dp(8), 0, dp(8))
            setOnCheckedChangeListener { _, v -> onChange(v) }
            group.addView(this)
        }

    companion object {
        private const val REQ_SMS = 1
        private const val REQ_NOTIFY = 2
    }
}

class PhoneScanner : com.journeyapps.barcodescanner.CaptureActivity()

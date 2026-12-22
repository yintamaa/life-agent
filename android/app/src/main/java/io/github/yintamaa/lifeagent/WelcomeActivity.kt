package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.Invite
import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.SystemClock
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.*
import com.google.zxing.integration.android.IntentIntegrator

/** Only a verified connection can leave the first run with a saved Hub. */
class WelcomeActivity : Activity() {
    private val dark by lazy {
        resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    }
    private fun color(day: String, night: String) = Color.parseColor(if (dark) night else day)
    private val paper by lazy { color("#FFF8EE", "#211C23") }
    private val ink by lazy { color("#42291F", "#FFF4DC") }
    private val muted by lazy { color("#795B49", "#DFC4B5") }
    private val soft by lazy { color("#F5E5D3", "#40343B") }
    private lateinit var column: LinearLayout
    private lateinit var page: LinearLayout
    private lateinit var prefs: Prefs
    private lateinit var previous: Hub
    @Volatile private var enrollment: Enrollment? = null
    private var manual = false
    private var entry = ""
    private var relay = ""
    private fun dp(n: Int) = (n * resources.displayMetrics.density + .5f).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        actionBar?.hide()
        window.statusBarColor = color("#FFE1B3", "#2A273F")
        window.navigationBarColor = paper
        window.decorView.systemUiVisibility = if (dark) 0 else
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        prefs = Prefs(this)
        previous = prefs.hub
        manual = state?.getBoolean("manual") ?: false
        entry = state?.getString("entry") ?: ""
        relay = state?.getString("relay") ?: ""
        render()
    }

    private fun layout(hero: Boolean) {
        page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        if (hero) {
            page.addView(ImageView(this).apply {
                setImageResource(if (dark) R.drawable.sunset_night else R.drawable.sunset)
                scaleType = ImageView.ScaleType.CENTER_CROP
            }, MATCH_PARENT, minOf(resources.displayMetrics.widthPixels * 5 / 8,
                dp(when (resources.configuration.screenHeightDp) {
                    in 0..549 -> 96
                    in 550..599 -> 130
                    else -> 280
                })))
        }
        column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(24), dp(16), dp(24), dp(16))
        }
        page.addView(column, LinearLayout.LayoutParams(minOf(resources.displayMetrics.widthPixels, dp(500)), WRAP_CONTENT, 1f))
        setContentView(ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(paper)
            addView(page)
        })
    }

    private fun render(error: String = "") {
        layout(!manual)
        if (manual) {
            label("输入 Hub 配对码", 25, true)
            label("输入电脑生成的 12 位码。使用 9 位匹配码时，请同时填写中继地址。")
            space(16)
            val input = EditText(this).apply {
                id = android.R.id.edit
                hint = "XXXX  XXXX  XXXX"
                setText(entry)
                setSelection(text.length)
                typeface = Typeface.MONOSPACE
                gravity = Gravity.CENTER
                setTextColor(ink)
                setHintTextColor(muted)
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                isSingleLine = true
                minHeight = dp(60)
                setOnEditorActionListener { _, _, _ -> submit(text.toString(), false); true }
            }
            column.addView(input, MATCH_PARENT, WRAP_CONTENT)
            val server = EditText(this).apply {
                hint = "中继地址 https://…"
                contentDescription = "公网中继地址"
                setText(relay)
                setTextColor(ink)
                setHintTextColor(muted)
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                isSingleLine = true
                minHeight = dp(52)
                setOnEditorActionListener { _, _, _ -> submit(input.text.toString(), false); true }
            }
            fun updateRelay() {
                server.visibility = if (input.text.toString().replace(" ", "").matches(Regex("[0-9]{9}"))) View.VISIBLE else View.GONE
            }
            column.addView(server, MATCH_PARENT, WRAP_CONTENT)
            input.addTextChangedListener(object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { updateRelay() }
                override fun afterTextChanged(s: android.text.Editable?) {}
            })
            server.addTextChangedListener(object : android.text.TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { relay = s.toString() }
                override fun afterTextChanged(s: android.text.Editable?) {}
            })
            updateRelay()
            if (error.isNotEmpty()) label(error, 15)
            space(16)
            action("请求配对", true) { submit(input.text.toString(), false) }
            action("返回", plain = true) { manual = false; render() }
            return
        }
        label(if (previous.configured) "重新配对" else "你好，我是小刺", 28, true)
        label("在电脑打开「设备配对」生成配对码。\n自动尝试局域网、Tailscale 和已配置的公网中继。", 15)
        if (previous.configured) label("配对成功后切换工作台。更换 Hub 会清空旧上传队列并暂停采集。", 14)
        if (error.isNotEmpty()) label(error, 15)
        space(16)
        action("扫码连接", true) {
            when {
                !packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) -> useCode()
                checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> scanHub()
                else -> requestPermissions(arrayOf(Manifest.permission.CAMERA), CAMERA_REQUEST)
            }
        }
        action("输入 Hub 配对码") { manual = true; render() }
        action(updateLabel, plain = true) { checkUpdates(dark) }
        if (previous.configured) {
            val cancel = if (intent.getBooleanExtra(EXTRA_REVOKED, false)) "取消" else "保留当前连接"
            action(cancel, plain = true) { finish() }
        }
    }

    // Get permission before handing off to ZXing: otherwise a denial is
    // reported as a hardware error, leaving users without a way to pair.
    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code != CAMERA_REQUEST || isFinishing || isDestroyed) return
        if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) scanHub() else useCode()
    }

    private fun useCode() {
        manual = true
        render("无需相机权限，直接输入电脑显示的配对码即可。")
    }

    companion object {
        const val EXTRA_REVOKED = "previous_authorization_revoked"
        private const val CAMERA_REQUEST = 381
    }

    @Deprecated("Activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val scan = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (scan == null) super.onActivityResult(requestCode, resultCode, data)
        else scan.contents?.let { submit(it, true) }
    }

    private fun submit(value: String, qr: Boolean) {
        if (enrollment != null) return
        if (!qr) entry = value
        val invite = Invite.parse(value, qr, relay)
        if (invite == null) {
            render(if (qr) "请扫描电脑工作台显示的配对码，下载页二维码只能用来安装。" else if (value.replace(" ", "").length == 9) "请核对 9 位匹配码，填写中继的 HTTPS 根地址。" else "请核对 12 位配对码。")
            return
        }
        val attempt = Enrollment(invite, prefs.deviceName)
        enrollment = attempt
        progress("正在连接电脑…")
        Thread {
            try {
                val digits = attempt.begin()
                post(attempt) { progress("在电脑上确认", digits) }
                val end = SystemClock.elapsedRealtime() + 120000
                while (SystemClock.elapsedRealtime() < end && enrollment === attempt) {
                    Thread.sleep(1200)
                    if (enrollment !== attempt) break
                    val hub = attempt.poll() ?: continue
                    post(attempt) { enter(hub) }
                    return@Thread
                }
                attempt.cancel()
                post(attempt) { fail("等待已超时，请重新发起配对。") }
            } catch (e: Exception) {
                attempt.cancel()
                post(attempt) {
                    fail(when (e) {
                        is PairError -> e.message.orEmpty()
                        is javax.net.ssl.SSLException -> "无法核实工作台身份，请在电脑重新生成配对码。"
                        else -> "连不上电脑。请核对配对码和电脑端的连接状态，保持工作台开启后重试。"
                    })
                }
            }
        }.start()
    }

    private fun progress(title: String, digits: String = "") {
        layout(false)
        label(title, 25, true)
        if (digits.isNotEmpty()) {
            label("在电脑的配对请求里输入下方数字。只在自己的电脑上确认。")
            enrollment?.name?.takeIf { it.isNotBlank() }?.let { label(it, 14) }
            space(18)
            label(digits.chunked(4).joinToString("  "), 32, true)
            label("确认后自动进入工作台", 14)
        } else {
            column.addView(ProgressBar(this))
        }
        space(24)
        action("取消配对") { enrollment = null; render() }
    }

    private fun post(attempt: Enrollment, run: () -> Unit) = runOnUiThread {
        if (!isDestroyed && !isFinishing && enrollment === attempt) run()
    }

    private fun fail(message: String) {
        enrollment = null
        render(message)
    }

    private fun enter(hub: Hub) {
        if (prefs.hub != previous) { finish(); return }
        val saved = try {
            prefs.setHub(hub.url, hub.token, hub.pin, hub.name, hub.routes)
        } catch (_: Exception) {
            fail("无法保存配对，请检查手机存储空间。")
            return
        }
        enrollment = null
        if (previous.gen != saved.gen) {
            val notifications = getSystemService(android.app.NotificationManager::class.java)
            notifications.activeNotifications.filter { it.id != Notifier.STATUS_ID }.forEach {
                notifications.cancel(it.tag, it.id)
            }
            Thread {
                synchronized(SmsScanner) {
                    if (prefs.hub == saved) {
                        Outbox.get(applicationContext).deleteOtherGens(saved.gen)
                        prefs.smsCursor = -1
                    }
                }
            }.start()
        }
        HubService.start(this, HubService.ACTION_RECONNECT)
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }

    override fun onDestroy() {
        enrollment = null
        super.onDestroy()
    }

    @Deprecated("Activity back handling")
    override fun onBackPressed() {
        when {
            enrollment != null -> { enrollment = null; render() }
            manual -> { manual = false; render() }
            previous.configured -> finish()
            else -> finishAffinity()
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        out.putBoolean("manual", manual)
        out.putString("relay", relay)
        out.putString("entry", findViewById<EditText>(android.R.id.edit)?.text?.toString() ?: entry)
        super.onSaveInstanceState(out)
    }

    private fun space(height: Int) = column.addView(View(this), MATCH_PARENT, dp(height))
    private fun rounded(fill: Int) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(16).toFloat()
    }

    private fun label(value: String, size: Int = 16, bold: Boolean = false) {
        column.addView(TextView(this).apply {
            text = value
            textSize = size.toFloat()
            setTextColor(if (bold) ink else muted)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            val pad = dp(6)
            setPadding(pad, pad, pad, pad)
            setLineSpacing(dp(3).toFloat(), 1f)
        }, MATCH_PARENT, WRAP_CONTENT)
    }

    private fun action(title: String, primary: Boolean = false, plain: Boolean = false, run: () -> Unit) {
        column.addView(Button(this).apply {
            text = title
            isAllCaps = false
            textSize = 16f
            setTextColor(if (primary) paper else ink)
            val fill = if (primary) ink else if (plain) Color.TRANSPARENT else soft
            background = RippleDrawable(android.content.res.ColorStateList.valueOf(0x30888888), rounded(fill), rounded(ink))
            minHeight = dp(54)
            setOnClickListener { run() }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
    }
}

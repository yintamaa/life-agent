package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.Demo
import android.app.Activity
import android.app.AlertDialog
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
    private var step = Demo.INBOX
    private fun dp(n: Int) = (n * resources.displayMetrics.density + .5f).toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        actionBar?.hide()
        window.statusBarColor = color("#FFE1B3", "#2A273F")
        window.navigationBarColor = paper
        if (!dark) window.decorView.systemUiVisibility =
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        val demo = intent.getBooleanExtra("demo", false)
        val manual = intent.getBooleanExtra("manual", false)
        step = Demo.values().getOrNull(state?.getInt("step") ?: 0) ?: Demo.INBOX
        val page = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
        }
        if (!demo && !manual) {
            page.addView(ImageView(this).apply {
                setImageResource(if (dark) R.drawable.sunset_night else R.drawable.sunset)
                adjustViewBounds = true
                scaleType = ImageView.ScaleType.CENTER_CROP
            }, MATCH_PARENT, minOf(resources.displayMetrics.widthPixels * 5 / 8, dp(if (resources.configuration.screenHeightDp < 600) 130 else 280)))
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
        when {
            demo -> showDemo()
            manual -> showManual()
            else -> {
                label("你好，我是小刺", 28, true)
                label("把待办交给我，重要决定由你确认。")
                space(12)
                action("扫码连接", true) { scanHub() }
                label("电脑工作台 → 设置 → 在手机上用", 13)
                space(12)
                action("离线体验") { tryOffline() }
                action("手动连接", plain = true) {
                    startActivity(Intent(this, WelcomeActivity::class.java).putExtra("manual", true))
                }
            }
        }
    }

    private fun showManual() {
        label("连接工作台", 26, true)
        label("输入手机可以访问的工作台地址。")
        space(16)
        val address = field("工作台地址", "https://", android.R.id.edit, InputType.TYPE_TEXT_VARIATION_URI)
        val token = field("访问令牌（可选）", "无需令牌时留空", android.R.id.input, InputType.TYPE_TEXT_VARIATION_PASSWORD)
        space(16)
        action("保存并连接", true) {
            val url = Prefs.normalizeHubUrl(address.text.toString())
            val uri = runCatching { java.net.URI(url) }.getOrNull()
            if (uri?.host == null || uri.userInfo != null || uri.query != null || uri.fragment != null ||
                uri.port == 0 || uri.port > 65535) {
                address.error = "请填写有效的工作台地址"
                return@action
            }
            val secret = token.text.toString().trim()
            fun connect() = verifyHub(url, secret) { enter(url, secret) }
            val warning = cleartextWarning(url)
            if (warning.isEmpty()) connect()
            else AlertDialog.Builder(this).setTitle("未加密的连接").setMessage(warning)
                .setNegativeButton("取消", null).setPositiveButton("仍然使用") { _, _ -> connect() }.show()
        }
        action("返回", plain = true) { finish() }
    }

    private fun enter(address: String, token: String) {
        val prefs = Prefs(this)
        if (prefs.configured) return
        prefs.setHub(address, token)
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }

    @Deprecated("Activity result callback")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        val scan = IntentIntegrator.parseActivityResult(requestCode, resultCode, data)
        if (scan == null) super.onActivityResult(requestCode, resultCode, data)
        else scan.contents?.let { raw ->
            verifyScan(raw) { url ->
                AlertDialog.Builder(this).setTitle("连接已验证").setMessage(url)
                    .setNegativeButton("取消", null)
                    .setPositiveButton("保存并连接") { _, _ -> enter(url, "") }.show()
            }
        }
    }

    @Deprecated("Activity back handling")
    override fun onBackPressed() {
        if (intent.hasExtra("demo") || intent.hasExtra("manual")) finish() else finishAffinity()
    }

    override fun onSaveInstanceState(out: Bundle) {
        out.putInt("step", step.ordinal)
        super.onSaveInstanceState(out)
    }

    private fun showDemo() {
        column.removeAllViews()
        label("离线体验  /  示例消息", 14)
        label(step.title, 25, true)
        space(16)
        label("项目群  ·  09:30\n明天评审前，能帮忙列一下发布风险吗？", card = true)
        space(12)
        step.draft?.let { label("小刺的草稿\n$it", card = true) }
        label("仅使用本地示例，不会发送真实消息。", 13)
        space(16)
        when (step) {
            Demo.INBOX -> action("交给小刺", true) { advance(Demo.DRAFT) }
            Demo.DRAFT, Demo.REVISED -> {
                action("模拟发送", true) { advance(step.send()) }
                if (step == Demo.DRAFT) action("退回修改 · 补上时间") { advance(Demo.REVISED) }
            }
            else -> action("再试一次", true) { advance(Demo.INBOX) }
        }
        action("退出体验", plain = true) { finish() }
    }

    private fun advance(next: Demo) {
        step = next
        showDemo()
    }

    private fun space(height: Int) = column.addView(View(this), MATCH_PARENT, dp(height))
    private fun rounded(fill: Int) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(16).toFloat()
    }

    private fun label(value: String, size: Int = 16, bold: Boolean = false, card: Boolean = false) {
        column.addView(TextView(this).apply {
            text = value
            textSize = size.toFloat()
            setTextColor(if (bold || card) ink else muted)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            if (card) background = rounded(soft)
            gravity = if (card) Gravity.START else Gravity.CENTER
            val pad = if (card) dp(18) else dp(6)
            setPadding(pad, pad, pad, pad)
            setLineSpacing(dp(3).toFloat(), 1f)
        }, MATCH_PARENT, WRAP_CONTENT)
    }

    private fun action(title: String, primary: Boolean = false, plain: Boolean = false, run: () -> Unit) {
        column.addView(Button(this).apply {
            text = title
            textSize = 16f
            setTextColor(if (primary) paper else ink)
            val fill = if (primary) ink else if (plain) Color.TRANSPARENT else soft
            background = RippleDrawable(android.content.res.ColorStateList.valueOf(0x30888888), rounded(fill), rounded(ink))
            minHeight = dp(54)
            setOnClickListener { run() }
        }, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = dp(8) })
    }

    private fun field(title: String, placeholder: String, viewId: Int, variation: Int): EditText {
        label(title, 14)
        return EditText(this).apply {
            id = viewId
            hint = placeholder
            setTextColor(ink)
            setHintTextColor(muted)
            inputType = InputType.TYPE_CLASS_TEXT or variation
            isSingleLine = true
            minHeight = dp(52)
            column.addView(this, MATCH_PARENT, WRAP_CONTENT)
        }
    }
}

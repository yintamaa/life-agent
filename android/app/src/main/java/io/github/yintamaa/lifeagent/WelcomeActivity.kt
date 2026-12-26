package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.ConnectionIssue
import io.github.yintamaa.lifeagent.mobile.Invite
import io.github.yintamaa.lifeagent.mobile.NearbyHub
import io.github.yintamaa.lifeagent.mobile.Routes
import android.content.ClipboardManager
import android.view.inputmethod.EditorInfo
import android.text.Editable
import android.text.TextWatcher
import android.text.InputFilter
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
    private var discovery: HubDiscovery? = null
    private var active = false
    private lateinit var nearby: LinearLayout
    private var choosing = false
    private var checking: Hub? = null
    private var managing = false
    private var manual = false
    private var selected: NearbyHub? = null
    private var preferCode = false
    private val notes by lazy { getSharedPreferences("local-hub-notes", MODE_PRIVATE) }
    private fun hubTitle(row: NearbyHub) = notes.getString(row.noteKey, null)?.takeIf { it.isNotBlank() } ?: row.title
    private var entry = ""
    private var relay = ""
    private val defaultRelay = Routes.relayRoot(BuildConfig.DEFAULT_RELAY)
    private var custom = false
    private var waiting: TextView? = null
    private var countdown: TextView? = null
    private var retryInvite: Invite? = null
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
        choosing = state?.getBoolean("choosing") ?: (previous.configured && !intent.getBooleanExtra(EXTRA_PAIR, false))
        manual = state?.getBoolean("manual") ?: false
        entry = state?.getString("entry") ?: ""
        if (state?.containsKey("discoveryId") == true) {
            selected = NearbyHub.restore(state.getString("discoveryId").orEmpty(), state.getString("origin").orEmpty(),
                state.getString("display").orEmpty(), state.getString("pin").orEmpty())
            preferCode = state.getBoolean("preferCode")
            if (selected == null) { manual = false; entry = "" }
        }
        relay = state?.getString("relay") ?: ""
        custom = state?.getBoolean("custom") ?: false
        render()
    }

    override fun onStart() {
        super.onStart()
        active = true
        browse()
    }

    override fun onStop() {
        active = false
        // A cancelled or backgrounded selection must never take effect later.
        if (checking != null) { checking = null; render() }
        discovery?.close()
        discovery = null
        super.onStop()
    }

    private fun browse() {
        if (!active || choosing || manual || enrollment != null || !::nearby.isInitialized) return
        discovery?.close()
        discovery = HubDiscovery(this) { rows, hint ->
            nearby.removeAllViews()
            if (rows.isEmpty()) {
                nearby.addView(TextView(this).apply {
                    setTextColor(muted)
                    textSize = 14f
                    gravity = Gravity.CENTER
                    text = hint
                }, MATCH_PARENT, WRAP_CONTENT)
            }
            rows.forEach { row ->
                val title = hubTitle(row)
                val suffix = if (rows.count { hubTitle(it) == title } > 1) " · " + row.origin.removePrefix("https://") else ""
                val method = if (row.pin.isEmpty()) "配对" else "免输码"
                action("$title\n${row.path.title} · $method$suffix", parent = nearby) {
                    retryInvite = null
                    preferCode = false
                    selected = row
                    entry = ""
                    manual = true
                    render()
                }
            }
            action("刷新附近的 Hub", plain = true, parent = nearby) { browse() }
        }.also { it.start() }
    }

    private fun layout(hero: Boolean) {
        discovery?.close()
        discovery = null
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
                    else -> 188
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

    private val switchHint get() = if (previous.pin.isEmpty())
        "旧版手填地址无法保存。连接成功将替换旧地址，请先保留草稿。"
    else "切到另一台电脑会保留原配对，暂停短信和通知采集。"

    private fun chooser(error: String) {
        label("切换工作台", 24, true)
        val others = try { prefs.savedHubs() } catch (_: Exception) {
            feedback("无法读取已保存的工作台，请返回后重试。")
            action("返回") { finish() }
            return
        }
        fun title(h: Hub): String {
            val name = notes.getString(h.pin, null) ?: h.title
            val similar = (others + previous).count { (notes.getString(it.pin, null) ?: it.title) == name }
            return if (similar > 1) "$name · ${h.pin.take(8)}" else name
        }
        label("${title(previous)} · 当前")
        if (error.isNotEmpty()) feedback(error)
        checking?.let { target ->
            label("正在连接${title(target)}…")
            action("取消") { checking = null; render() }
            return
        }
        if (!managing && previous.pin.isNotEmpty()) {
            action("本机备注", plain = true) { note(previous.pin, false) }
        }
        others.forEach { target ->
            if (managing) action("移除 " + title(target)) {
                android.app.AlertDialog.Builder(this).setTitle("移除${title(target)}？")
                    .setMessage("仅从这台手机移除。再次使用需重新配对。")
                    .setNegativeButton("取消", null).setPositiveButton("移除") { _, _ ->
                        try {
                            if (Outbox.get(this).count(target.queue) > 0) render("仍有待上传内容，请先切回该工作台完成上传。")
                            else { prefs.forgetSaved(target); managing = false; render() }
                        } catch (_: Exception) { render("未能移除，请重试。") }
                    }.show()
            } else action(title(target)) { visit(target) }
        }
        if (!managing) {
            if (prefs.smsEnabled || prefs.notifyEnabled) label("切换会暂停新采集，待上传内容保留在原工作台。", 14)
            action("添加工作台", primary = others.isEmpty()) { choosing = false; render() }
        }
        if (others.isNotEmpty()) action(if (managing) "完成" else "管理", plain = true) { managing = !managing; render() }
        action("保留当前连接", plain = true) { finish() }
    }

    private fun visit(target: Hub) {
        if (checking != null) return
        checking = target
        render()
        Thread {
            val result = runCatching { verifyWorkspace(target) }
            runOnUiThread {
                if (checking !== target || !active || isFinishing || isDestroyed) return@runOnUiThread
                checking = null
                result.onSuccess { enter(it, savedTarget = true) }.onFailure {
                    render(when {
                        it is PhonePaths.Revoked || it is PairError -> "授权已失效，请通过「添加工作台」重新配对。"
                        ConnectionIssue.identityFailure(it) -> "无法核实电脑身份，已保留当前工作台。"
                        else -> "暂时连不上${target.title}，请点名称重试。"
                    })
                }
            }
        }.start()
    }

    private fun render(error: String = "") {
        layout(!manual && !previous.configured && error.isEmpty())
        if (choosing) { chooser(error); return }
        if (manual) {
            manualEntry(error)
            return
        }
        label(if (previous.configured) "添加工作台" else "你好，我是小刺", 28, true)
        label("选择要连接的电脑。同账号 Tailscale 设备可直接连接。", 15)
        if (previous.configured) label(switchHint, 14)
        if (error.isNotEmpty()) feedback(error)
        space(16)
        retryInvite?.let { saved -> action("重试连接", true) { start(saved) } }
        nearby = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(nearby, MATCH_PARENT, WRAP_CONTENT)
        browse()
        action("扫码连接", retryInvite == null) {
            retryInvite = null
            when {
                !packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) -> useCode()
                checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> scanHub()
                else -> requestPermissions(arrayOf(Manifest.permission.CAMERA), CAMERA_REQUEST)
            }
        }
        action("输入配对码或粘贴邀请") { retryInvite = null; manual = true; render() }
        label("用手机流量时，连接两端的 Tailscale，或在电脑选「跨网连接」。", 14)
        if (previous.configured) {
            val cancel = if (intent.getBooleanExtra(EXTRA_REVOKED, false)) "取消" else "保留当前连接"
            action(cancel, plain = true) { finish() }
        }
        action(updateLabel, plain = true) { checkUpdates(dark) }
    }

    private fun EditText.afterChange(block: (String) -> Unit) {
        addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
            override fun afterTextChanged(s: Editable?) = block(s.toString())
        })
    }

    private fun note(key: String, temporary: Boolean) {
        val field = EditText(this).apply {
            isSingleLine = true
            hint = "本机备注"
            setText(notes.getString(key, ""))
            setSelectAllOnFocus(true)
            filters = arrayOf(InputFilter.LengthFilter(96))
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        }
        android.app.AlertDialog.Builder(this).setTitle("本机备注")
            .setMessage(if (temporary) "仅保存在本机，临时标记变化后请重新备注。" else "仅保存在本机，留空可清除。")
            .setView(field).setNegativeButton("取消", null).setPositiveButton("保存") { _, _ ->
                val name = NearbyHub.clean(field.text.toString())
                if (name.isEmpty() && field.text.isNotBlank()) {
                    render("请使用 48 个字以内的单行备注。")
                } else {
                    notes.edit().putString(key, name.ifEmpty { null }).apply()
                    render()
                }
            }.show()
    }

    private fun manualEntry(error: String) {
        val row = selected
        if (row != null) {
            label("连接 " + hubTitle(row), 24, true)
            label("${row.path.title} · ${row.origin.removePrefix("https://")} · 标记 ${row.label}", 14)
            if (hubTitle(row) != row.title) label(row.title, 14)
            action("本机备注", plain = true) { note(row.noteKey, row.pin.isEmpty()) }
            val personal = row.personalInvite()
            if (personal != null && !preferCode) {
                label("同账号验证通过后就能连接，无需在电脑上操作。手机可查看消息和会话、派发任务并审批，不含管理权限。", 15)
                if (previous.configured) label(switchHint, 14)
                if (error.isNotEmpty()) feedback(error)
                action("确认连接", true) { start(personal) }
                action("改用配对码") { preferCode = true; render() }
                action("返回选择 Hub", plain = true) { leaveEntry() }
                return
            }
            label("在这台电脑的「设备配对」中生成配对码，输入 ${row.path.title} 的 12 位直连码。", 15)
        } else {
            label("输入配对码", 24, true)
            label("输入电脑显示的 12 位直连码或 9 位匹配码，也可以粘贴跨网邀请。", 15)
        }
        space(8)
        val input = EditText(this).apply {
            id = android.R.id.edit
            hint = if (row == null) "配对码或邀请" else "12 位直连码"
            typeface = Typeface.MONOSPACE
            gravity = Gravity.CENTER
            setTextColor(ink)
            setHintTextColor(muted)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            isSingleLine = true
            minHeight = dp(56)
            // The envelope is case sensitive. Never let the IME capitalize it.
            filters = arrayOf(InputFilter.LengthFilter(2049))
            setText(entry)
            setSelection(text.length)
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            imeOptions = EditorInfo.IME_ACTION_GO or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
            setOnEditorActionListener { _, _, _ -> submit(text.toString(), false); true }
        }
        val summary = TextView(this).apply {
            gravity = Gravity.CENTER
            textSize = 19f
            minHeight = dp(56)
            typeface = Typeface.MONOSPACE
            setTextColor(ink)
        }
        val paste = Button(this).apply {
            minWidth = dp(64)
            minHeight = dp(48)
            textSize = 15f
            setTextColor(ink)
            background = RippleDrawable(android.content.res.ColorStateList.valueOf(0x30888888), rounded(soft), rounded(ink))
        }
        column.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(input, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(summary, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(paste, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { marginStart = dp(8) })
        }, MATCH_PARENT, WRAP_CONTENT)
        val guidance = label("", 14)
        val toggle = CheckBox(this).apply {
            text = "使用自建中继"
            setTextColor(ink)
            minHeight = dp(48)
            isChecked = custom
        }
        column.addView(toggle)
        val server = EditText(this).apply {
            hint = "中继 HTTPS 地址"
            contentDescription = "公网中继地址"
            setTextColor(ink)
            setHintTextColor(muted)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            isSingleLine = true
            minHeight = dp(52)
            filters = arrayOf(InputFilter.LengthFilter(513))
            setText(relay)
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            imeOptions = EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { _, _, _ -> submit(entry, false); true }
        }
        column.addView(server, MATCH_PARENT, WRAP_CONTENT)
        val issue = feedback(error)
        server.afterChange { relay = it; issue.visibility = View.GONE }
        if (error == cameraHint) issue.setTextColor(muted)
        fun updateRelay() {
            val envelope = row == null && entry.trim().startsWith(Invite.RELAY_PREFIX)
            val parsed = if (envelope) Invite.parse(entry) else null
            input.visibility = if (parsed == null) View.VISIBLE else View.GONE
            summary.visibility = if (parsed == null) View.GONE else View.VISIBLE
            summary.text = parsed?.code?.chunked(3)?.joinToString(" ")
            summary.contentDescription = parsed?.code?.toList()?.joinToString(" ")
            paste.text = if (parsed == null) "粘贴" else "清除"
            paste.contentDescription = if (row != null) "粘贴配对码" else if (parsed == null) "粘贴邀请" else "清除邀请"
            if (parsed != null && input.isAttachedToWindow) {
                getSystemService(android.view.inputmethod.InputMethodManager::class.java)
                    .hideSoftInputFromWindow(input.windowToken, 0)
            }
            val short = row == null && Invite.matchCode(entry) != null
            val address = short && (defaultRelay == null || custom)
            toggle.visibility = if (short && defaultRelay != null) View.VISIBLE else View.GONE
            server.visibility = if (address) View.VISIBLE else View.GONE
            guidance.text = when {
                parsed != null -> "跨网邀请 · " + parsed.origin.removePrefix("https://")
                envelope -> "邀请不完整，请重新复制。"
                address && defaultRelay == null -> "此版本没有默认中继。可粘贴电脑复制的完整邀请，或在下方填写自建中继地址。"
                address -> "填写电脑上的中继地址。无需注册密钥。"
                short -> "默认中继 · " + defaultRelay?.removePrefix("https://")
                else -> ""
            }
            guidance.visibility = if (guidance.text.isEmpty()) View.GONE else View.VISIBLE
        }
        input.afterChange {
            entry = it
            issue.visibility = View.GONE
            updateRelay()
        }
        toggle.setOnCheckedChangeListener { _, enabled ->
            custom = enabled
            issue.visibility = View.GONE
            updateRelay()
        }
        updateRelay()
        action("请求配对", true) { submit(entry, false) }
        paste.setOnClickListener {
            if (summary.visibility == View.VISIBLE) {
                input.setText("")
                input.requestFocus()
                return@setOnClickListener
            }
            // Reading the clipboard is always a deliberate action.
            val clip = runCatching { getSystemService(ClipboardManager::class.java).primaryClip }.getOrNull()
            val value = if (clip != null && clip.itemCount == 1) clip.getItemAt(0).text?.toString()?.trim() else null
            if (value != null && (if (row != null) Invite.parse(value)?.code?.length == 12
                    else Invite.parse(value) != null || Invite.matchCode(value) != null)) {
                input.setText(value)
                input.setSelection(value.length)
            } else {
                issue.setTextColor(color("#A1392C", "#FFB0A3"))
                issue.text = if (row != null) "请复制这台电脑的 12 位直连码。" else "没有找到配对邀请。请在电脑上点「复制邀请」。"
                issue.visibility = View.VISIBLE
            }
        }
        action(if (row != null) "返回选择 Hub" else "返回", plain = true) { leaveEntry() }
    }

    private fun leaveEntry() {
        if (selected != null) entry = ""
        selected = null
        manual = false
        render()
    }

    private fun feedback(error: String) = label(error, 14).apply {
        setTextColor(color("#A1392C", "#FFB0A3"))
        accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        if (error.isEmpty()) visibility = View.GONE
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
        render(cameraHint)
    }

    companion object {
        const val EXTRA_PAIR = "pair_new"
        const val EXTRA_REVOKED = "previous_authorization_revoked"
        private const val CAMERA_REQUEST = 381
        private const val cameraHint = "无需相机权限，直接输入电脑显示的配对码即可。"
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
        val target = if (custom || defaultRelay == null) relay else defaultRelay
        selected?.let { row ->
            val direct = Invite.parse(value)
            when {
                direct == null || direct.code.length != 12 -> render("请输入所选电脑显示的 12 位直连码。")
                !row.accepts(direct) -> render("配对码与所选 Hub 或线路不符。请核对电脑和网络，或返回重选。")
                else -> start(direct)
            }
            return
        }
        val invite = Invite.parse(value, qr, target)
        if (invite == null) {
            render(when {
                qr -> "请扫描电脑工作台显示的配对码，下载页二维码只能用来安装。"
                Invite.matchCode(value) != null -> "请粘贴完整跨网邀请，或核对中继的 HTTPS 根地址。"
                value.filterNot { it.isWhitespace() }.matches(Regex("[0-9]{8}")) -> "8 位确认数字要在电脑上输入。请在这里填写电脑生成的配对码。"
                else -> "请核对 12 位配对码、9 位匹配码或完整跨网邀请。"
            })
            return
        }
        start(invite)
    }

    private fun start(invite: Invite) {
        if (enrollment != null) return
        retryInvite = null
        val attempt = Enrollment(invite, prefs.deviceName)
        enrollment = attempt
        progress("正在连接电脑…")
        Thread {
            try {
                val digits = attempt.begin()
                val end = SystemClock.elapsedRealtime() + attempt.remaining * 1000L
                val verifying = attempt.confirmation == Invite.Confirmation.VERIFYING
                post(attempt) {
                    progress(if (verifying) "正在连接工作台…" else "在电脑上确认", digits)
                    tick(attempt, end)
                }
                var immediately = verifying
                while (SystemClock.elapsedRealtime() < end && enrollment === attempt) {
                    if (!immediately) Thread.sleep((end - SystemClock.elapsedRealtime()).coerceIn(1L, 1200L))
                    immediately = false
                    if (enrollment !== attempt) break
                    val hub = try {
                        attempt.poll()
                    } catch (e: java.io.IOException) {
                        if (e is PhonePaths.Revoked) throw PairError("这台手机的授权已失效，请重新配对。")
                        if (ConnectionIssue.identityFailure(e)) throw e
                        post(attempt) { waiting?.text = "连接暂时中断，正在重连。无需重新扫码。" }
                        continue
                    }
                    if (hub == null) {
                        post(attempt) { waiting?.text = if (verifying) "正在验证连接…" else "等待电脑允许配对" }
                        continue
                    }
                    post(attempt) { enter(hub) }
                    return@Thread
                }
                attempt.cancel()
                post(attempt) { fail("等待已超时，请重新发起配对。") }
            } catch (e: Exception) {
                attempt.cancel()
                post(attempt) {
                    val identity = ConnectionIssue.identityFailure(e)
                    if (!manual && e is java.io.IOException && !identity) retryInvite = invite
                    fail(when {
                        e is PairError -> e.message.orEmpty()
                        invite.personal -> "无法核实这台电脑。请检查 Tailscale 后重新选择，或改用配对码。"
                        identity -> "无法核实工作台身份，请在电脑重新生成配对码。"
                        else -> if (invite.code.length == 9) "未连上电脑。请确认电脑的中继在线、邀请未过期，再试一次。"
                            else "未连上电脑。请连接同一网络，或在电脑选「跨网连接」重新扫码。"
                    })
                }
            }
        }.start()
    }

    private fun tick(attempt: Enrollment, end: Long) {
        if (enrollment !== attempt || isFinishing || isDestroyed) return
        val seconds = ((end - SystemClock.elapsedRealtime() + 999) / 1000).coerceAtLeast(0)
        countdown?.text = if (seconds > 0) "剩余 ${seconds / 60} 分 ${seconds % 60} 秒" else "正在核对结果…"
        if (seconds > 0) countdown?.postDelayed({ tick(attempt, end) }, 1000)
    }

    private fun progress(title: String, digits: String? = null) {
        layout(false)
        label(title, 25, true)
        if (digits != null) {
            enrollment?.let { label(listOfNotNull(it.name.takeIf(String::isNotBlank), it.selected?.title).joinToString(" · "), 14) }
            val verifying = enrollment?.confirmation == Invite.Confirmation.VERIFYING
            if (verifying) {
                column.addView(ProgressBar(this))
            } else if (digits.isEmpty()) {
                label("无需输码。请到这台电脑的「设备配对」核对手机名称，点「允许配对」。", 16)
            } else {
                label("在自己的电脑上输入下方数字，点「允许配对」。", 16)
                space(12)
                label(digits.chunked(4).joinToString("  "), 30, true).apply {
                    contentDescription = digits.toList().joinToString(" ")
                    typeface = Typeface.MONOSPACE
                    setSingleLine()
                    setAutoSizeTextTypeUniformWithConfiguration(16, 30, 1, android.util.TypedValue.COMPLEX_UNIT_SP)
                }
            }
            countdown = label("", 14)
            waiting = label(if (verifying) "正在验证连接…" else "等待电脑允许配对", 14).apply {
                accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            }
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

    private fun enter(hub: Hub, savedTarget: Boolean = false) {
        if (prefs.hub != previous) { finish(); return }
        val saved = try {
            if (previous.configured && previous.pin.isEmpty() && Outbox.get(this).count(previous.queue) > 0) {
                fail("旧版地址还有待上传内容，请等上传完成再换工作台。")
                return
            }
            prefs.selectHub(previous, hub, savedTarget)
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
            Status.lastUploadError = ""
            Status.lastUploadAt = 0L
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
            manual -> leaveEntry()
            checking != null -> { checking = null; render() }
            managing -> { managing = false; render() }
            previous.configured && !choosing && !intent.getBooleanExtra(EXTRA_PAIR, false) -> { choosing = true; render() }
            previous.configured -> finish()
            else -> finishAffinity()
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        selected?.let {
            out.putString("discoveryId", it.id)
            out.putString("origin", it.origin)
            out.putString("display", it.display)
            out.putString("pin", it.pin)
            out.putBoolean("preferCode", preferCode)
        }
        out.putBoolean("choosing", choosing)
        out.putBoolean("manual", manual)
        out.putString("relay", relay.take(512))
        out.putBoolean("custom", custom)
        if (entry.length <= 2048) out.putString("entry", entry)
        super.onSaveInstanceState(out)
    }

    private fun space(height: Int) = column.addView(View(this), MATCH_PARENT, dp(height))
    private fun rounded(fill: Int) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(16).toFloat()
    }

    private fun label(value: String, size: Int = 16, bold: Boolean = false): TextView {
        val view = TextView(this).apply {
            text = value
            textSize = size.toFloat()
            setTextColor(if (bold) ink else muted)
            if (bold) setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
            val pad = dp(6)
            setPadding(pad, pad, pad, pad)
            setLineSpacing(dp(3).toFloat(), 1f)
        }
        column.addView(view, MATCH_PARENT, WRAP_CONTENT)
        return view
    }

    private fun action(title: String, primary: Boolean = false, plain: Boolean = false, parent: LinearLayout = column, run: () -> Unit) {
        parent.addView(Button(this).apply {
            text = if ('\n' in title) android.text.SpannableString(title).apply {
                val end = title.indexOf('\n')
                setSpan(android.text.style.StyleSpan(Typeface.BOLD), 0, end, 0)
                setSpan(android.text.style.RelativeSizeSpan(0.85f), end + 1, title.length, 0)
            } else title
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

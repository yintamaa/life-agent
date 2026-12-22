package io.github.yintamaa.lifeagent

import android.app.Activity
import android.app.AlertDialog
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.BaseAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.ScrollView
import android.widget.TextView
import io.github.yintamaa.lifeagent.approvals.ApprovalInbox
import io.github.yintamaa.lifeagent.approvals.ApprovalInbox.Decision
import io.github.yintamaa.lifeagent.approvals.ApprovalInbox.Item
import io.github.yintamaa.lifeagent.approvals.ApprovalInbox.Reply
import io.github.yintamaa.lifeagent.approvals.ApprovalInbox.Screen
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executor
import java.util.concurrent.Executors

/** Internal, explicit launch only. Takes no approval or connection information from intents. */
class NativeApprovalsActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var status: TextView
    private lateinit var refresh: Button
    private val handler = Handler(Looper.getMainLooper())
    private var inbox: ApprovalInbox? = null
    private var restoreWarning = false
    private var prompt: AlertDialog? = null
    private var reviewing: Decision? = null
    private val deadline = Runnable { inbox?.expire() }
    private val time = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss z").withZone(ZoneId.systemDefault())
    private var rows = emptyList<Item>()
    private val adapter = object : BaseAdapter() {
        override fun getCount() = rows.size
        override fun getItem(position: Int) = rows[position]
        override fun getItemId(position: Int) = position.toLong()
        override fun getView(position: Int, convertView: View?, parent: ViewGroup) = row(getItem(position))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        usePhoneTheme()
        super.onCreate(savedInstanceState)
        actionBar?.elevation = 0f
        prefs = Prefs(applicationContext)
        title = "待我审批"
        actionBar?.setDisplayHomeAsUpEnabled(true)
        inbox = lastNonConfigurationInstance as? ApprovalInbox
        restoreWarning = inbox == null && savedInstanceState?.getBoolean(VERIFY_DELIVERY) == true
        status = label("", 15f).apply { accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        refresh = button("刷新") { load() }
        setContentView(column().apply {
            addView(LinearLayout(context).apply {
                gravity = android.view.Gravity.CENTER_VERTICAL
                addView(status, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
                addView(refresh)
            })
            addView(ListView(context).apply {
                itemsCanFocus = true
                adapter = this@NativeApprovalsActivity.adapter
            },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        })
    }

    override fun onNavigateUp(): Boolean {
        finish()
        return true
    }

    override fun onRetainNonConfigurationInstance() = inbox

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putBoolean(VERIFY_DELIVERY, restoreWarning || inbox?.screen?.verifyDelivery == true)
    }

    override fun onStart() {
        super.onStart()
        load(resuming = true)
    }

    override fun onStop() {
        dismissPrompt()
        handler.removeCallbacks(deadline)
        inbox?.onChange = null
        super.onStop()
    }

    private fun load(resuming: Boolean = false) {
        val old = inbox
        if (old == null || !old.isCurrent()) {
            old?.onChange = null
            inbox = null
            val hub = prefs.hub
            if (!hub.configured) {
                render(Screen(error = "请先在设置中连接 hub，再重新加载。"))
                return
            }
            inbox = ApprovalInbox(HubApprovals(prefs, hub), worker, main).also {
                if (restoreWarning) it.restoreUncertainDelivery()
                restoreWarning = false
            }
        }
        val current = inbox ?: return
        current.onChange = ::render
        if (resuming) render(current.screen)
        current.refresh(resuming)
    }

    private fun render(state: Screen) {
        rows = state.items
        if (reviewing != null && rows.none { it === reviewing?.item }) dismissPrompt()
        adapter.notifyDataSetChanged()
        val summary = when {
            state.error.isNotEmpty() -> state.error
            state.busy -> state.progress
            rows.isEmpty() -> "暂无待审批操作"
            rows.size == 200 -> "显示最近 200 条待审批操作"
            else -> "${rows.size} 条待审批操作"
        }
        status.text = listOf(state.notice, summary).filter { it.isNotEmpty() }.joinToString("\n")
        refresh.isEnabled = !state.busy
        refresh.text = if (state.error.isEmpty()) "刷新" else "重新加载"
        handler.removeCallbacks(deadline)
        rows.minOfOrNull { it.expires }?.let {
            handler.postDelayed(deadline, Duration.between(Instant.now(), it).toMillis().coerceAtLeast(1))
        }
    }

    private fun row(item: Item) = column().apply {
        addView(label(item.tool, 18f).apply { setTypeface(typeface, Typeface.BOLD) })
        addView(label(item.source, 15f))
        if (item.input.isNotBlank()) addView(label(item.input, 16f).apply { typeface = Typeface.MONOSPACE })
        if (item.caution.isNotEmpty()) addView(label(item.caution, 15f))
        addView(label(item.contextText(time), 14f))
        addView(LinearLayout(context).apply {
            addView(button("拒绝…") { ask(item, false) }, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
            addView(button("批准…") { ask(item, true) }.apply { isEnabled = item.canApprove },
                LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))
        })
    }

    private fun ask(item: Item, allow: Boolean) {
        val current = inbox ?: return
        val choice = current.review(item, allow) ?: return
        reviewing = choice
        val check = if (choice.canConfirm(false)) null else CheckBox(this).apply {
            text = "我已核对这是本次要执行的完整命令"
            minHeight = dp(48)
        }
        val builder = AlertDialog.Builder(this).setTitle("确认${choice.verb}这次操作？")
        val message = choice.message(time)
        if (check == null) {
            builder.setMessage(message)
        } else {
            builder.setView(ScrollView(this).apply {
                addView(column().apply {
                    addView(label(message, 16f))
                    addView(check)
                })
            })
        }
        val dialog = builder
            .setNegativeButton("取消") { _, _ -> current.cancel(choice) }
            .setPositiveButton("确认${choice.verb}") { _, _ ->
                current.confirm(choice, commandChecked = check?.isChecked == true)
            }
            .setOnDismissListener {
                current.cancel(choice) // Includes back and outside taps.
                if (reviewing === choice) {
                    reviewing = null
                    prompt = null
                }
            }
            .show()
        prompt = dialog
        if (check != null) {
            val confirm = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            confirm.isEnabled = false
            check.setOnCheckedChangeListener { _, checked -> confirm.isEnabled = choice.canConfirm(checked) }
        }
    }

    private fun dismissPrompt() {
        reviewing?.let { inbox?.cancel(it) }
        reviewing = null
        prompt?.dismiss()
        prompt = null
    }

    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(12), dp(8), dp(12), dp(8))
    }

    private fun label(value: String, size: Float) = TextView(this).apply {
        setTextAppearance(android.R.style.TextAppearance_Material_Body1)
        text = value
        textSize = size
        setPadding(0, dp(4), 0, dp(4))
    }

    private fun button(value: String, click: () -> Unit) = Button(this, null, 0, R.style.PhoneAction).apply {
        text = value
        minHeight = dp(48)
        setOnClickListener { click() }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    private class HubApprovals(private val prefs: Prefs, private val hub: Hub) : ApprovalInbox.Client {
        private val client = HubClient.from(hub)
        override fun isCurrent() = prefs.hub == hub
        override fun get(path: String) = client.get(path).let { Reply(it.code, it.body) }
        override fun post(path: String, body: String) = client.postJson(path, body).let { Reply(it.code, it.body) }
    }

    companion object {
        private const val VERIFY_DELIVERY = "approval_verify_delivery"
        // A newly opened page reads after any previously confirmed write finishes.
        private val worker = Executors.newSingleThreadExecutor()
        private val main = Executor { Handler(Looper.getMainLooper()).post(it) }
    }
}

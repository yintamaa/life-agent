package io.github.yintamaa.lifeagent

import android.app.Activity
import android.content.Intent
import android.graphics.drawable.Drawable
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.ViewGroup
import android.widget.BaseAdapter
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView

/** Choose which apps' notifications are collected. */
class AppPickerActivity : Activity() {
    private class App(val pkg: String, val label: String, val icon: Drawable?)

    private lateinit var prefs: Prefs
    private val selected = HashSet<String>()
    private var all: List<App> = emptyList()
    private var shown: List<App> = emptyList()
    private lateinit var adapter: BaseAdapter

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        actionBar?.setDisplayHomeAsUpEnabled(true)
        prefs = Prefs(this)
        selected += prefs.allowedPackages ?: NotifyFilter.DEFAULT_PACKAGES

        val pm = packageManager
        val launch = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        all = pm.queryIntentActivities(launch, 0)
            .map { it.activityInfo.packageName }
            .distinct()
            .filter { it != packageName && it !in NotifyFilter.NEVER }
            .map { pkg ->
                val ai = pm.getApplicationInfo(pkg, 0)
                App(pkg, pm.getApplicationLabel(ai).toString(), try { pm.getApplicationIcon(ai) } catch (e: Exception) { null })
            }
            .sortedWith(compareBy<App>({ it.pkg !in selected }, { it.label }))
        shown = all

        val search = EditText(this).apply { hint = "搜索 App" }
        val list = ListView(this)
        adapter = object : BaseAdapter() {
            override fun getCount() = shown.size
            override fun getItem(position: Int) = shown[position]
            override fun getItemId(position: Int) = position.toLong()
            override fun getView(position: Int, convertView: View?, parent: ViewGroup): View {
                val app = shown[position]
                val row = (convertView as? LinearLayout) ?: newRow()
                val icon = row.getChildAt(0) as ImageView
                val label = row.getChildAt(1) as TextView
                val box = row.getChildAt(2) as CheckBox
                icon.setImageDrawable(app.icon)
                label.text = app.label
                box.setOnCheckedChangeListener(null)
                box.isChecked = app.pkg in selected
                box.setOnCheckedChangeListener { _, on -> if (on) selected += app.pkg else selected -= app.pkg }
                row.setOnClickListener { box.toggle() }
                return row
            }
        }
        list.adapter = adapter
        search.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                val q = s?.toString()?.trim().orEmpty()
                shown = if (q.isEmpty()) all else all.filter { it.label.contains(q, true) || it.pkg.contains(q, true) }
                adapter.notifyDataSetChanged()
            }
        })

        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(8), dp(16), 0)
            addView(search)
            addView(list, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f))
        })
    }

    private fun newRow() = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        setPadding(0, dp(8), 0, dp(8))
        gravity = android.view.Gravity.CENTER_VERTICAL
        addView(ImageView(context), LinearLayout.LayoutParams(dp(36), dp(36)))
        addView(TextView(context).apply { textSize = 15f; setPadding(dp(12), 0, 0, 0) },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        addView(CheckBox(context).apply { isFocusable = false })
    }

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    override fun onPause() {
        super.onPause()
        prefs.allowedPackages = HashSet(selected)
    }

    override fun onNavigateUp(): Boolean {
        finish()
        return true
    }
}

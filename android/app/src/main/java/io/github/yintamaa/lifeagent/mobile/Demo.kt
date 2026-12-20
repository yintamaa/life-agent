package io.github.yintamaa.lifeagent.mobile

/** Local approval example. Sending preserves exactly the draft that was reviewed. */
enum class Demo(val title: String, private val revised: Boolean = false) {
    INBOX("今天有一条待办"),
    DRAFT("回复待确认"),
    REVISED("小刺已补充时间", true),
    SENT("已模拟发送"),
    SENT_REVISED("已模拟发送", true);

    val draft: String? get() {
        if (this == INBOX) return null
        val deadline = if (revised) "今晚六点前" else ""
        return "我会${deadline}整理升级和断网两项风险，附上复现步骤和恢复方案。"
    }

    fun send() = when (this) {
        DRAFT -> SENT
        REVISED -> SENT_REVISED
        else -> this
    }
}

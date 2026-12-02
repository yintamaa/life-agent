package io.github.yintamaa.lifeagent

/**
 * Incremental parser for text/event-stream (the subset the hub sends:
 * id, event, data, retry and comments). Feed it lines without the newline.
 */
class SseParser(private val onEvent: (id: String, event: String, data: String) -> Unit) {
    private var id = ""
    private var event = ""
    private val data = StringBuilder()

    /** Last id seen, kept across events like EventSource's lastEventId. */
    var lastId = ""
        private set

    /** Server-requested reconnect delay, or -1. */
    var retryMs = -1L
        private set

    fun line(raw: String) {
        if (raw.isEmpty()) {
            dispatch()
            return
        }
        if (raw.startsWith(":")) return // comment / keep-alive
        val i = raw.indexOf(':')
        val field = if (i < 0) raw else raw.substring(0, i)
        var value = if (i < 0) "" else raw.substring(i + 1)
        if (value.startsWith(" ")) value = value.substring(1)
        when (field) {
            "id" -> id = value
            "event" -> event = value
            "data" -> {
                if (data.isNotEmpty()) data.append('\n')
                data.append(value)
            }
            "retry" -> value.toLongOrNull()?.let { retryMs = it }
        }
    }

    private fun dispatch() {
        if (id.isNotEmpty()) lastId = id
        if (event.isNotEmpty() || data.isNotEmpty()) {
            onEvent(lastId, event.ifEmpty { "message" }, data.toString())
        }
        id = ""
        event = ""
        data.setLength(0)
    }
}

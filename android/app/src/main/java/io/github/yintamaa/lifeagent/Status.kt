package io.github.yintamaa.lifeagent

/** Live state shown on the settings screen (process-local, not persisted). */
object Status {
    class Stream(val hub: Hub, val target: String)
    @Volatile var stream: Stream? = null
    fun streamFor(hub: Hub) = stream?.takeIf { it.hub == hub }
    @Volatile var rejected: Hub? = null
    @Volatile var remindersUnavailable: Hub? = null
    @Volatile var lastUploadAt = 0L
    @Volatile var lastUploadError = ""
    @Volatile var uploadedTotal = 0L
}

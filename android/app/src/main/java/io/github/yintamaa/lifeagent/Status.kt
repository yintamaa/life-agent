package io.github.yintamaa.lifeagent

/** Live state shown on the settings screen (process-local, not persisted). */
object Status {
    @Volatile var streamConnected = false
    @Volatile var streamError = ""
    @Volatile var lastUploadAt = 0L
    @Volatile var lastUploadError = ""
    @Volatile var uploadedTotal = 0L
}

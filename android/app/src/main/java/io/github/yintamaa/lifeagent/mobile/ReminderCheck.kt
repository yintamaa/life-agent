package io.github.yintamaa.lifeagent.mobile

/** Preflight is scoped to the current phone. A Hub's subscriber count never
 * proves that Android accepted a particular notification. */
enum class ReminderCheck {
    APP_BLOCKED, APPROVAL_BLOCKED, TASK_BLOCKED, DISCONNECTED, LEGACY, READY;

    companion object {
        fun next(app: Boolean, approvals: Boolean, tasks: Boolean, target: String?): ReminderCheck = when {
            !app -> APP_BLOCKED
            !approvals -> APPROVAL_BLOCKED
            !tasks -> TASK_BLOCKED
            target == null -> DISCONNECTED
            target.isBlank() -> LEGACY
            else -> READY
        }

        fun received(expected: String, posted: String?): Boolean =
            expected.isNotBlank() && expected == posted
    }
}

package io.github.yintamaa.lifeagent

import io.github.yintamaa.lifeagent.mobile.ReminderCheck
import org.junit.Assert.*
import org.junit.Test

class ReminderCheckTest {
    @Test fun connectedButBlocked() {
        assertEquals(ReminderCheck.APP_BLOCKED, ReminderCheck.next(false, true, true, "live"))
        assertEquals(ReminderCheck.APP_BLOCKED, ReminderCheck.next(false, false, false, null))
        assertEquals(ReminderCheck.APPROVAL_BLOCKED, ReminderCheck.next(true, false, true, "live"))
        assertEquals(ReminderCheck.TASK_BLOCKED, ReminderCheck.next(true, true, false, "live"))
    }

    @Test fun missingConnectionIsNotPermissionToBroadcast() {
        assertEquals(ReminderCheck.DISCONNECTED, ReminderCheck.next(true, true, true, null))
        assertEquals(ReminderCheck.LEGACY, ReminderCheck.next(true, true, true, ""))
        assertEquals(ReminderCheck.READY, ReminderCheck.next(true, true, true, "live"))
    }

    @Test fun onlyThisTestCounts() {
        assertFalse(ReminderCheck.received("", ""))
        assertFalse(ReminderCheck.received("current", null))
        assertFalse(ReminderCheck.received("current", "earlier"))
        assertTrue(ReminderCheck.received("current", "current"))
    }
}

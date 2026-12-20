package io.github.yintamaa.lifeagent.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class ReceiverStateTest {
    @Test fun independentOfReminders() {
        assertEquals(ReceiverState.OFF, ReceiverState.from(200, """{"ingest":false,"stream":true}"""))
        assertEquals(ReceiverState.ON, ReceiverState.from(200, """{"stream":false,"ingest":true}"""))
        assertEquals(ReceiverState.REVOKED, ReceiverState.from(401, ""))
        assertEquals(ReceiverState.UNKNOWN, ReceiverState.from(503, """{"ingest":true}"""))
        for (body in listOf("{}", "<html>", """{"ingest":"true"}""", """{"ingest":1}"""))
            assertEquals(ReceiverState.UNKNOWN, ReceiverState.from(200, body))
    }
}

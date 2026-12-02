package io.github.yintamaa.lifeagent

import org.junit.Assert.assertEquals
import org.junit.Test

class SseParserTest {
    private fun parse(vararg lines: String): Pair<List<Triple<String, String, String>>, SseParser> {
        val out = ArrayList<Triple<String, String, String>>()
        val p = SseParser { id, ev, data -> out.add(Triple(id, ev, data)) }
        lines.forEach(p::line)
        return out to p
    }

    @Test fun hubStream() {
        val (events, p) = parse(
            "retry: 5000", "id: 17-0", "event: hello", "data: {}", "",
            ": ping", "",
            "id: 17-1", "event: notify", "data: {\"title\":\"需要审批\"}", "",
        )
        assertEquals(listOf(Triple("17-0", "hello", "{}"), Triple("17-1", "notify", "{\"title\":\"需要审批\"}")), events)
        assertEquals("17-1", p.lastId)
        assertEquals(5000L, p.retryMs)
    }

    @Test fun multiLineDataAndDefaultEvent() {
        val (events, _) = parse("data: a", "data: b", "")
        assertEquals(listOf(Triple("", "message", "a\nb")), events)
    }

    @Test fun idPersistsAcrossEventsWithoutId() {
        val (events, _) = parse("id: 1", "data: x", "", "data: y", "")
        assertEquals("1", events[1].first)
    }

    @Test fun commentsAndBlankLinesAlone() {
        val (events, _) = parse(": ping", "", "", "")
        assertEquals(0, events.size)
    }
}

class UploaderReceiptTest {
    @Test fun receipt() {
        org.junit.Assert.assertTrue(Uploader.isReceipt("{\"stored\":3,\"skipped\":1}", 4))
        org.junit.Assert.assertFalse("partial", Uploader.isReceipt("{\"stored\":3,\"skipped\":0}", 4))
        org.junit.Assert.assertFalse("missing skipped", Uploader.isReceipt("{\"stored\":4}", 4))
        org.junit.Assert.assertFalse("null", Uploader.isReceipt("{\"stored\":null,\"skipped\":0}", 0))
        org.junit.Assert.assertFalse("html", Uploader.isReceipt("<html>login</html>", 1))
    }

    @Test fun hubError() {
        org.junit.Assert.assertTrue(Uploader.isHubError("{\"error\":\"bad json\",\"reject\":true}"))
        org.junit.Assert.assertFalse("a proxy's JSON error", Uploader.isHubError("{\"error\":\"bad request\"}"))
        org.junit.Assert.assertFalse(Uploader.isHubError("<html>400 Bad Request</html>"))
    }
}

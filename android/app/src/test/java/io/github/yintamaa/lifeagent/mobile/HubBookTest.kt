package io.github.yintamaa.lifeagent.mobile

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class HubBookTest {
    private val a = Hub("https://10.0.0.1:32160", "c".repeat(64), 4, "a".repeat(64), "Mac")
    private val b = Hub("https://10.0.0.2:32160", "d".repeat(64), 0, "b".repeat(64), "Mac")

    @Test fun oldSettingsSurviveSwitchRestartAndReturn() {
        val migrated = Hub.decode(a.json().apply { remove("draft"); remove("queue") }, 9)
        val first = HubBook.load(migrated, "[]", 9)
        val changed = first.select(b, false)
        assertEquals(10, changed.current.draft)
        assertEquals(5, changed.current.queue)
        val restored = HubBook.load(Hub.decode(JSONObject(changed.current.json().toString())), changed.encodeOthers(), 10)
        val next = restored.select(restored.others.single(), true)
        assertEquals(9, next.current.draft)
        assertEquals(4, next.current.queue)
        assertEquals(6, next.current.gen)
        assertEquals(b.pin, next.others.single().pin)
        assertEquals(10, next.select(next.others.single(), true).current.draft)
        assertEquals(11, next.select(a.copy(token = "f".repeat(64)), false).current.draft)
    }

    @Test fun rePairRotatesDraftAndActionWithoutReassigningPendingItems() {
        val book = HubBook(a, emptyList(), 0)
        val renewed = book.select(a.copy(token = b.token), false)
        assertEquals(5, renewed.current.gen)
        assertEquals(a.queue, renewed.current.queue)
        assertNotEquals(a.draft, renewed.current.draft)
        assertTrue(renewed.others.isEmpty())
        val second = renewed.select(b, false)
        assertNotEquals(a.queue, second.current.queue)
        assertThrows(IllegalArgumentException::class.java) { second.select(a, true) }
        assertThrows(ArithmeticException::class.java) { HubBook(a.copy(gen = Int.MAX_VALUE), emptyList(), 1).select(b, false) }
    }

    @Test fun addressOrNameCannotAuthorizeSwitch() {
        val start = HubBook(a, emptyList(), 0)
        assertThrows(IllegalArgumentException::class.java) { start.select(b.copy(url = a.url), true) }
        val book = start.select(b, false)
        assertThrows(IllegalArgumentException::class.java) { book.select(a.copy(token = b.token), true) }
        assertTrue(book.select(a.copy(routes = Routes(tailscale = "https://100.65.0.1:32160")), true).current.sameAuthorization(a))
        assertThrows(IllegalArgumentException::class.java) { HubBook.load(a, book.encodeOthers(), 1) }
        assertFalse(book.current.toString().contains(b.token))
    }
}

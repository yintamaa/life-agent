package io.github.yintamaa.lifeagent.mobile

import org.json.JSONArray
import org.json.JSONObject

/** A visit revision invalidates notification actions. The outbox stays with
 * the paired identity, and a draft belongs to one specific authorization. */
data class Hub(val url: String, val token: String, val gen: Int, val pin: String = "", val name: String = "",
               val routes: Routes = Routes.single(url), val queue: Int = gen, val draft: Int = 0) {
    val configured get() = url.isNotEmpty()
    val title get() = NearbyHub.clean(name).ifEmpty { if (pin.isEmpty()) "旧版工作台" else "工作台 " + pin.take(6) }

    internal fun sameAuthorization(other: Hub) =
        pin == other.pin && token == other.token && (pin.isNotEmpty() || url == other.url)

    internal fun generationFor(address: String, key: String): Int {
        val changed = if (key.isNotEmpty()) pin != key else url != address || pin.isNotEmpty()
        return if (configured && changed) Math.incrementExact(gen) else gen
    }

    internal fun json(): JSONObject = routes.json().put("url", url).put("token", token).put("gen", gen)
        .put("pin", pin).put("name", name).put("queue", queue).put("draft", draft)

    override fun toString() = "Hub(generation=$gen)"

    companion object {
        internal fun decode(o: JSONObject, revision: Int = 0): Hub {
            val url = o.optString("url")
            val gen = o.optInt("gen")
            return Hub(url, o.optString("token"), gen, o.optString("pin"), o.optString("name"),
                Routes.fromJson(o) ?: Routes.single(url), o.optInt("queue", gen), o.optInt("draft", revision))
        }
    }
}

/** Inactive credentials are kept only by the native host. Never derive
 * identity from a name, network path, or discovery result. */
internal class HubBook(val current: Hub, val others: List<Hub>, val revision: Int) {
    fun select(next: Hub, saved: Boolean): HubBook {
        val previous = (others + current).find { it.pin == next.pin }
        if (saved) require(previous != null && previous.sameAuthorization(next) && previous != current)
        // A fresh credential also invalidates notification actions from
        // the old pairing, even when the pinned computer has not changed.
        val gen = if (current.configured && current.pin == next.pin && current.token != next.token)
            Math.incrementExact(current.gen) else current.generationFor(next.url, next.pin)
        val same = previous != null && previous.sameAuthorization(next)
        val serial = if (same) revision else Math.incrementExact(revision)
        val active = next.copy(gen = gen, queue = previous?.queue ?: gen,
            draft = if (same) requireNotNull(previous).draft else serial)
        val remaining = (listOf(current) + others).filter { it.pin.isNotEmpty() && it.pin != active.pin }
        require(remaining.all { it.queue != active.queue })
        return HubBook(active, remaining, serial)
    }

    fun encodeOthers() = JSONArray(others.map { it.json() }).toString()

    companion object {
        fun load(active: Hub, saved: String, revision: Int): HubBook {
            val items = JSONArray(saved)
            val others = List(items.length()) { Hub.decode(items.getJSONObject(it)) }
            val key = Regex("[a-f0-9]{64}")
            require(others.all { key.matches(it.pin) && key.matches(it.token) && it.routes.valid() &&
                it.routes != Routes() && it.queue >= 0 && it.draft >= 0 })
            val all = others + active
            require(all.distinctBy { it.pin }.size == all.size && all.distinctBy { it.queue }.size == all.size)
            return HubBook(active, others, maxOf(revision, all.maxOf { it.draft }))
        }
    }
}

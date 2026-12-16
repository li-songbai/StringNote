package app.stringnote.desktop

/** Temporary, main-thread-owned share handoff. Only the ready head can be claimed. */
internal class ShareInbox<T>(private val capacity: Int) {
    data class Entry<T>(val token: String, val payload: T, var name: String? = null)

    private val queue = ArrayDeque<Entry<T>>()
    private var active: Entry<T>? = null

    fun offer(token: String, payload: T): Boolean {
        val occupied = queue.size + if (active == null) 0 else 1
        if (occupied >= capacity) return false
        queue.addLast(Entry(token, payload))
        return true
    }

    // Invalid/expired metadata removes only the matching request. A result
    // arriving after the timeout or after consumption cannot alter the queue.
    fun resolve(token: String, name: String?): Boolean {
        val entry = queue.firstOrNull { it.token == token && it.name == null } ?: return false
        if (name == null) queue.remove(entry) else entry.name = name
        return true
    }

    fun peek(): Entry<T>? = if (active == null) queue.firstOrNull()?.takeIf { it.name != null } else null

    fun claim(token: String): Entry<T>? {
        val head = peek()?.takeIf { it.token == token } ?: return null
        queue.removeFirst()
        active = head
        return head
    }

    fun finish(token: String) {
        if (active?.token == token) active = null
    }

    fun clear() {
        queue.clear()
        active = null
    }
}

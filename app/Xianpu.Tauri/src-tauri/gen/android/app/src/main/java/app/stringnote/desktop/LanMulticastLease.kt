package app.stringnote.desktop

/** One explicit foreground mDNS observation, with idempotent start/stop. Main thread only. */
internal class LanMulticastLease(
    private val acquire: () -> Boolean,
    private val release: () -> Boolean,
    private val armDeadline: () -> Unit,
    private val disarmDeadline: () -> Unit,
) {
    private var active = false

    fun setActive(requested: Boolean, allowed: Boolean): Boolean {
        if (!requested || !allowed) {
            val released = clear()
            return !requested && released
        }
        if (active) {
            // An explicit foreground heartbeat renews the deadline without
            // reference-counting or acquiring a second platform lock.
            disarmDeadline()
            armDeadline()
            return true
        }
        active = acquire()
        if (active) armDeadline()
        return active
    }

    fun clear(): Boolean {
        disarmDeadline()
        if (active && release()) active = false
        return !active
    }
}

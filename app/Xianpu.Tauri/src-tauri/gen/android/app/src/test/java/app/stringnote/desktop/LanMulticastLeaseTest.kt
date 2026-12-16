package app.stringnote.desktop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LanMulticastLeaseTest {
    @Test fun foregroundHeartbeatRenewsDeadlineWithoutRefCounting() {
        var acquisitions = 0
        var releases = 0
        var deadlines = 0
        val lease = LanMulticastLease(
            { acquisitions++; true }, { releases++; true }, { deadlines++ }, {},
        )
        assertTrue(lease.setActive(requested = true, allowed = true))
        assertTrue(lease.setActive(requested = true, allowed = true))
        assertEquals(1, acquisitions)
        assertEquals(2, deadlines)
        assertTrue(lease.clear()) // covers native background and deadline paths
        assertTrue(lease.setActive(requested = false, allowed = false))
        assertEquals(1, releases)
        assertFalse(lease.setActive(requested = true, allowed = false))
        assertEquals(1, acquisitions)
    }

    @Test fun acquisitionFailureIsRecoverableAndDoesNotArmADeadline() {
        var available = false
        var deadlines = 0
        var releaseAllowed = false
        val lease = LanMulticastLease(
            { available }, { releaseAllowed }, { deadlines++ }, {},
        )
        assertFalse(lease.setActive(requested = true, allowed = true))
        assertEquals(0, deadlines)
        available = true
        assertTrue(lease.setActive(requested = true, allowed = true))
        assertEquals(1, deadlines)
        assertFalse("don't claim success when Android couldn't release", lease.clear())
        releaseAllowed = true
        assertTrue(lease.clear())
    }
}

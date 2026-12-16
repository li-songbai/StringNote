package app.stringnote.desktop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareInboxTest {
    @Test fun fasterSecondLookupDoesNotJumpAheadOrReplaceThePrompt() {
        val inbox = ShareInbox<String>(3)
        assertTrue(inbox.offer("a", "source A"))
        assertTrue(inbox.offer("b", "source B"))
        assertTrue(inbox.resolve("b", "same-name.xianpu.zip"))
        assertNull(inbox.peek())
        assertTrue(inbox.resolve("a", "same-name.xianpu.zip"))
        assertEquals("a", inbox.peek()?.token)
        assertTrue(inbox.offer("c", "source C"))
        assertNull(inbox.claim("b"))
        assertEquals("source A", inbox.claim("a")?.payload)
        assertNull(inbox.peek())
        inbox.finish("b")
        assertNull(inbox.peek())
        inbox.finish("a")
        assertEquals("b", inbox.peek()?.token)
        assertNull(inbox.claim("a"))
        assertEquals("source B", inbox.claim("b")?.payload)
        inbox.finish("b")
        assertNull(inbox.peek())
    }

    @Test fun expiredMetadataCannotBlockQueueOrOverwriteFallback() {
        val inbox = ShareInbox<String>(2)
        assertTrue(inbox.offer("a", "bad provider"))
        assertTrue(inbox.offer("b", "slow provider"))
        assertFalse(inbox.offer("overflow", "newest is rejected"))
        assertTrue(inbox.resolve("b", "弦笺练琴包.xianpu.zip"))
        assertFalse(inbox.resolve("b", "late-name.xianpu.zip"))
        assertNull(inbox.peek())
        assertTrue(inbox.resolve("a", null))
        assertFalse(inbox.resolve("a", "too-late.xianpu.zip"))
        assertEquals("弦笺练琴包.xianpu.zip", inbox.claim("b")?.name)
        assertTrue(inbox.offer("c", "one free slot"))
        assertFalse(inbox.offer("overflow", "active still counts"))
        inbox.finish("b")
        inbox.clear()
        assertFalse(inbox.resolve("c", "old lifecycle"))
        assertNull(inbox.peek())
    }
}

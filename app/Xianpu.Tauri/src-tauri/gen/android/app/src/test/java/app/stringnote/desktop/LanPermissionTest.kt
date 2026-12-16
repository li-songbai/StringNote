package app.stringnote.desktop

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LanPermissionTest {
    @Test fun onlyAndroid17AndTarget37RequirePermission() {
        assertFalse(lanPermissionRequired(26, 37))
        assertFalse(lanPermissionRequired(36, 37))
        assertFalse(lanPermissionRequired(37, 36))
        assertTrue(lanPermissionRequired(37, 37))
        assertTrue(lanPermissionRequired(38, 38))
        assertEquals(LanPermissionAction.Allow, localNetworkPermissionAction(
            required = false, granted = false, foreground = true, requestPending = false,
        ))
    }

    @Test fun runtimePromptNeedsForegroundAndDoesNotDuplicate() {
        assertEquals(LanPermissionAction.Request, localNetworkPermissionAction(
            required = true, granted = false, foreground = true, requestPending = false,
        ))
        assertEquals(LanPermissionAction.NotForeground, localNetworkPermissionAction(
            required = true, granted = false, foreground = false, requestPending = false,
        ))
        assertEquals(LanPermissionAction.WaitForRequest, localNetworkPermissionAction(
            required = true, granted = false, foreground = true, requestPending = true,
        ))
        assertEquals(LanPermissionAction.Allow, localNetworkPermissionAction(
            required = true, granted = true, foreground = true, requestPending = false,
        ))
    }
}

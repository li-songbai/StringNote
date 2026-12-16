package app.stringnote.desktop

internal enum class LanPermissionAction { Allow, Request, NotForeground, WaitForRequest }

internal fun lanPermissionRequired(deviceSdk: Int, targetSdk: Int): Boolean =
    deviceSdk >= 37 && targetSdk >= 37

internal fun localNetworkPermissionAction(
    required: Boolean,
    granted: Boolean,
    foreground: Boolean,
    requestPending: Boolean,
): LanPermissionAction = when {
    !required -> LanPermissionAction.Allow
    requestPending -> LanPermissionAction.WaitForRequest
    !foreground -> LanPermissionAction.NotForeground
    granted -> LanPermissionAction.Allow
    else -> LanPermissionAction.Request
}

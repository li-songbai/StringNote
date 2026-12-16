package app.stringnote.desktop

import com.google.zxing.BinaryBitmap
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

private val lanEnvelope = Regex("SNLAN1:[A-Za-z0-9_-]{104}")
// Same single-symbol byte-mode cap used by share-card.ts (QR version 40-L).
internal const val MAX_QR_SHARE_LENGTH = 2953

internal enum class QrScanMode(val instruction: String, val fallback: String) {
    LanInvite("对准另一台设备上的弦笺局域网连接码", "或手动输入连接码"),
    ScoreShare("对准弦笺曲谱名片或好友分享二维码", "或选图、粘贴分享口令"),
}

internal fun exactLanInvitation(text: String): Boolean = lanEnvelope.matches(text)

internal fun exactScoreShare(text: String): Boolean {
    if (text.length > MAX_QR_SHARE_LENGTH) return false
    val prefix = when {
        text.startsWith("XIANPU://gz/") -> "XIANPU://gz/"
        text.startsWith("XIANPU://v1/") -> "XIANPU://v1/"
        text.startsWith("XIANPU://v2/") -> "XIANPU://v2/"
        else -> return false
    }
    val token = text.substring(prefix.length)
    if (token.length < 2 || token.length % 4 == 1 ||
        token.any { it !in 'A'..'Z' && it !in 'a'..'z' && it !in '0'..'9' && it != '-' && it != '_' }) return false
    return when (prefix) {
        "XIANPU://gz/" -> token.length >= 27 && token.startsWith("H4sI") // gzip magic + deflate
        "XIANPU://v2/" -> token.length >= 14 && token.startsWith("WF") && token[2] in 'A'..'D' // Binary "XP"
        else -> true // v1 is raw Brotli with no static magic; use the existing score importer
    }
}

/** Reads only the unsaved luma plane. Supports only the token family selected by the user. */
internal fun decodeQr(frame: ByteArray, width: Int, height: Int, mode: QrScanMode): String? {
    if (width !in 1..4096 || height !in 1..4096 || frame.size < width * height) return null
    val source = PlanarYUVLuminanceSource(frame, width, height, 0, 0, width, height, false)
    return try {
        QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source))).text.takeIf { text ->
            when (mode) {
                QrScanMode.LanInvite -> exactLanInvitation(text)
                QrScanMode.ScoreShare -> exactScoreShare(text)
            }
        }
    } catch (_: ReaderException) {
        null
    }
}

internal fun decodeLanQr(frame: ByteArray, width: Int, height: Int): String? =
    decodeQr(frame, width, height, QrScanMode.LanInvite)

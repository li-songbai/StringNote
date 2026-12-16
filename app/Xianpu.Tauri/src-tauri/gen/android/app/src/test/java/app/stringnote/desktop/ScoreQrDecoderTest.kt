package app.stringnote.desktop

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.zip.GZIPOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScoreQrDecoderTest {
    @Test fun currentSharePixelsAndNearbyInviteAreNotInterchangeable() {
        val bytes = ByteArrayOutputStream().apply {
            GZIPOutputStream(this).use { gzip ->
                gzip.write("""{"Title":"扫码测试","Lines":[]}""".toByteArray(StandardCharsets.UTF_8))
            }
        }.toByteArray()
        val share = "XIANPU://gz/" + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
        val invite = "SNLAN1:" + "Aa0_-".repeat(20) + "bc12"
        assertEquals(share, decodeQr(frame(share), 1280, 720, QrScanMode.ScoreShare))
        assertNull(decodeQr(frame(share), 1280, 720, QrScanMode.LanInvite))
        assertNull(decodeQr(frame(invite), 1280, 720, QrScanMode.ScoreShare))
        assertNull(decodeQr(frame("https://example.com/" + share), 1280, 720, QrScanMode.ScoreShare))
    }

    @Test fun supportedLegacyTokensAreExactAndQRCodeSizeIsBounded() {
        assertTrue(exactScoreShare("XIANPU://v1/abcd"))
        val legacyBytes = ByteArray(10).apply { this[0] = 'X'.code.toByte(); this[1] = 'P'.code.toByte(); this[2] = 2 }
        val v2 = "XIANPU://v2/" + Base64.getUrlEncoder().withoutPadding().encodeToString(legacyBytes)
        assertTrue(exactScoreShare(v2))
        assertFalse(exactScoreShare(v2 + "\n"))
        assertFalse(exactScoreShare("XIANPU://v2/abcd"))
        assertFalse(exactScoreShare("XIANPU://gz/notGzipAtAllxxxxxxxxxxxxxxxxxxxx"))
        assertFalse(exactScoreShare("screenshot " + v2))
        assertFalse(exactScoreShare("XIANPU://v1/ab="))

        // Largest valid Base64Url token under the byte-mode 40-L cap, centred
        // in a synthetic 720p luma plane. 2953 would leave an invalid one-character group.
        val head = "XIANPU://gz/H4sI"
        val maxToken = MAX_QR_SHARE_LENGTH - 1
        val code = head + (1..(maxToken - head.length)).joinToString("") { "aZ01-_"[it % 6].toString() }
        assertEquals(maxToken, code.length)
        assertTrue(exactScoreShare(code))
        assertFalse(exactScoreShare(code + "x"))
        assertFalse(exactScoreShare(code + "xx"))
        assertEquals(code, decodeQr(frame(code), 1280, 720, QrScanMode.ScoreShare))
    }

    private fun frame(text: String): ByteArray {
        val width = 1280
        val height = 720
        val side = 640
        val qr = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, side, side)
        return ByteArray(width * height) { 255.toByte() }.apply {
            val left = (width - side) / 2
            val top = (height - side) / 2
            for (y in 0 until side) {
                for (x in 0 until side) {
                    if (qr[x, y]) this[(top + y) * width + left + x] = 0
                }
            }
        }
    }
}

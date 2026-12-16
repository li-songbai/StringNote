package app.stringnote.desktop

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LanQrDecoderTest {
    @Test fun decodesInvitationWithoutAndroidOrNetwork() {
        val code = "SNLAN1:" + "Aa0_-".repeat(20) + "bc12"
        assertTrue(exactLanInvitation(code))
        val source = pixels(code)
        assertEquals(code, decodeLanQr(source, 240, 240))
        val rotated = ByteArray(source.size) { i -> source[(239 - i % 240) * 240 + i / 240] }
        val mirrored = ByteArray(source.size) { i -> source[(i / 240) * 240 + (239 - i % 240)] }
        assertEquals(code, decodeLanQr(rotated, 240, 240))
        assertEquals(code, decodeLanQr(mirrored, 240, 240))
        assertNull(decodeLanQr(pixels("https://example.com/"), 240, 240))
    }

    @Test fun onlyExactEnvelopeIsAccepted() {
        val valid = "SNLAN1:" + "X".repeat(104)
        for (bad in listOf(" " + valid, valid + "\\n", valid + "=", valid.dropLast(1), valid.replace('X', '+'))) {
            assertFalse(exactLanInvitation(bad))
        }
        assertNull(decodeLanQr(ByteArray(10), 320, 240))
    }

    private fun pixels(text: String): ByteArray {
        val grid = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 240, 240)
        return ByteArray(240 * 240) { index -> if (grid[index % 240, index / 240]) 0 else 255.toByte() }
    }
}

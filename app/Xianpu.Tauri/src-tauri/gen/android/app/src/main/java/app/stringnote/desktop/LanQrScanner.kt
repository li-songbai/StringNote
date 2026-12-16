package app.stringnote.desktop

import android.app.Activity
import android.app.Dialog
import android.graphics.Color
import android.graphics.ImageFormat
import android.hardware.Camera
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.view.Gravity
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt

/** A transient camera preview only. No saved frame, recording, or network API. */
@Suppress("DEPRECATION")
internal class LanQrScanner(
    private val host: Activity,
    private val mode: QrScanMode,
    private val complete: (String?, String?) -> Unit,
) : SurfaceHolder.Callback {
    private val main = Handler(Looper.getMainLooper())
    private val closed = AtomicBoolean()
    private val dialog = Dialog(host, android.R.style.Theme_DeviceDefault_NoActionBar)
    private val preview = SurfaceView(host)
    private val displayManager = host.getSystemService(DisplayManager::class.java)
    private val startingRotation = host.windowManager.defaultDisplay.rotation
    private val thread = HandlerThread("stringnote-lan-qr").apply { start() }
    private val cameraWork = Handler(thread.looper)
    private val timeout = Runnable { cancel() }
    private val displays = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit
        override fun onDisplayRemoved(displayId: Int) = Unit
        override fun onDisplayChanged(displayId: Int) {
            if (host.windowManager.defaultDisplay.rotation != startingRotation) cancel()
        }
    }

    private var camera: Camera? = null // camera thread only
    private var listeningForRotation = false // main thread only

    fun show() {
        try { showDialog() }
        catch (_: RuntimeException) { finish(null, "无法打开扫码页面，请返回重试，${mode.fallback}。") }
    }

    private fun showDialog() {
        val stage = FrameLayout(host).apply { addView(preview, FrameLayout.LayoutParams(-1, -1, Gravity.CENTER)) }
        val root = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.BLACK)
            val guide = TextView(host).apply {
                text = mode.instruction
                setTextColor(Color.WHITE)
                textSize = 17f
                gravity = Gravity.CENTER
                setPadding(dp(12), dp(14), dp(12), dp(10))
            }
            addView(guide, LinearLayout.LayoutParams(-1, -2))
            addView(stage, LinearLayout.LayoutParams(-1, 0, 1f))
            val cancelButton = Button(host).apply {
                text = "取消扫码"
                setOnClickListener { cancel() }
            }
            addView(cancelButton, LinearLayout.LayoutParams(-1, -2).apply { setMargins(dp(12), dp(4), dp(12), dp(10)) })
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
            insets
        }
        preview.holder.addCallback(this)
        dialog.setContentView(root)
        dialog.setCanceledOnTouchOutside(false)
        dialog.setOnDismissListener { cancel() }
        dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        dialog.show()
        dialog.window?.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        displayManager?.registerDisplayListener(displays, main)
        listeningForRotation = displayManager != null
        main.postDelayed(timeout, 70_000L)
    }

    fun cancel() = finish(null, null)

    private fun dp(value: Int) = (value * host.resources.displayMetrics.density).roundToInt()

    override fun surfaceCreated(holder: SurfaceHolder) {
        cameraWork.post {
            if (closed.get() || camera != null) return@post
            try {
                startCamera(holder)
            } catch (_: Exception) {
                finish(null, "打不开相机。请检查相机权限或关闭正在使用相机的应用，${mode.fallback}。")
            }
        }
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = Unit
    override fun surfaceDestroyed(holder: SurfaceHolder) = cancel()

    private fun startCamera(holder: SurfaceHolder) {
        val count = Camera.getNumberOfCameras()
        if (count <= 0) {
            finish(null, "这台设备没有可用相机，请返回，${mode.fallback}。")
            return
        }
        val info = Camera.CameraInfo()
        val id = (0 until count).firstOrNull {
            Camera.getCameraInfo(it, info)
            info.facing == Camera.CameraInfo.CAMERA_FACING_BACK
        } ?: 0
        Camera.getCameraInfo(id, info)
        if (closed.get()) return
        val device = Camera.open(id)
        camera = device
        if (closed.get()) return
        device.setErrorCallback { _, _ -> finish(null, "相机连接已中断，请重新扫码，${mode.fallback}。") }

        val settings = device.parameters
        if (ImageFormat.NV21 !in settings.supportedPreviewFormats.orEmpty()) {
            finish(null, "相机不支持扫码预览格式，请返回，${mode.fallback}。")
            return
        }
        settings.previewFormat = ImageFormat.NV21
        val modes = settings.supportedFocusModes.orEmpty()
        if (Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE in modes) {
            settings.focusMode = Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE
        }
        settings.supportedPreviewSizes.orEmpty().filter { it.width in 1..1920 && it.height in 1..1080 }
            .minByOrNull { abs(it.width * it.height - 1280 * 720) }
            ?.let { settings.setPreviewSize(it.width, it.height) }
        device.parameters = settings
        val size = device.parameters.previewSize
        if (size.width !in 1..2560 || size.height !in 1..1920) {
            finish(null, "相机不支持扫码预览尺寸，请返回，${mode.fallback}。")
            return
        }
        val degrees = when (startingRotation) {
            Surface.ROTATION_90 -> 90
            Surface.ROTATION_180 -> 180
            Surface.ROTATION_270 -> 270
            else -> 0
        }
        val rotation = if (info.facing == Camera.CameraInfo.CAMERA_FACING_FRONT) {
            (360 - (info.orientation + degrees) % 360) % 360
        } else (info.orientation - degrees + 360) % 360
        device.setDisplayOrientation(rotation)
        device.setPreviewDisplay(holder)
        device.startPreview()
        main.post {
            if (closed.get()) return@post
            val box = preview.parent as? FrameLayout ?: return@post
            val width = if (rotation % 180 == 0) size.width else size.height
            val height = if (rotation % 180 == 0) size.height else size.width
            if (box.width > 0 && box.height > 0) {
                val factor = min(box.width.toFloat() / width.toFloat(), box.height.toFloat() / height.toFloat())
                preview.layoutParams = FrameLayout.LayoutParams(
                    (width * factor).roundToInt().coerceAtLeast(1),
                    (height * factor).roundToInt().coerceAtLeast(1),
                    Gravity.CENTER,
                )
            }
        }
        takeFrame(device, size.width, size.height)
    }

    private fun takeFrame(device: Camera, width: Int, height: Int) {
        if (closed.get()) return
        try {
            device.setOneShotPreviewCallback { frame, _ ->
                if (!closed.get()) {
                    try {
                        val code = frame?.let { decodeQr(it, width, height, mode) }
                        if (code != null) finish(code, null)
                        else cameraWork.postDelayed({ takeFrame(device, width, height) }, 150L)
                    } catch (_: RuntimeException) {
                        finish(null, "无法解析相机预览，请重新扫码，${mode.fallback}。")
                    }
                }
            }
        } catch (_: RuntimeException) {
            finish(null, "相机已不可用，请重新扫码，${mode.fallback}。")
        }
    }

    private fun finish(code: String?, error: String?) {
        if (!closed.compareAndSet(false, true)) return
        main.post {
            main.removeCallbacks(timeout)
            if (listeningForRotation) runCatching { displayManager?.unregisterDisplayListener(displays) }
            listeningForRotation = false
            if (dialog.isShowing) runCatching { dialog.dismiss() }
        }
        cameraWork.removeCallbacksAndMessages(null)
        cameraWork.post {
            camera?.let { device ->
                runCatching { device.setErrorCallback(null) }
                runCatching { device.setPreviewCallback(null) }
                runCatching { device.stopPreview() }
                runCatching { device.release() }
            }
            camera = null
            thread.quitSafely()
            main.post { complete(code, error) }
        }
    }
}

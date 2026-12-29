package app.stringnote.desktop

import android.Manifest
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.PermissionCallback
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.ByteArrayOutputStream
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import android.os.SystemClock
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@InvokeArg internal class BridgeArgs { lateinit var handler: Channel }
@InvokeArg internal class IncomingArgs { lateinit var token: String; var accept: Boolean = false }
@InvokeArg internal class FocusArgs { var backgroundTitle: String? = null }
@InvokeArg internal class BackgroundSessionArgs { var session: Long = 0L; var timedOut: Boolean = false }
@InvokeArg internal class ShareArgs { lateinit var directory: String; lateinit var filename: String }
@InvokeArg internal class SystemBarsArgs { var dark: Boolean = false }
@InvokeArg internal class MulticastArgs { var active: Boolean = false }

@InvokeArg internal class OpenUpdateArgs { lateinit var version: String; var androidOnly: Boolean = false }
@TauriPlugin(permissions = [
    Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO]),
    Permission(alias = "localNetwork", strings = [Manifest.permission.ACCESS_LOCAL_NETWORK]),
    Permission(alias = "lanCamera", strings = [Manifest.permission.CAMERA]),
])
class PracticePlugin(private val host: Activity) : Plugin(host) {
    // Queue a URI only for this Activity/task. Android's transient read grant
    // is not persisted; no file contents are opened before confirmation.
    private val incoming = ShareInbox<Uri>(INBOX_CAPACITY)
    private var initialIntentTaken = false
    private var disposed = false
    // Content providers can block in Binder. Deadline/fallback handling lives
    // on the main loop and never waits on these workers (or on cancellation).
    private val nameWorkers = ThreadPoolExecutor(
        2, 2, 30, TimeUnit.SECONDS, ArrayBlockingQueue(INBOX_CAPACITY),
    ).apply { allowCoreThreadTimeOut(true) }
    private var events: Channel? = null
    private val audio by lazy { host.getSystemService(AudioManager::class.java) }
    private val mainHandler = Handler(Looper.getMainLooper())
    private var focus: AudioFocusRequest? = null
    private var focusEpoch = 0
    private var focusTransientlyLost = false
    private var noisyRegistered = false
    private val foregroundNoisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && focus != null) {
                stopAudio()
                signal(PracticePlaybackService.REASON_DEVICE_DISCONNECTED)
            }
        }
    }
    private var resumed = false

    private val checkingUpdate = AtomicBoolean()

    @Command
    @Suppress("DEPRECATION")
    fun updateManifest(invoke: Invoke) {
        if (!Build.SUPPORTED_ABIS.contains("arm64-v8a")) {
            invoke.reject("本机没有适配的 Android 安装包。")
            return
        }
        if (!checkingUpdate.compareAndSet(false, true)) {
            invoke.reject("正在检查更新。")
            return
        }
        Thread({
            val result = runCatching {
                val pkg = host.packageManager.getPackageInfo(host.packageName, 0)
                val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) pkg.longVersionCode else pkg.versionCode.toLong()
                val request = URL("https://li-songbai.github.io/StringNote/updates/android.json")
                    .openConnection() as HttpsURLConnection
                try {
                    request.instanceFollowRedirects = false
                    request.connectTimeout = 8_000
                    request.readTimeout = 4_000
                    request.useCaches = false
                    request.setRequestProperty("Accept", "application/json")
                    val deadline = SystemClock.elapsedRealtime() + 12_000
                    check(request.responseCode == 200)
                    val output = ByteArrayOutputStream()
                    request.inputStream.use { input ->
                        val buffer = ByteArray(1024)
                        while (true) {
                            check(SystemClock.elapsedRealtime() < deadline)
                            val count = input.read(buffer)
                            if (count < 0) break
                            check(output.size() + count <= 16_384)
                            output.write(buffer, 0, count)
                        }
                    }
                    JSObject().put("installedCode", code).put("manifest", output.toString("UTF-8"))
                } finally {
                    request.disconnect()
                }
            }
            checkingUpdate.set(false)
            result.fold({ invoke.resolve(it) }, { invoke.reject("无法读取官方更新清单，请稍后重试。") })
        }, "stringnote-update-check").start()
    }

    @Command
    fun openUpdate(invoke: Invoke) {
        val args = invoke.parseArgs(OpenUpdateArgs::class.java)
        val version = args.version
        if (!Regex("""(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})""").matches(version)) {
            invoke.reject("Android 版本无效。")
            return
        }
        val tag = if (args.androidOnly) "android-v$version" else "v$version"
        val url = "https://github.com/li-songbai/StringNote/releases/download/$tag/StringNote-Android-$version-arm64.apk"
        host.runOnUiThread {
            runCatching { host.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
                .fold({ invoke.resolve() }, { invoke.reject("无法打开下载，请在浏览器打开弦笺官网。") })
        }
    }

    private fun signal(kind: String) { events?.send(JSObject().put("kind", kind)) }

    private fun notifyIncoming() {
        if (incoming.peek() != null) signal("incoming")
    }

    private fun shareNotice(message: String) {
        if (!disposed && !host.isFinishing) Toast.makeText(host, message, Toast.LENGTH_SHORT).show()
    }

    private fun packName(raw: String?): String? {
        val name = raw?.substringAfterLast('/')?.filterNot { it.isISOControl() || it.category == CharCategory.FORMAT }?.trim()
        return name?.takeIf { it.endsWith(".xianpu.zip", true) || it.endsWith(".xianpupack", true) }?.take(160)
    }

    @Suppress("DEPRECATION")
    private fun receive(intent: Intent) {
        val uri: Uri? = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> runCatching { intent.getParcelableExtra<android.os.Parcelable>(Intent.EXTRA_STREAM) as? Uri }.getOrNull()
            else -> return
        }
        if (disposed || host.isFinishing) return
        if (uri?.scheme != "content") {
            shareNotice("请在原应用重新分享弦笺练琴包。")
            return
        }
        val token = UUID.randomUUID().toString()
        if (!incoming.offer(token, uri)) {
            shareNotice("待处理练琴包已满，请先处理当前队列后再分享。")
            return
        }
        val fallback = packName(uri.lastPathSegment) ?: if (intent.type == PACK_MIME) "弦笺练琴包.xianpu.zip" else null
        val settled = AtomicBoolean()
        fun complete(name: String?) {
            if (!settled.compareAndSet(false, true) || disposed || !incoming.resolve(token, name)) return
            if (name == null) shareNotice("无法识别练琴包，请重新分享 .xianpu.zip 或 .xianpupack 文件。")
            notifyIncoming()
        }
        val timeout = Runnable { complete(fallback) }
        mainHandler.postDelayed(timeout, NAME_TIMEOUT_MS)
        try {
            nameWorkers.execute {
                if (!settled.get()) {
                    val name = runCatching {
                        host.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                            if (it.moveToFirst()) it.getString(0) else null
                        }
                    }.getOrNull()
                    mainHandler.post {
                        mainHandler.removeCallbacks(timeout)
                        complete(if (name.isNullOrBlank()) fallback else packName(name))
                    }
                }
            }
        } catch (_: RejectedExecutionException) {
            mainHandler.removeCallbacks(timeout)
            complete(fallback)
        }
    }

    private fun takeInitialIntent(): Intent? {
        if (initialIntentTaken) return null
        initialIntentTaken = true
        val initial = host.intent ?: return null
        if (initial.action == Intent.ACTION_VIEW || initial.action == Intent.ACTION_SEND) {
            receive(initial)
            // Clear the delivered launch intent, not the system's Activity URI grant.
            host.setIntent(Intent(Intent.ACTION_MAIN))
        }
        return initial
    }

    override fun onNewIntent(intent: Intent) {
        host.runOnUiThread {
            // Preserve the cold-start share if B arrives before the WebView bridge is ready.
            if (takeInitialIntent() !== intent) receive(intent)
        }
    }

    override fun onDestroy(activity: AppCompatActivity) {
        disposed = true
        unregisterNoisyReceiver()
        cancelQrScan()
        clearLanMulticast()
        incoming.clear()
        nameWorkers.shutdownNow()
    }

    @Command
    fun bridge(invoke: Invoke) {
        val handler = invoke.parseArgs(BridgeArgs::class.java).handler
        host.runOnUiThread {
            events = handler
            takeInitialIntent()
            notifyIncoming()
            invoke.resolve()
        }
    }

    @Command
    fun peek(invoke: Invoke) {
        host.runOnUiThread {
            val item = incoming.peek()
            invoke.resolve(JSObject().apply {
                if (item != null) { put("token", item.token); put("name", item.name) }
            })
        }
    }

    @Command
    fun consume(invoke: Invoke) {
        val args = invoke.parseArgs(IncomingArgs::class.java)
        host.runOnUiThread {
            val item = incoming.claim(args.token)
            if (item == null) { invoke.reject("该练琴包已处理，或尚未轮到。"); return@runOnUiThread }
            if (!args.accept) {
                incoming.finish(item.token)
                invoke.resolve(JSObject())
                notifyIncoming()
                return@runOnUiThread
            }
            Thread {
                val dir = File(host.cacheDir, "stringnote-import")
                val file = File(dir, item.token)
                try {
                    dir.mkdirs()
                    val input = host.contentResolver.openInputStream(item.payload) ?: error("无法读取此文件。")
                    input.use { stream ->
                        file.outputStream().use { out ->
                            val buffer = ByteArray(65536)
                            var total = 0L
                            while (true) {
                                val count = stream.read(buffer)
                                if (count < 0) break
                                total += count
                                if (total > 64L * 1024 * 1024) error("练琴包超过 64 MiB。")
                                out.write(buffer, 0, count)
                            }
                            if (total == 0L) error("练琴包为空。")
                        }
                    }
                    mainHandler.post {
                        incoming.finish(item.token)
                        if (disposed) {
                            file.delete()
                            invoke.reject("应用已关闭，请重新分享该练琴包。")
                        } else {
                            invoke.resolve(JSObject().put("file", item.token))
                            notifyIncoming()
                        }
                    }
                } catch (e: Exception) {
                    file.delete()
                    mainHandler.post {
                        incoming.finish(item.token)
                        invoke.reject(if (e is SecurityException) "分享读取权限已失效，请从原应用重新分享。"
                            else e.message ?: "无法读取练琴包。")
                        notifyIncoming()
                    }
                }
            }.start()
        }
    }

    @Command
    fun sharePack(invoke: Invoke) {
        val args = invoke.parseArgs(ShareArgs::class.java)
        try {
            val root = File(host.cacheDir, "stringnote-share").canonicalFile
            val file = File(File(root, args.directory), args.filename).canonicalFile
            require(file.parentFile?.parentFile == root && file.isFile && file.name.endsWith(".xianpu.zip"))
            val uri = FileProvider.getUriForFile(host, host.packageName + ".fileprovider", file)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "application/zip"
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri(file.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            host.startActivity(Intent.createChooser(send, "分享弦笺练琴包"))
            invoke.resolve()
        } catch (e: Exception) { invoke.reject("无法打开系统分享。") }
    }

    @Command
    fun readClipboard(invoke: Invoke) {
        host.runOnUiThread {
            // Android permits reading only while the activity actually has focus.
            if (!host.hasWindowFocus() || host.isFinishing || host.isDestroyed) {
                invoke.resolve(JSObject().put("focused", false))
                return@runOnUiThread
            }
            val clipboard = host.getSystemService(ClipboardManager::class.java)
            val text = runCatching {
                val clip = clipboard.primaryClip
                if (clip != null && clip.itemCount > 0) clip.getItemAt(0).text else null
            }.getOrNull()
            // Read plain text only. Never dereference clipboard URIs.
            invoke.resolve(JSObject().put("focused", true).apply {
                if (text != null && text.length <= 768 * 1024) put("text", text.toString())
            })
        }
    }

    private fun microphoneGranted() = ContextCompat.checkSelfPermission(host, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    @Command
    fun microphone(invoke: Invoke) {
        if (microphoneGranted()) microphoneResult(invoke)
        else requestPermissionForAlias("microphone", invoke, "microphoneResult")
    }

    @PermissionCallback
    fun microphoneResult(invoke: Invoke) {
        invoke.resolve(JSObject().put("granted", microphoneGranted()))
    }

    private data class QrRequest(val invoke: Invoke, val mode: QrScanMode)
    private var qrRequest: QrRequest? = null
    private var qrScanner: LanQrScanner? = null

    private fun cameraGranted() = ContextCompat.checkSelfPermission(
        host, Manifest.permission.CAMERA,
    ) == PackageManager.PERMISSION_GRANTED

    private fun activityResumed(): Boolean = !disposed && !host.isFinishing && !host.isDestroyed &&
        (host as? AppCompatActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true

    @Command
    fun scanLanCode(invoke: Invoke) = scanCode(invoke, QrScanMode.LanInvite)

    @Command
    fun scanShareCode(invoke: Invoke) = scanCode(invoke, QrScanMode.ScoreShare)

    private fun scanCode(invoke: Invoke, mode: QrScanMode) {
        host.runOnUiThread {
            when {
                qrRequest != null -> invoke.reject("已有一个扫码窗口，请先关闭它。")
                !activityResumed() || !host.hasWindowFocus() -> invoke.reject("请回到弦笺前台后重新扫码。")
                else -> {
                    val request = QrRequest(invoke, mode)
                    qrRequest = request
                    if (cameraGranted()) openQrScanner(request)
                    else {
                        try {
                            requestPermissionForAlias("lanCamera", invoke, "lanCameraResult")
                        } catch (_: RuntimeException) {
                            finishQrScan(request, null, "暂时无法请求相机权限，请在系统设置中开启后重试。")
                        }
                    }
                }
            }
        }
    }

    @PermissionCallback
    fun lanCameraResult(invoke: Invoke) {
        val request = qrRequest?.takeIf { it.invoke === invoke } ?: return
        if (disposed || host.isFinishing || host.isDestroyed) finishQrScan(request, null, null)
        else if (cameraGranted()) openQrScanner(request)
        else finishQrScan(request, null, "未允许相机权限；请在系统设置 → 弦笺 → 权限中开启相机，${request.mode.fallback}。")
    }

    private fun openQrScanner(request: QrRequest, retries: Int = 14) {
        if (qrRequest !== request) return
        if (!activityResumed() || !host.hasWindowFocus()) {
            // The permission panel may still animate out after granting.
            if (retries > 0 && !disposed && !host.isFinishing && !host.isDestroyed) {
                mainHandler.postDelayed({ openQrScanner(request, retries - 1) }, 70L)
            } else finishQrScan(request, null, null)
            return
        }
        try {
            val scanner = LanQrScanner(host, request.mode) { code, error ->
                finishQrScan(request, code.takeIf { activityResumed() }, error.takeIf { activityResumed() })
            }
            qrScanner = scanner
            scanner.show()
        } catch (_: RuntimeException) {
            finishQrScan(request, null, "无法打开扫码页面，请返回重试，${request.mode.fallback}。")
        }
    }

    private fun finishQrScan(request: QrRequest, code: String?, error: String?) {
        if (qrRequest !== request) return
        qrRequest = null
        qrScanner = null
        if (error != null) request.invoke.reject(error)
        else request.invoke.resolve(JSObject().apply { if (code != null) put("code", code) })
    }

    private fun cancelQrScan() {
        val scanner = qrScanner
        if (scanner != null) scanner.cancel()
        else qrRequest?.let { finishQrScan(it, null, null) }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        cancelQrScan()
    }

    private var localNetworkRequestInFlight = false

    private fun localNetworkGranted() = ContextCompat.checkSelfPermission(
        host, Manifest.permission.ACCESS_LOCAL_NETWORK,
    ) == PackageManager.PERMISSION_GRANTED

    @Command
    fun localNetworkStatus(invoke: Invoke) {
        val required = lanPermissionRequired(Build.VERSION.SDK_INT, host.applicationInfo.targetSdkVersion)
        invoke.resolve(JSObject().put("granted", !required || localNetworkGranted()))
    }

    @Command
    fun localNetwork(invoke: Invoke) {
        host.runOnUiThread {
            val required = lanPermissionRequired(Build.VERSION.SDK_INT, host.applicationInfo.targetSdkVersion)
            val action = localNetworkPermissionAction(
                required = required,
                granted = required && localNetworkGranted(),
                foreground = !disposed && !host.isFinishing && !host.isDestroyed && host.hasWindowFocus(),
                requestPending = localNetworkRequestInFlight,
            )
            when (action) {
                LanPermissionAction.Allow -> invoke.resolve(JSObject().put("granted", true))
                LanPermissionAction.NotForeground -> invoke.reject("请回到弦笺前台后，再使用局域网互传。")
                LanPermissionAction.WaitForRequest -> invoke.reject("请先完成系统的本地网络权限确认。")
                LanPermissionAction.Request -> {
                    localNetworkRequestInFlight = true
                    try {
                        requestPermissionForAlias("localNetwork", invoke, "localNetworkResult")
                    } catch (_: RuntimeException) {
                        localNetworkRequestInFlight = false
                        invoke.reject("暂时无法请求本地网络权限。请在系统设置中为弦笺开启权限后重试。")
                    }
                }
            }
        }
    }

    @PermissionCallback
    fun localNetworkResult(invoke: Invoke) {
        localNetworkRequestInFlight = false
        if (disposed || host.isFinishing || host.isDestroyed) {
            invoke.reject("请回到弦笺前台后，再使用局域网互传。")
        } else {
            invoke.resolve(JSObject().put("granted", localNetworkGranted()))
        }
    }

    private var wifiMulticastLock: WifiManager.MulticastLock? = null
    private val multicastDeadline = Runnable { clearLanMulticast() }
    private val multicastLease by lazy {
        LanMulticastLease(
            acquire = ::takeWifiMulticast,
            release = ::releaseWifiMulticast,
            armDeadline = { mainHandler.postDelayed(multicastDeadline, MAX_MULTICAST_HOLD_MS) },
            disarmDeadline = { mainHandler.removeCallbacks(multicastDeadline) },
        )
    }

    private fun takeWifiMulticast(): Boolean {
        return try {
            val wifi = host.applicationContext.getSystemService(WifiManager::class.java) ?: return false
            val lock = wifiMulticastLock ?: wifi.createMulticastLock("StringNote:LAN").also {
                it.setReferenceCounted(false)
                wifiMulticastLock = it
            }
            if (!lock.isHeld) lock.acquire()
            lock.isHeld
        } catch (_: RuntimeException) {
            if (!releaseWifiMulticast() && !disposed) mainHandler.postDelayed(multicastDeadline, 1_000L)
            false // Wi-Fi discovery is optional; manual QR/IP stays available.
        }
    }

    private fun releaseWifiMulticast(): Boolean {
        val lock = wifiMulticastLock ?: return true
        return try {
            if (lock.isHeld) lock.release()
            wifiMulticastLock = null
            true
        } catch (_: RuntimeException) {
            false
        }
    }

    private fun clearLanMulticast(): Boolean {
        // Also retry any platform handle left behind by a failed acquisition.
        val released = multicastLease.clear() && releaseWifiMulticast()
        if (!released && !disposed) mainHandler.postDelayed(multicastDeadline, 1_000L)
        return released
    }

    @Command
    fun localMulticast(invoke: Invoke) {
        val active = invoke.parseArgs(MulticastArgs::class.java).active
        host.runOnUiThread {
            val foreground = !disposed && !host.isFinishing && !host.isDestroyed && host.hasWindowFocus() &&
                (host as? AppCompatActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.RESUMED) == true
            val allowed = foreground && (
                !lanPermissionRequired(Build.VERSION.SDK_INT, host.applicationInfo.targetSdkVersion) ||
                    localNetworkGranted()
            )
            val granted = when {
                !active -> clearLanMulticast()
                !allowed -> { clearLanMulticast(); false }
                else -> multicastLease.setActive(requested = true, allowed = true)
            }
            invoke.resolve(JSObject().put("granted", granted))
        }
    }

    private fun registerNoisyReceiver() {
        if (noisyRegistered || disposed) return
        runCatching {
            ContextCompat.registerReceiver(
                host,
                foregroundNoisy,
                IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            noisyRegistered = true
        }
    }

    private fun unregisterNoisyReceiver() {
        if (!noisyRegistered) return
        noisyRegistered = false
        runCatching { host.unregisterReceiver(foregroundNoisy) }
    }

    private fun releaseFocus() {
        val previous = focus
        focus = null
        focusTransientlyLost = false
        focusEpoch++
        unregisterNoisyReceiver()
        previous?.let { audio.abandonAudioFocusRequest(it) }
    }

    private fun requestFocus(): Boolean {
        if (focus != null && !focusTransientlyLost) {
            registerNoisyReceiver()
            return true
        }
        if (focus != null) {
            // Re-claiming focus manually during a transient loss requires a fresh OS request.
            releaseFocus()
        }
        val epoch = ++focusEpoch
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener({ change ->
                if (focus == null || epoch != focusEpoch) return@setOnAudioFocusChangeListener
                when (change) {
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                        // Keep the focus request & foreground service alive so Android delivers
                        // AUDIOFOCUS_GAIN once the notification/call completes; Rust pauses the
                        // active stream and owns the resume eligibility decision.
                        focusTransientlyLost = true
                        signal("focus-transient")
                    }
                    AudioManager.AUDIOFOCUS_GAIN -> {
                        focusTransientlyLost = false
                        signal("focus-gain")
                    }
                    AudioManager.AUDIOFOCUS_LOSS -> {
                        stopAudio()
                        signal(PracticePlaybackService.REASON_FOCUS_PERMANENT)
                    }
                    else -> if (change < 0) {
                        stopAudio()
                        signal(PracticePlaybackService.REASON_FOCUS_PERMANENT)
                    }
                }
            }, mainHandler).build()
        val granted = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (granted) {
            focus = request
            focusTransientlyLost = false
            registerNoisyReceiver()
        }
        return granted
    }

    private fun stopAudio() {
        PracticePlaybackService.end(host.applicationContext)
        releaseFocus()
    }

    @Command
    fun acquireFocus(invoke: Invoke) {
        val title = invoke.parseArgs(FocusArgs::class.java).backgroundTitle
        host.runOnUiThread {
            fun respond(granted: Boolean, session: Long = 0L) {
                invoke.resolve(JSObject().put("granted", granted).put("session", session))
            }
            if (host.isFinishing || host.isDestroyed) {
                respond(false)
            } else if (title == null) {
                respond(requestFocus())
            } else if (!resumed && !host.hasWindowFocus()) {
                respond(false)
            } else {
                PracticePlaybackService.start(host.applicationContext, title, { reason ->
                    releaseFocus()
                    signal(reason)
                }) { id ->
                    val granted = id != 0L && requestFocus()
                    if (id != 0L && !granted) PracticePlaybackService.end(host.applicationContext, id)
                    respond(granted, if (granted) id else 0L)
                }
            }
        }
    }

    @Command
    fun releaseAudio(invoke: Invoke) = host.runOnUiThread { stopAudio(); invoke.resolve() }

    @Command
    fun endBackground(invoke: Invoke) = host.runOnUiThread {
        PracticePlaybackService.end(host.applicationContext)
        invoke.resolve()
    }

    @Command
    fun finishBackground(invoke: Invoke) {
        val args = invoke.parseArgs(BackgroundSessionArgs::class.java)
        host.runOnUiThread {
            if (PracticePlaybackService.active(args.session)) {
                PracticePlaybackService.end(host.applicationContext, args.session, notify = args.timedOut)
                if (!args.timedOut) releaseFocus()
            }
            invoke.resolve()
        }
    }

    @Command
    fun backgroundActive(invoke: Invoke) = host.runOnUiThread {
        invoke.resolve(JSObject().put("granted", PracticePlaybackService.active()))
    }

    @Command
    fun setSystemBars(invoke: Invoke) {
        val dark = invoke.parseArgs(SystemBarsArgs::class.java).dark
        host.runOnUiThread {
            val controller = WindowInsetsControllerCompat(host.window, host.window.decorView)
            controller.isAppearanceLightStatusBars = !dark
            controller.isAppearanceLightNavigationBars = !dark
            invoke.resolve()
        }
    }

    override fun onResume(activity: AppCompatActivity) { resumed = true }

    override fun onPause(activity: AppCompatActivity) {
        qrScanner?.cancel()
        clearLanMulticast()
        resumed = false
        if (PracticePlaybackService.active()) {
            signal("background-keep")
        } else {
            stopAudio()
            signal("background")
        }
    }

    companion object {
        private const val PACK_MIME = "application/vnd.stringnote.practice-pack"
        private const val INBOX_CAPACITY = 8
        private const val NAME_TIMEOUT_MS = 2500L
        // Receiver invitations last 120 s; never leave Wi-Fi packet filtering
        // disabled indefinitely if the WebView closes or stops acknowledging.
        private const val MAX_MULTICAST_HOLD_MS = 125_000L
    }
}

package app.stringnote.desktop

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.WindowInsetsControllerCompat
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

@TauriPlugin(permissions = [Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO])])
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
    private var resumed = false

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

    private fun releaseFocus() {
        val previous = focus
        focus = null
        focusEpoch++
        previous?.let { audio.abandonAudioFocusRequest(it) }
    }

    private fun requestFocus(): Boolean {
        if (focus != null) return true
        val epoch = ++focusEpoch
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build())
            .setWillPauseWhenDucked(true)
            .setOnAudioFocusChangeListener({ change ->
                if (change < 0 && focus != null && epoch == focusEpoch) {
                    stopAudio()
                    signal("interrupted")
                }
            }, mainHandler).build()
        val granted = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        if (granted) focus = request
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
                PracticePlaybackService.start(host.applicationContext, title, {
                    releaseFocus()
                    signal("interrupted")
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
    }
}

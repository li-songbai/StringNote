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

@InvokeArg internal class BridgeArgs { lateinit var handler: Channel }
@InvokeArg internal class IncomingArgs { lateinit var token: String; var accept: Boolean = false }
@InvokeArg internal class FocusArgs { var backgroundTitle: String? = null }
@InvokeArg internal class BackgroundSessionArgs { var session: Long = 0L; var timedOut: Boolean = false }
@InvokeArg internal class ShareArgs { lateinit var directory: String; lateinit var filename: String }
@InvokeArg internal class SystemBarsArgs { var dark: Boolean = false }

@TauriPlugin(permissions = [Permission(alias = "microphone", strings = [Manifest.permission.RECORD_AUDIO])])
class PracticePlugin(private val host: Activity) : Plugin(host) {
    private data class Incoming(val token: String, val uri: Uri, val name: String)
    private var incoming: Incoming? = null
    private var events: Channel? = null
    private val audio by lazy { host.getSystemService(AudioManager::class.java) }
    private val mainHandler = Handler(Looper.getMainLooper())
    private var focus: AudioFocusRequest? = null
    private var focusEpoch = 0
    private var resumed = false

    private fun signal(kind: String) { events?.send(JSObject().put("kind", kind)) }

    @Suppress("DEPRECATION")
    private fun receive(intent: Intent) {
        val uri: Uri? = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> runCatching { intent.getParcelableExtra<android.os.Parcelable>(Intent.EXTRA_STREAM) as? Uri }.getOrNull()
            else -> null
        }
        if (uri?.scheme != "content") return
        val name = runCatching {
            host.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else null
            }
        }.getOrNull() ?: if (intent.type == PACK_MIME) "弦笺练琴包.xianpu.zip" else return
        if (!name.endsWith(".xianpu.zip", true) && !name.endsWith(".xianpupack", true)) return
        incoming = Incoming(UUID.randomUUID().toString(), uri, name.take(160))
        signal("incoming")
    }

    override fun onNewIntent(intent: Intent) { receive(intent) }

    @Command
    fun bridge(invoke: Invoke) {
        val handler = invoke.parseArgs(BridgeArgs::class.java).handler
        host.runOnUiThread {
            events = handler
            if (incoming == null) host.intent?.let { intent ->
                receive(intent)
                if (incoming != null) host.setIntent(Intent(Intent.ACTION_MAIN))
            }
            if (incoming != null) signal("incoming")
            invoke.resolve()
        }
    }

    @Command
    fun peek(invoke: Invoke) {
        host.runOnUiThread {
            val item = incoming
            invoke.resolve(JSObject().apply {
                if (item != null) { put("token", item.token); put("name", item.name) }
            })
        }
    }

    @Command
    fun consume(invoke: Invoke) {
        val args = invoke.parseArgs(IncomingArgs::class.java)
        host.runOnUiThread {
            val item = incoming?.takeIf { it.token == args.token }
            if (item == null) { invoke.reject("练琴包已更换或已处理。"); return@runOnUiThread }
            incoming = null
            if (!args.accept) { invoke.resolve(JSObject()); return@runOnUiThread }
            Thread {
                val dir = File(host.cacheDir, "stringnote-import")
                val file = File(dir, item.token)
                try {
                    dir.mkdirs()
                    val input = host.contentResolver.openInputStream(item.uri) ?: error("无法读取此文件。")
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
                    invoke.resolve(JSObject().put("file", item.token))
                } catch (e: Exception) {
                    file.delete()
                    invoke.reject(e.message ?: "无法读取练琴包。")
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

    companion object { private const val PACK_MIME = "application/vnd.stringnote.practice-pack" }
}

package app.stringnote.desktop

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.content.ContextCompat

// Same process as the Rust player. No restart after process death, no background microphone.
class PracticePlaybackService : Service() {
    private var serviceId = 0L
    private var session: MediaSession? = null
    private var noisyRegistered = false
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                interrupt(this@PracticePlaybackService, serviceId, REASON_DEVICE_DISCONNECTED)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun ensureChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "练琴后台续播", NotificationManager.IMPORTANCE_LOW))
    }

    private fun startForegroundCompat(notification: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIFICATION, notification)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val id = intent?.getLongExtra("id", 0L) ?: 0L
        if (id == 0L || id != currentId) {
            if (session == null) {
                // Satisfy Android 8+ startForegroundService contract even when cancelled before onStartCommand runs.
                runCatching {
                    ensureChannel()
                    val placeholder = Notification.Builder(this, CHANNEL)
                        .setSmallIcon(android.R.drawable.ic_media_play)
                        .setContentTitle("弦笺")
                        .build()
                    startForegroundCompat(placeholder)
                    stopForeground(STOP_FOREGROUND_REMOVE)
                }
                if (currentId == 0L) starting = false
                stopSelfResult(startId)
            }
            return START_NOT_STICKY
        }
        serviceId = id
        if (intent?.action == PAUSE) {
            interrupt(this, id, REASON_FOCUS_PERMANENT)
            return START_NOT_STICKY
        }
        runCatching {
            ensureChannel()
            session?.release()
            val media = MediaSession(this, "StringNotePractice").also {
                it.setCallback(object : MediaSession.Callback() {
                    override fun onPause() = interrupt(this@PracticePlaybackService, id, REASON_FOCUS_PERMANENT)
                    override fun onStop() = interrupt(this@PracticePlaybackService, id, REASON_FOCUS_PERMANENT)
                })
                it.setPlaybackState(PlaybackState.Builder()
                    .setActions(PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_STOP)
                    .setState(PlaybackState.STATE_PLAYING, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f).build())
                it.setMetadata(android.media.MediaMetadata.Builder()
                    .putString(android.media.MediaMetadata.METADATA_KEY_TITLE, title).build())
                it.isActive = true
            }
            session = media
            val immutable = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            val reopen = PendingIntent.getActivity(this, 9, Intent(this, MainActivity::class.java)
                .setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), immutable)
            val pause = PendingIntent.getService(this, 10, Intent(this, PracticePlaybackService::class.java)
                .setAction(PAUSE).putExtra("id", id), immutable)
            val notification = Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(title)
                .setContentText("弦笺 · 后台伴奏")
                .setContentIntent(reopen)
                .setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setStyle(Notification.MediaStyle().setMediaSession(media.sessionToken).setShowActionsInCompactView(0))
                .addAction(Notification.Action.Builder(
                    android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_pause), "暂停", pause).build())
                .build()
            startForegroundCompat(notification)
            starting = false
            if (!noisyRegistered) {
                ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
                    ContextCompat.RECEIVER_NOT_EXPORTED)
                noisyRegistered = true
            }
        }.onSuccess {
            ready = true
            val callback = startup
            startup = null
            callback?.invoke(id)
        }.onFailure {
            starting = false
            end(this, id)
        }
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) { interrupt(this, serviceId, REASON_FOCUS_PERMANENT) }

    override fun onDestroy() {
        starting = false
        if (noisyRegistered) unregisterReceiver(noisy)
        session?.release()
        super.onDestroy()
        // An OS-initiated service stop must pause the native player too.
        if (serviceId != 0L && currentId == serviceId) interrupt(this, serviceId, REASON_FOCUS_PERMANENT)
    }

    companion object {
        private const val CHANNEL = "stringnote_practice_playback"
        private const val NOTIFICATION = 8741
        private const val PAUSE = "app.stringnote.desktop.PAUSE_PRACTICE"
        const val REASON_FOCUS_PERMANENT = "focus-permanent"
        const val REASON_DEVICE_DISCONNECTED = "device-disconnected"
        private val main = Handler(Looper.getMainLooper())
        private var nextId = 0L
        private var currentId = 0L
        private var starting = false
        private var ready = false
        private var title = ""
        private var startup: ((Long) -> Unit)? = null
        private var stopped: ((String) -> Unit)? = null

        // This state and all callers are serialized on Android's main thread.
        fun active(id: Long = currentId) = id != 0L && id == currentId && ready

        fun start(context: Context, song: String, onStop: (String) -> Unit, result: (Long) -> Unit) {
            end(context)
            val id = ++nextId
            currentId = id
            title = song.trim().take(100).ifEmpty { "弦笺练琴伴奏" }
            startup = result
            stopped = onStop
            try {
                starting = true
                ContextCompat.startForegroundService(context, Intent(context, PracticePlaybackService::class.java).putExtra("id", id))
                main.postDelayed({ if (id == currentId && !ready) end(context, id) }, 3500)
            } catch (_: Exception) {
                starting = false
                end(context, id)
            }
        }

        fun end(
            context: Context,
            expected: Long = currentId,
            notify: Boolean = false,
            reason: String = REASON_FOCUS_PERMANENT,
        ) {
            if (expected == 0L || expected != currentId) return
            currentId = 0L
            ready = false
            val started = startup
            val cancelled = stopped
            startup = null
            stopped = null
            // Never call stopService while startForegroundService is still pending:
            // let onStartCommand satisfy Android's foreground contract and stopSelfResult cleanly.
            if (!starting) {
                context.stopService(Intent(context, PracticePlaybackService::class.java))
            }
            started?.invoke(0)
            if (notify) cancelled?.invoke(reason)
        }

        private fun interrupt(context: Context, id: Long, reason: String) =
            end(context, id, notify = true, reason = reason)
    }
}

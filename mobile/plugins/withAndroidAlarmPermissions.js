const {
  withAndroidManifest,
  withAppBuildGradle,
  withMainApplication,
  withDangerousMod
} = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const REQUIRED_PERMISSIONS = [
  'android.permission.USE_EXACT_ALARM',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.WAKE_LOCK',
  'android.permission.USE_FULL_SCREEN_INTENT',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.VIBRATE',
  'android.permission.RECORD_AUDIO',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'com.android.alarm.permission.SET_ALARM'
];

const KOTLIN_ALARM_STORE = `package com.pulsenote.ai

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

object PulseNoteAlarmStore {
    private const val PREFS_NAME = "pulsenote_native_alarms_v1"
    private const val KEY_ALARMS = "alarms_json"
    private const val TAG = "PulseNoteAlarm"

    @Synchronized
    fun syncAllAlarms(context: Context, alarmsJson: String): Int {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val oldJson = prefs.getString(KEY_ALARMS, "[]") ?: "[]"

        // Cancel previously scheduled alarms cleanly
        try {
            val oldArr = JSONArray(oldJson)
            for (i in 0 until oldArr.length()) {
                val obj = oldArr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "")
                if (id.isNotEmpty()) {
                    cancelAlarmIntent(context, id)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Error cancelling old alarms: \${e.message}")
        }

        val validToStore = JSONArray()
        var armedCount = 0
        val now = System.currentTimeMillis()

        try {
            val arr = JSONArray(alarmsJson)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val id = obj.optString("id", "")
                val title = obj.optString("title", "PulseNote Alarm")
                val rawInput = obj.optString("rawInput", "")
                var triggerAt = obj.optLong("triggerAtMillis", 0L)
                val repeatRule = obj.optString("repeatRule", "none")
                val intervalMs = obj.optLong("intervalMs", 0L)

                if (id.isEmpty() || triggerAt <= 0L) continue

                // Roll forward recurring alarms if their stored timestamp is in the past
                if (triggerAt <= now + 1000L) {
                    val step = when {
                        repeatRule == "daily" -> 24L * 3600L * 1000L
                        repeatRule == "weekly" -> 7L * 24L * 3600L * 1000L
                        intervalMs > 0L -> intervalMs
                        else -> 0L
                    }
                    if (step > 0L) {
                        while (triggerAt <= now + 1000L) {
                            triggerAt += step
                        }
                    } else {
                        continue
                    }
                }

                val savedObj = JSONObject().apply {
                    put("id", id)
                    put("title", title)
                    put("rawInput", rawInput)
                    put("triggerAtMillis", triggerAt)
                    put("repeatRule", repeatRule)
                    put("intervalMs", intervalMs)
                }
                validToStore.put(savedObj)
                if (scheduleExactHardwareAlarm(context, id, title, rawInput, triggerAt, repeatRule, intervalMs)) {
                    armedCount++
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed parsing alarms JSON: \${e.message}")
        }

        prefs.edit().putString(KEY_ALARMS, validToStore.toString()).apply()
        return armedCount
    }

    @Synchronized
    fun scheduleSingleAlarm(
        context: Context,
        id: String,
        title: String,
        rawInput: String,
        triggerAtMillis: Long,
        repeatRule: String,
        intervalMs: Long
    ): Boolean {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val currentStr = prefs.getString(KEY_ALARMS, "[]") ?: "[]"
        val nextArr = JSONArray()
        try {
            val arr = JSONArray(currentStr)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                if (obj.optString("id") != id) {
                    nextArr.put(obj)
                }
            }
        } catch (_: Exception) {}

        nextArr.put(JSONObject().apply {
            put("id", id)
            put("title", title)
            put("rawInput", rawInput)
            put("triggerAtMillis", triggerAtMillis)
            put("repeatRule", repeatRule)
            put("intervalMs", intervalMs)
        })
        prefs.edit().putString(KEY_ALARMS, nextArr.toString()).apply()
        return scheduleExactHardwareAlarm(context, id, title, rawInput, triggerAtMillis, repeatRule, intervalMs)
    }

    @Synchronized
    fun rescheduleAllFromStore(context: Context): Int {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val json = prefs.getString(KEY_ALARMS, "[]") ?: "[]"
        return syncAllAlarms(context, json)
    }

    @Synchronized
    fun getStoredCount(context: Context): Int {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val json = prefs.getString(KEY_ALARMS, "[]") ?: "[]"
        return try {
            JSONArray(json).length()
        } catch (_: Exception) {
            0
        }
    }

    fun scheduleExactHardwareAlarm(
        context: Context,
        id: String,
        title: String,
        rawInput: String,
        triggerAtMillis: Long,
        repeatRule: String,
        intervalMs: Long
    ): Boolean {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, PulseNoteAlarmReceiver::class.java).apply {
            action = PulseNoteAlarmReceiver.ACTION_TRIGGER_ALARM
            putExtra("id", id)
            putExtra("title", title)
            putExtra("rawInput", rawInput)
            putExtra("repeatRule", repeatRule)
            putExtra("intervalMs", intervalMs)
            putExtra("triggerAtMillis", triggerAtMillis)
        }
        val reqCode = id.hashCode() and 0x7FFFFFFF
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val operation = PendingIntent.getBroadcast(context, reqCode, intent, flags)

        val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?: Intent(context, MainActivity::class.java)
        val showPendingIntent = PendingIntent.getActivity(context, reqCode, launchIntent, flags)

        return try {
            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()
            if (canExact) {
                // setAlarmClock() bypasses Android Doze Mode completely and wakes the locked phone to the exact second!
                val clockInfo = AlarmManager.AlarmClockInfo(triggerAtMillis, showPendingIntent)
                alarmManager.setAlarmClock(clockInfo, operation)
            } else {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, operation)
            }
            Log.i(TAG, "Armed hardware alarm [\$title] for \$triggerAtMillis (canExact=\$canExact)")
            true
        } catch (e: SecurityException) {
            Log.w(TAG, "Exact alarm SecurityException, falling back to setAndAllowWhileIdle: \${e.message}")
            try {
                alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, operation)
                true
            } catch (_: Exception) {
                false
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to schedule hardware alarm: \${e.message}")
            false
        }
    }

    fun cancelAlarmIntent(context: Context, id: String) {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val intent = Intent(context, PulseNoteAlarmReceiver::class.java).apply {
            action = PulseNoteAlarmReceiver.ACTION_TRIGGER_ALARM
        }
        val reqCode = id.hashCode() and 0x7FFFFFFF
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val pending = PendingIntent.getBroadcast(context, reqCode, intent, flags)
        alarmManager.cancel(pending)
    }
}
`;

const KOTLIN_ALARM_SERVICE = `package com.pulsenote.ai

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Log
import androidx.core.app.NotificationCompat

class PulseNoteAlarmService : Service() {
    private var mediaPlayer: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val autoStopHandler = Handler(Looper.getMainLooper())
    private val autoStopRunnable = Runnable { stopSelf() }

    companion object {
        const val CHANNEL_ID = "pulsenote_fullscreen_alarm_v2"
        const val NOTIF_ID = 98765
        private const val TAG = "PulseNoteAlarmService"
        @Volatile var isRinging: Boolean = false
        @Volatile var ringingReminderId: String = ""
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val alarmId = intent?.getStringExtra("id") ?: "alarm"
        val title = intent?.getStringExtra("title") ?: "PulseNote Alarm"
        val rawInput = intent?.getStringExtra("rawInput") ?: "Time to complete your scheduled task!"

        isRinging = true
        ringingReminderId = alarmId

        createAlarmChannel()
        acquireWakeLock()

        val notification = buildFullScreenAlarmNotification(alarmId, title, rawInput)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            } else {
                startForeground(NOTIF_ID, notification)
            }
        } catch (e: Exception) {
            Log.e(TAG, "startForeground error: \${e.message}")
            try {
                startForeground(NOTIF_ID, notification)
            } catch (_: Exception) {}
        }

        startLoudAlarmAudio()
        startContinuousVibration()

        // Safety auto-stop after 3 minutes if unattended
        autoStopHandler.removeCallbacks(autoStopRunnable)
        autoStopHandler.postDelayed(autoStopRunnable, 3L * 60L * 1000L)

        return START_NOT_STICKY
    }

    private fun createAlarmChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val existing = nm.getNotificationChannel(CHANNEL_ID)
            if (existing == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "PulseNote Hardware Alarm Clock",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Full-screen loud alarm clock alerts that wake locked screens"
                    enableVibration(true)
                    setBypassDnd(true)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    // Sound is played by our dedicated USAGE_ALARM looping MediaPlayer so it ignores silent mode!
                    setSound(null, null)
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun buildFullScreenAlarmNotification(alarmId: String, title: String, rawInput: String): Notification {
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP
            )
            putExtra("alarmId", alarmId)
            putExtra("alarmTitle", title)
        }
        val fullScreenPendingIntent = PendingIntent.getActivity(this, 1001, launchIntent, flags)

        val stopIntent = Intent(this, PulseNoteAlarmReceiver::class.java).apply {
            action = PulseNoteAlarmReceiver.ACTION_STOP_ALARM
            putExtra("id", alarmId)
        }
        val stopPendingIntent = PendingIntent.getBroadcast(this, 1002, stopIntent, flags)

        val snoozeIntent = Intent(this, PulseNoteAlarmReceiver::class.java).apply {
            action = PulseNoteAlarmReceiver.ACTION_SNOOZE_10M
            putExtra("id", alarmId)
            putExtra("title", title)
            putExtra("rawInput", rawInput)
        }
        val snoozePendingIntent = PendingIntent.getBroadcast(this, 1003, snoozeIntent, flags)

        val bodyText = if (rawInput.isNotBlank()) rawInput else "Tap Stop or Snooze 10m"

        val notif = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(applicationInfo.icon)
            .setContentTitle("⏰ \$title")
            .setContentText(bodyText)
            .setStyle(NotificationCompat.BigTextStyle().bigText(bodyText))
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(fullScreenPendingIntent)
            .setFullScreenIntent(fullScreenPendingIntent, true)
            .addAction(0, "⏹️ Stop Alarm", stopPendingIntent)
            .addAction(0, "💤 Snooze 10m", snoozePendingIntent)
            .build()

        notif.flags = notif.flags or Notification.FLAG_INSISTENT or Notification.FLAG_NO_CLEAR
        return notif
    }

    @Suppress("DEPRECATION")
    private fun acquireWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = pm.newWakeLock(
                PowerManager.FULL_WAKE_LOCK or
                    PowerManager.ACQUIRE_CAUSES_WAKEUP or
                    PowerManager.ON_AFTER_RELEASE,
                "PulseNoteAI:AlarmScreenWakeLock"
            )
            wakeLock?.acquire(3L * 60L * 1000L)
        } catch (e: Exception) {
            Log.w(TAG, "WakeLock warning: \${e.message}")
        }
    }

    private fun startLoudAlarmAudio() {
        stopAlarmAudio()
        try {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

            val rawResId = resources.getIdentifier("alarm_ring", "raw", packageName)
            val uri: Uri = if (rawResId != 0) {
                Uri.parse("android.resource://\$packageName/\$rawResId")
            } else {
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            }

            mediaPlayer = MediaPlayer().apply {
                setAudioAttributes(attrs)
                setDataSource(this@PulseNoteAlarmService, uri)
                isLooping = true
                setVolume(1.0f, 1.0f)
                prepare()
                start()
            }
        } catch (e: Exception) {
            Log.e(TAG, "MediaPlayer alarm error, trying default system alarm URI: \${e.message}")
            try {
                val fallbackUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                if (fallbackUri != null) {
                    val attrs = AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build()
                    mediaPlayer = MediaPlayer().apply {
                        setAudioAttributes(attrs)
                        setDataSource(this@PulseNoteAlarmService, fallbackUri)
                        isLooping = true
                        prepare()
                        start()
                    }
                }
            } catch (_: Exception) {}
        }
    }

    private fun stopAlarmAudio() {
        try {
            mediaPlayer?.let {
                if (it.isPlaying) it.stop()
                it.release()
            }
        } catch (_: Exception) {}
        mediaPlayer = null
    }

    @Suppress("DEPRECATION")
    private fun startContinuousVibration() {
        try {
            vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
                vm.defaultVibrator
            } else {
                getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            }
            val pattern = longArrayOf(0, 600, 300, 600, 300, 900)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
            } else {
                vibrator?.vibrate(pattern, 0)
            }
        } catch (_: Exception) {}
    }

    override fun onDestroy() {
        isRinging = false
        ringingReminderId = ""
        autoStopHandler.removeCallbacks(autoStopRunnable)
        stopAlarmAudio()
        try {
            vibrator?.cancel()
        } catch (_: Exception) {}
        try {
            wakeLock?.let { if (it.isHeld) it.release() }
        } catch (_: Exception) {}
        super.onDestroy()
    }
}
`;

const KOTLIN_ALARM_RECEIVER = `package com.pulsenote.ai

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat

class PulseNoteAlarmReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_TRIGGER_ALARM = "com.pulsenote.ai.ACTION_TRIGGER_ALARM"
        const val ACTION_STOP_ALARM = "com.pulsenote.ai.ACTION_STOP_ALARM"
        const val ACTION_SNOOZE_10M = "com.pulsenote.ai.ACTION_SNOOZE_10M"
        private const val TAG = "PulseNoteAlarmReceiver"
    }

    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_STOP_ALARM -> {
                context.stopService(Intent(context, PulseNoteAlarmService::class.java))
            }

            ACTION_SNOOZE_10M -> {
                context.stopService(Intent(context, PulseNoteAlarmService::class.java))
                val id = intent.getStringExtra("id") ?: "snooze_\${System.currentTimeMillis()}"
                val title = intent.getStringExtra("title") ?: "Snoozed Alarm"
                val rawInput = intent.getStringExtra("rawInput") ?: ""
                val nextTrigger = System.currentTimeMillis() + 10L * 60L * 1000L
                PulseNoteAlarmStore.scheduleSingleAlarm(
                    context,
                    "\${id}_snooze",
                    title,
                    rawInput,
                    nextTrigger,
                    "none",
                    0L
                )
            }

            ACTION_TRIGGER_ALARM -> {
                val id = intent.getStringExtra("id") ?: "alarm"
                val title = intent.getStringExtra("title") ?: "PulseNote Alarm"
                val rawInput = intent.getStringExtra("rawInput") ?: ""
                val repeatRule = intent.getStringExtra("repeatRule") ?: "none"
                val intervalMs = intent.getLongExtra("intervalMs", 0L)
                val prevTrigger = intent.getLongExtra("triggerAtMillis", System.currentTimeMillis())

                Log.i(TAG, "Hardware alarm FIRED: \$title (repeat=\$repeatRule)")

                // 1. Immediately start Foreground Service with looping USAGE_ALARM MediaPlayer + Full-Screen Wake Lock!
                val serviceIntent = Intent(context, PulseNoteAlarmService::class.java).apply {
                    putExtra("id", id)
                    putExtra("title", title)
                    putExtra("rawInput", rawInput)
                }
                ContextCompat.startForegroundService(context, serviceIntent)

                // 2. If this alarm repeats daily, weekly, or every N hours/mins, IMMEDIATELY arm the next cycle right in Kotlin
                //    so daily alarms ring EVERY SINGLE DAY forever even if the user never opens the app!
                val stepMs = when {
                    repeatRule == "daily" -> 24L * 3600L * 1000L
                    repeatRule == "weekly" -> 7L * 24L * 3600L * 1000L
                    intervalMs > 0L -> intervalMs
                    else -> 0L
                }
                if (stepMs > 0L) {
                    var nextMs = prevTrigger + stepMs
                    val now = System.currentTimeMillis()
                    while (nextMs <= now + 5000L) {
                        nextMs += stepMs
                    }
                    PulseNoteAlarmStore.scheduleSingleAlarm(
                        context,
                        id,
                        title,
                        rawInput,
                        nextMs,
                        repeatRule,
                        intervalMs
                    )
                }
            }
        }
    }
}
`;

const KOTLIN_BOOT_RECEIVER = `package com.pulsenote.ai

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

class PulseNoteBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (
            action == Intent.ACTION_BOOT_COMPLETED ||
            action == Intent.ACTION_LOCKED_BOOT_COMPLETED ||
            action == Intent.ACTION_MY_PACKAGE_REPLACED ||
            action == AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED
        ) {
            val count = PulseNoteAlarmStore.rescheduleAllFromStore(context)
            Log.i("PulseNoteBootReceiver", "Re-armed \$count hardware alarms after \$action")
        }
    }
}
`;

const KOTLIN_ALARM_MODULE = `package com.pulsenote.ai

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class PulseNoteAlarmModule(private val reactCtx: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactCtx) {

    override fun getName(): String = "PulseNoteAlarm"

    @ReactMethod
    fun syncAlarms(alarmsJson: String, promise: Promise) {
        try {
            val armed = PulseNoteAlarmStore.syncAllAlarms(reactCtx, alarmsJson)
            promise.resolve(armed)
        } catch (e: Exception) {
            promise.reject("SYNC_ALARM_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun scheduleTestAlarm(secondsFromNow: Int, promise: Promise) {
        try {
            val secs = if (secondsFromNow < 5) 5 else secondsFromNow
            val triggerAt = System.currentTimeMillis() + secs * 1000L
            val ok = PulseNoteAlarmStore.scheduleExactHardwareAlarm(
                reactCtx,
                "pulsenote_test_alarm",
                "Test Lock-Screen Hardware Alarm",
                "If you hear this while your phone is locked, your Android Hardware Alarm Engine is 100% working!",
                triggerAt,
                "none",
                0L
            )
            promise.resolve(ok)
        } catch (e: Exception) {
            promise.reject("TEST_ALARM_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun stopRingingAlarm(promise: Promise) {
        try {
            reactCtx.stopService(Intent(reactCtx, PulseNoteAlarmService::class.java))
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("STOP_ALARM_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun getAlarmHealth(promise: Promise) {
        try {
            val am = reactCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
            val nm = reactCtx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val pm = reactCtx.getSystemService(Context.POWER_SERVICE) as PowerManager

            val canExact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
            val canFullScreen = Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent()
            val ignoringBattery = Build.VERSION.SDK_INT < Build.VERSION_CODES.M ||
                pm.isIgnoringBatteryOptimizations(reactCtx.packageName)
            val armedCount = PulseNoteAlarmStore.getStoredCount(reactCtx)

            val map = Arguments.createMap().apply {
                putBoolean("canScheduleExactAlarms", canExact)
                putBoolean("canUseFullScreenIntent", canFullScreen)
                putBoolean("isIgnoringBatteryOptimizations", ignoringBattery)
                putInt("armedCount", armedCount)
                putInt("androidSdk", Build.VERSION.SDK_INT)
                putBoolean("isRinging", PulseNoteAlarmService.isRinging)
                putString("ringingReminderId", PulseNoteAlarmService.ringingReminderId)
            }
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("HEALTH_ERR", e.message, e)
        }
    }

    @ReactMethod
    fun requestExactAlarmPermission() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                    data = Uri.parse("package:\${reactCtx.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactCtx.startActivity(intent)
            }
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun requestFullScreenIntentPermission() {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                    data = Uri.parse("package:\${reactCtx.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactCtx.startActivity(intent)
            }
        } catch (_: Exception) {}
    }

    @ReactMethod
    fun requestIgnoreBatteryOptimizations() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:\${reactCtx.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactCtx.startActivity(intent)
            }
        } catch (_: Exception) {
            try {
                val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactCtx.startActivity(fallback)
            } catch (_: Exception) {}
        }
    }
}
`;

const KOTLIN_ALARM_PACKAGE = `package com.pulsenote.ai

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PulseNoteAlarmPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(PulseNoteAlarmModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
`;

function withAndroidAlarmPermissions(config) {
  // 1. Add permissions, lock-screen MainActivity flags, Foreground Alarm Service, and Boot/Alarm Receivers to AndroidManifest.xml
  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;

    if (!manifest['uses-permission']) {
      manifest['uses-permission'] = [];
    }

    const existing = new Set(
      manifest['uses-permission'].map((p) => p.$ && p.$['android:name'])
    );

    for (const perm of REQUIRED_PERMISSIONS) {
      if (!existing.has(perm)) {
        manifest['uses-permission'].push({
          $: { 'android:name': perm }
        });
      }
    }

    const app = manifest.application && manifest.application[0];
    if (app) {
      if (Array.isArray(app.activity)) {
        const mainActivity = app.activity.find(
          (act) => act.$ && act.$['android:name'] === '.MainActivity'
        );
        if (mainActivity) {
          mainActivity.$['android:showWhenLocked'] = 'true';
          mainActivity.$['android:turnScreenOn'] = 'true';
        }
      }

      if (!app.service) app.service = [];
      if (!app.service.some((s) => s.$ && s.$['android:name'] === '.PulseNoteAlarmService')) {
        app.service.push({
          $: {
            'android:name': '.PulseNoteAlarmService',
            'android:exported': 'false',
            'android:foregroundServiceType': 'mediaPlayback'
          }
        });
      }

      if (!app.receiver) app.receiver = [];
      if (!app.receiver.some((r) => r.$ && r.$['android:name'] === '.PulseNoteAlarmReceiver')) {
        app.receiver.push({
          $: {
            'android:name': '.PulseNoteAlarmReceiver',
            'android:exported': 'false'
          }
        });
      }

      if (!app.receiver.some((r) => r.$ && r.$['android:name'] === '.PulseNoteBootReceiver')) {
        app.receiver.push({
          $: {
            'android:name': '.PulseNoteBootReceiver',
            'android:exported': 'true',
            'android:directBootAware': 'true'
          },
          'intent-filter': [
            {
              action: [
                { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
                { $: { 'android:name': 'android.intent.action.LOCKED_BOOT_COMPLETED' } },
                { $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } },
                { $: { 'android:name': 'android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED' } }
              ]
            }
          ]
        });
      }
    }

    return cfg;
  });

  // 2. Register PulseNoteAlarmPackage() inside MainApplication.kt
  config = withMainApplication(config, (cfg) => {
    if (cfg.modResults && typeof cfg.modResults.contents === 'string') {
      let contents = cfg.modResults.contents;
      if (!contents.includes('PulseNoteAlarmPackage()')) {
        contents = contents.replace(
          /PackageList\(this\)\.packages\.apply\s*\{/,
          'PackageList(this).packages.apply {\n              add(PulseNoteAlarmPackage())'
        );
      }
      cfg.modResults.contents = contents;
    }
    return cfg;
  });

  // 3. Support permanent Release Keystore via env vars or deterministic debug keystore
  config = withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults && typeof cfg.modResults.contents === 'string') {
      let contents = cfg.modResults.contents;
      const hasCustomKeystore = !!(
        process.env.ANDROID_KEYSTORE_PATH &&
        process.env.ANDROID_KEYSTORE_PASSWORD &&
        process.env.ANDROID_KEY_ALIAS &&
        process.env.ANDROID_KEY_PASSWORD
      );

      if (hasCustomKeystore && !contents.includes('signingConfigs.release')) {
        const releaseSigningBlock = `signingConfigs {
        release {
            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))
            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
            keyAlias System.getenv("ANDROID_KEY_ALIAS")
            keyPassword System.getenv("ANDROID_KEY_PASSWORD")
        }`;
        contents = contents.replace(/signingConfigs\s*\{/, releaseSigningBlock);
        contents = contents.replace(
          /release\s*\{/,
          'release {\n            signingConfig signingConfigs.release'
        );
      } else if (
        contents.includes('buildTypes {') &&
        contents.includes('release {') &&
        !contents.includes('signingConfig signingConfigs.debug')
      ) {
        contents = contents.replace(
          /release\s*\{/,
          'release {\n            signingConfig signingConfigs.debug'
        );
      }
      cfg.modResults.contents = contents;
    }
    return cfg;
  });

  // 4. Write the 6 Native Kotlin Alarm Clock Engine files + ProGuard R8 Keep Rules into android/app/
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const kotlinDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'pulsenote',
        'ai'
      );
      fs.mkdirSync(kotlinDir, { recursive: true });

      const files = {
        'PulseNoteAlarmStore.kt': KOTLIN_ALARM_STORE,
        'PulseNoteAlarmService.kt': KOTLIN_ALARM_SERVICE,
        'PulseNoteAlarmReceiver.kt': KOTLIN_ALARM_RECEIVER,
        'PulseNoteBootReceiver.kt': KOTLIN_BOOT_RECEIVER,
        'PulseNoteAlarmModule.kt': KOTLIN_ALARM_MODULE,
        'PulseNoteAlarmPackage.kt': KOTLIN_ALARM_PACKAGE
      };

      for (const [filename, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(kotlinDir, filename), content, 'utf8');
      }

      const proguardPath = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      if (fs.existsSync(proguardPath)) {
        const existingRules = fs.readFileSync(proguardPath, 'utf8');
        const extraRules =
          '\n# PulseNote AI Native Alarm & Expo Modules R8 Keep Rules\n-dontwarn expo.modules.**\n-keep class expo.modules.** { *; }\n-keep class com.pulsenote.ai.** { *; }\n';
        if (!existingRules.includes('PulseNote AI Native Alarm')) {
          fs.writeFileSync(proguardPath, existingRules + extraRules, 'utf8');
        }
      }
      return cfg;
    }
  ]);

  return config;
}

module.exports = withAndroidAlarmPermissions;

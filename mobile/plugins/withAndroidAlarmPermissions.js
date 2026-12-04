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

const PULSE_ALARM_STORE_KT = `package com.pulsenote.ai

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

data class PulseAlarmItem(
  val id: String,
  val title: String,
  val body: String,
  val triggerAtMillis: Long,
  val repeatRule: String,
  val intervalMs: Long
)

object PulseAlarmStore {
  private const val PREFS_NAME = "pulsenote_native_hardware_alarms"
  private const val KEY_ALARMS = "alarms_json"

  fun saveAlarms(context: Context, items: List<PulseAlarmItem>) {
    val arr = JSONArray()
    for (item in items) {
      val obj = JSONObject()
      obj.put("id", item.id)
      obj.put("title", item.title)
      obj.put("body", item.body)
      obj.put("triggerAtMillis", item.triggerAtMillis)
      obj.put("repeatRule", item.repeatRule)
      obj.put("intervalMs", item.intervalMs)
      arr.put(obj)
    }
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_ALARMS, arr.toString())
      .apply()
  }

  fun loadAlarms(context: Context): MutableList<PulseAlarmItem> {
    val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(KEY_ALARMS, "[]") ?: "[]"
    val list = mutableListOf<PulseAlarmItem>()
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val obj = arr.getJSONObject(i)
        list.add(
          PulseAlarmItem(
            id = obj.optString("id", ""),
            title = obj.optString("title", "PulseNote Alarm"),
            body = obj.optString("body", ""),
            triggerAtMillis = obj.optLong("triggerAtMillis", 0L),
            repeatRule = obj.optString("repeatRule", "none"),
            intervalMs = obj.optLong("intervalMs", 0L)
          )
        )
      }
    } catch (_: Exception) {}
    return list
  }

  fun parseJsonList(jsonStr: String): List<PulseAlarmItem> {
    val list = mutableListOf<PulseAlarmItem>()
    try {
      val arr = JSONArray(jsonStr)
      for (i in 0 until arr.length()) {
        val obj = arr.getJSONObject(i)
        val id = obj.optString("id", "")
        if (id.isNotEmpty()) {
          list.add(
            PulseAlarmItem(
              id = id,
              title = obj.optString("title", "PulseNote Alarm"),
              body = obj.optString("body", ""),
              triggerAtMillis = obj.optLong("triggerAtMillis", 0L),
              repeatRule = obj.optString("repeatRule", "none"),
              intervalMs = obj.optLong("intervalMs", 0L)
            )
          )
        }
      }
    } catch (_: Exception) {}
    return list
  }
}
`;

const PULSE_ALARM_SCHEDULER_KT = `package com.pulsenote.ai

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log

object PulseAlarmScheduler {
  private const val TAG = "PulseAlarmScheduler"

  private fun requestCodeForId(id: String): Int = id.hashCode() and 0x7fffffff

  private fun buildTriggerPendingIntent(context: Context, item: PulseAlarmItem): PendingIntent {
    val intent = Intent(context, PulseAlarmReceiver::class.java).apply {
      action = PulseAlarmReceiver.ACTION_RING_ALARM
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_ID, item.id)
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_TITLE, item.title)
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_BODY, item.body)
      putExtra(PulseAlarmReceiver.EXTRA_REPEAT_RULE, item.repeatRule)
      putExtra(PulseAlarmReceiver.EXTRA_INTERVAL_MS, item.intervalMs)
      putExtra(PulseAlarmReceiver.EXTRA_TRIGGER_AT, item.triggerAtMillis)
    }
    return PendingIntent.getBroadcast(
      context,
      requestCodeForId(item.id),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun buildShowAppPendingIntent(context: Context, alarmId: String): PendingIntent {
    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: Intent(context, MainActivity::class.java)
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    launchIntent.putExtra(PulseAlarmReceiver.EXTRA_ALARM_ID, alarmId)
    return PendingIntent.getActivity(
      context,
      requestCodeForId(alarmId),
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  fun scheduleSingle(context: Context, item: PulseAlarmItem): Boolean {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val now = System.currentTimeMillis()
    var targetMillis = item.triggerAtMillis

    // Advance past timestamps for recurring alarms so they always point to the next future occurrence
    if (targetMillis <= now + 1000L && item.intervalMs > 0L) {
      while (targetMillis <= now + 1000L) {
        targetMillis += item.intervalMs
      }
    }

    if (targetMillis <= now + 500L) {
      return false
    }

    val updatedItem = item.copy(triggerAtMillis = targetMillis)
    val operation = buildTriggerPendingIntent(context, updatedItem)
    val showIntent = buildShowAppPendingIntent(context, updatedItem.id)

    return try {
      // AlarmManager.setAlarmClock() is the strongest Android hardware alarm API:
      // It bypasses Doze mode, wakes sleeping CPUs on the exact second, and shows the alarm icon.
      val info = AlarmManager.AlarmClockInfo(targetMillis, showIntent)
      alarmManager.setAlarmClock(info, operation)
      Log.i(TAG, "Armed setAlarmClock for \${updatedItem.title} at \$targetMillis")
      true
    } catch (sec: SecurityException) {
      Log.w(TAG, "setAlarmClock SecurityException, falling back to setAndAllowWhileIdle: \${sec.message}")
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, targetMillis, operation)
        } else {
          alarmManager.set(AlarmManager.RTC_WAKEUP, targetMillis, operation)
        }
        true
      } catch (_: Exception) {
        false
      }
    } catch (e: Exception) {
      Log.e(TAG, "Failed to schedule alarm \${item.id}: \${e.message}")
      false
    }
  }

  fun cancelById(context: Context, id: String) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val intent = Intent(context, PulseAlarmReceiver::class.java).apply {
      action = PulseAlarmReceiver.ACTION_RING_ALARM
    }
    val pi = PendingIntent.getBroadcast(
      context,
      requestCodeForId(id),
      intent,
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
    )
    if (pi != null) {
      alarmManager.cancel(pi)
      pi.cancel()
    }
  }

  @Synchronized
  fun syncAll(context: Context, newItems: List<PulseAlarmItem>): Int {
    val oldItems = PulseAlarmStore.loadAlarms(context)
    val newIds = newItems.map { it.id }.toSet()

    // Cancel any alarms that were deleted or completed
    for (old in oldItems) {
      if (!newIds.contains(old.id)) {
        cancelById(context, old.id)
      }
    }

    val armedList = mutableListOf<PulseAlarmItem>()
    val now = System.currentTimeMillis()
    for (item in newItems) {
      var targetMillis = item.triggerAtMillis
      if (targetMillis <= now + 1000L && item.intervalMs > 0L) {
        while (targetMillis <= now + 1000L) {
          targetMillis += item.intervalMs
        }
      }
      val normalized = item.copy(triggerAtMillis = targetMillis)
      if (scheduleSingle(context, normalized)) {
        armedList.add(normalized)
      }
    }

    PulseAlarmStore.saveAlarms(context, armedList)
    return armedList.size
  }

  @Synchronized
  fun rescheduleAllSaved(context: Context): Int {
    val saved = PulseAlarmStore.loadAlarms(context)
    return syncAll(context, saved)
  }
}
`;

const PULSE_ALARM_SERVICE_KT = `package com.pulsenote.ai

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
import androidx.core.app.NotificationCompat

class PulseAlarmService : Service() {
  companion object {
    const val CHANNEL_ID = "pulsenote_hardware_alarm_ring_v2"
    const val NOTIFICATION_ID = 99401

    @Volatile
    var isRinging: Boolean = false

    @Volatile
    var activeReminderId: String? = null
  }

  private var mediaPlayer: MediaPlayer? = null
  private var vibrator: Vibrator? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private val autoStopHandler = Handler(Looper.getMainLooper())
  private val autoStopRunnable = Runnable { stopSelf() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val alarmId = intent?.getStringExtra(PulseAlarmReceiver.EXTRA_ALARM_ID) ?: "alarm"
    val title = intent?.getStringExtra(PulseAlarmReceiver.EXTRA_ALARM_TITLE) ?: "PulseNote Alarm"
    val body = intent?.getStringExtra(PulseAlarmReceiver.EXTRA_ALARM_BODY) ?: "Time for your scheduled task!"

    isRinging = true
    activeReminderId = alarmId

    acquireScreenWakeLock()
    createAlarmChannel()

    val notification = buildFullScreenAlarmNotification(alarmId, title, body)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }

    startLoudAlarmAudio()
    startAlarmVibration()

    // Auto-stop safety after 3 minutes so battery is never drained if phone is unattended
    autoStopHandler.removeCallbacks(autoStopRunnable)
    autoStopHandler.postDelayed(autoStopRunnable, 180_000L)

    return START_NOT_STICKY
  }

  private fun acquireScreenWakeLock() {
    try {
      val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
      if (wakeLock == null) {
        @Suppress("DEPRECATION")
        wakeLock = pm.newWakeLock(
          PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
            PowerManager.ACQUIRE_CAUSES_WAKEUP or
            PowerManager.ON_AFTER_RELEASE,
          "PulseNoteAI:HardwareAlarmWakeLock"
        )
      }
      if (wakeLock?.isHeld == false) {
        wakeLock?.acquire(180_000L)
      }
    } catch (_: Exception) {}
  }

  private fun createAlarmChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      val channel = NotificationChannel(
        CHANNEL_ID,
        "PulseNote Ringing Alarm Clock",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Full-screen ringing alarm clock notifications that wake locked screens"
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setBypassDnd(true)
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 700, 350, 700, 350, 900)
        // MediaPlayer plays continuous audio on USAGE_ALARM directly, so channel itself stays silent to avoid echo
        setSound(null, null)
      }
      nm.createNotificationChannel(channel)
    }
  }

  private fun buildFullScreenAlarmNotification(alarmId: String, title: String, body: String): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_SINGLE_TOP
      )
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_ID, alarmId)
    }
    val fullScreenPendingIntent = PendingIntent.getActivity(
      this,
      1001,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val stopIntent = Intent(this, PulseAlarmReceiver::class.java).apply {
      action = PulseAlarmReceiver.ACTION_STOP_ALARM
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_ID, alarmId)
    }
    val stopPendingIntent = PendingIntent.getBroadcast(
      this,
      1002,
      stopIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val snoozeIntent = Intent(this, PulseAlarmReceiver::class.java).apply {
      action = PulseAlarmReceiver.ACTION_SNOOZE_ALARM
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_ID, alarmId)
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_TITLE, title)
      putExtra(PulseAlarmReceiver.EXTRA_ALARM_BODY, body)
    }
    val snoozePendingIntent = PendingIntent.getBroadcast(
      this,
      1003,
      snoozeIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val notif = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle("⏰ ALARM: \$title")
      .setContentText(if (body.isNotEmpty()) body else "Tap to open or dismiss your scheduled alarm")
      .setStyle(NotificationCompat.BigTextStyle().bigText(if (body.isNotEmpty()) body else title))
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setContentIntent(fullScreenPendingIntent)
      .setFullScreenIntent(fullScreenPendingIntent, true)
      .addAction(0, "✅ STOP ALARM", stopPendingIntent)
      .addAction(0, "💤 SNOOZE 5m", snoozePendingIntent)
      .build()

    notif.flags = notif.flags or Notification.FLAG_INSISTENT or Notification.FLAG_NO_CLEAR
    return notif
  }

  private fun startLoudAlarmAudio() {
    stopLoudAlarmAudio()
    try {
      val rawResId = resources.getIdentifier("alarm_ring", "raw", packageName)
      val alarmUri: Uri = if (rawResId != 0) {
        Uri.parse("android.resource://\$packageName/\$rawResId")
      } else {
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
          ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      }

      val player = MediaPlayer().apply {
        setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()
        )
        setDataSource(applicationContext, alarmUri)
        isLooping = true
        prepare()
        start()
      }
      mediaPlayer = player
    } catch (_: Exception) {
      // Fallback to default system alarm ringtone
      try {
        val fallbackUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
        val player = MediaPlayer().apply {
          setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_ALARM)
              .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
              .build()
          )
          setDataSource(applicationContext, fallbackUri)
          isLooping = true
          prepare()
          start()
        }
        mediaPlayer = player
      } catch (_: Exception) {}
    }
  }

  private fun stopLoudAlarmAudio() {
    try {
      mediaPlayer?.let {
        if (it.isPlaying) it.stop()
        it.release()
      }
    } catch (_: Exception) {}
    mediaPlayer = null
  }

  private fun startAlarmVibration() {
    try {
      vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager
        vm.defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
      }

      val pattern = longArrayOf(0, 700, 400, 700, 400)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
      } else {
        @Suppress("DEPRECATION")
        vibrator?.vibrate(pattern, 0)
      }
    } catch (_: Exception) {}
  }

  override fun onDestroy() {
    super.onDestroy()
    isRinging = false
    activeReminderId = null
    autoStopHandler.removeCallbacks(autoStopRunnable)
    stopLoudAlarmAudio()
    try {
      vibrator?.cancel()
    } catch (_: Exception) {}
    try {
      if (wakeLock?.isHeld == true) {
        wakeLock?.release()
      }
    } catch (_: Exception) {}
  }
}
`;

const PULSE_ALARM_RECEIVER_KT = `package com.pulsenote.ai

import android.app.AlarmManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class PulseAlarmReceiver : BroadcastReceiver() {
  companion object {
    const val ACTION_RING_ALARM = "com.pulsenote.ai.ACTION_RING_ALARM"
    const val ACTION_STOP_ALARM = "com.pulsenote.ai.ACTION_STOP_ALARM"
    const val ACTION_SNOOZE_ALARM = "com.pulsenote.ai.ACTION_SNOOZE_ALARM"

    const val EXTRA_ALARM_ID = "alarm_id"
    const val EXTRA_ALARM_TITLE = "alarm_title"
    const val EXTRA_ALARM_BODY = "alarm_body"
    const val EXTRA_REPEAT_RULE = "repeat_rule"
    const val EXTRA_INTERVAL_MS = "interval_ms"
    const val EXTRA_TRIGGER_AT = "trigger_at"
  }

  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      ACTION_RING_ALARM -> {
        val alarmId = intent.getStringExtra(EXTRA_ALARM_ID) ?: "alarm"
        val title = intent.getStringExtra(EXTRA_ALARM_TITLE) ?: "PulseNote Alarm"
        val body = intent.getStringExtra(EXTRA_ALARM_BODY) ?: ""
        val repeatRule = intent.getStringExtra(EXTRA_REPEAT_RULE) ?: "none"
        val intervalMs = intent.getLongExtra(EXTRA_INTERVAL_MS, 0L)
        val triggerAt = intent.getLongExtra(EXTRA_TRIGGER_AT, System.currentTimeMillis())

        // 1. Immediately start Foreground Ringing Service (loud continuous alarm + lock-screen wake-up!)
        val serviceIntent = Intent(context, PulseAlarmService::class.java).apply {
          putExtra(EXTRA_ALARM_ID, alarmId)
          putExtra(EXTRA_ALARM_TITLE, title)
          putExtra(EXTRA_ALARM_BODY, body)
        }
        ContextCompat.startForegroundService(context, serviceIntent)

        // 2. If this is a daily/weekly/interval recurring alarm, AUTOMATICALLY arm the next cycle
        //    right here in native Kotlin — works every single day forever even if app is NEVER opened!
        if (intervalMs > 0L && repeatRule != "none") {
          var nextTrigger = triggerAt + intervalMs
          val now = System.currentTimeMillis()
          while (nextTrigger <= now + 5000L) {
            nextTrigger += intervalMs
          }
          val nextItem = PulseAlarmItem(
            id = alarmId,
            title = title,
            body = body,
            triggerAtMillis = nextTrigger,
            repeatRule = repeatRule,
            intervalMs = intervalMs
          )
          PulseAlarmScheduler.scheduleSingle(context, nextItem)

          // Persist updated trigger time in native store so reboots keep it too
          val all = PulseAlarmStore.loadAlarms(context)
          val updated = all.map { if (it.id == alarmId) nextItem else it }
          PulseAlarmStore.saveAlarms(context, updated)
        }
      }

      ACTION_STOP_ALARM -> {
        context.stopService(Intent(context, PulseAlarmService::class.java))
      }

      ACTION_SNOOZE_ALARM -> {
        context.stopService(Intent(context, PulseAlarmService::class.java))
        val alarmId = intent.getStringExtra(EXTRA_ALARM_ID) ?: "snooze_\${System.currentTimeMillis()}"
        val title = intent.getStringExtra(EXTRA_ALARM_TITLE) ?: "Snoozed Alarm"
        val body = intent.getStringExtra(EXTRA_ALARM_BODY) ?: ""
        val snoozeItem = PulseAlarmItem(
          id = "\${alarmId}_snooze",
          title = "\$title (Snoozed)",
          body = body,
          triggerAtMillis = System.currentTimeMillis() + 5 * 60 * 1000L,
          repeatRule = "none",
          intervalMs = 0L
        )
        PulseAlarmScheduler.scheduleSingle(context, snoozeItem)
      }

      Intent.ACTION_BOOT_COMPLETED,
      "android.intent.action.LOCKED_BOOT_COMPLETED",
      Intent.ACTION_MY_PACKAGE_REPLACED,
      AlarmManager.ACTION_SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED -> {
        PulseAlarmScheduler.rescheduleAllSaved(context)
      }
    }
  }
}
`;

const PULSE_ALARM_MODULE_KT = `package com.pulsenote.ai

import android.app.AlarmManager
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

class PulseAlarmModule(private val reactCtx: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactCtx) {

  override fun getName(): String = "PulseAlarmModule"

  @ReactMethod
  fun syncAlarms(alarmsJson: String, promise: Promise) {
    try {
      val items = PulseAlarmStore.parseJsonList(alarmsJson)
      val count = PulseAlarmScheduler.syncAll(reactCtx.applicationContext, items)
      promise.resolve(count)
    } catch (e: Exception) {
      promise.reject("SYNC_ALARMS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun stopRinging(promise: Promise) {
    try {
      reactCtx.applicationContext.stopService(
        Intent(reactCtx.applicationContext, PulseAlarmService::class.java)
      )
      promise.resolve(true)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun getAlarmDiagnostics(promise: Promise) {
    try {
      val alarmManager = reactCtx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
      val canScheduleExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        alarmManager.canScheduleExactAlarms()
      } else {
        true
      }

      val pm = reactCtx.getSystemService(Context.POWER_SERVICE) as PowerManager
      val isIgnoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        pm.isIgnoringBatteryOptimizations(reactCtx.packageName)
      } else {
        true
      }

      val saved = PulseAlarmStore.loadAlarms(reactCtx.applicationContext)
      val result = Arguments.createMap().apply {
        putBoolean("canScheduleExactAlarms", canScheduleExact)
        putBoolean("isIgnoringBatteryOptimizations", isIgnoringBattery)
        putInt("armedCount", saved.size)
        putBoolean("isRinging", PulseAlarmService.isRinging)
        putString("ringingReminderId", PulseAlarmService.activeReminderId ?: "")
      }
      promise.resolve(result)
    } catch (e: Exception) {
      promise.reject("DIAGNOSTICS_ERROR", e.message, e)
    }
  }

  @ReactMethod
  fun openExactAlarmSettings() {
    try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
          data = Uri.parse("package:\${reactCtx.packageName}")
        }
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.parse("package:\${reactCtx.packageName}")
        }
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      reactCtx.startActivity(intent)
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

const PULSE_ALARM_PACKAGE_KT = `package com.pulsenote.ai

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class PulseAlarmPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(PulseAlarmModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;

function withAndroidAlarmPermissions(config) {
  // 1. Add permissions, showWhenLocked/turnScreenOn, PulseAlarmReceiver, and PulseAlarmService to AndroidManifest.xml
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

      // Register PulseAlarmService (Foreground MediaPlayback Alarm Service)
      if (!app.service) app.service = [];
      const hasService = app.service.some(
        (s) => s.$ && s.$['android:name'] === '.PulseAlarmService'
      );
      if (!hasService) {
        app.service.push({
          $: {
            'android:name': '.PulseAlarmService',
            'android:exported': 'false',
            'android:foregroundServiceType': 'mediaPlayback'
          }
        });
      }

      // Register PulseAlarmReceiver (AlarmManager + Boot Completed + Package Replaced Receiver)
      if (!app.receiver) app.receiver = [];
      const hasReceiver = app.receiver.some(
        (r) => r.$ && r.$['android:name'] === '.PulseAlarmReceiver'
      );
      if (!hasReceiver) {
        app.receiver.push({
          $: {
            'android:name': '.PulseAlarmReceiver',
            'android:enabled': 'true',
            'android:exported': 'true'
          },
          'intent-filter': [
            {
              action: [
                { $: { 'android:name': 'com.pulsenote.ai.ACTION_RING_ALARM' } },
                { $: { 'android:name': 'com.pulsenote.ai.ACTION_STOP_ALARM' } },
                { $: { 'android:name': 'com.pulsenote.ai.ACTION_SNOOZE_ALARM' } },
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

  // 2. Register PulseAlarmPackage() inside MainApplication.kt
  config = withMainApplication(config, (cfg) => {
    if (cfg.modResults && typeof cfg.modResults.contents === 'string') {
      let contents = cfg.modResults.contents;
      if (!contents.includes('add(PulseAlarmPackage())')) {
        contents = contents.replace(
          'PackageList(this).packages.apply {',
          'PackageList(this).packages.apply {\n          add(PulseAlarmPackage())'
        );
      }
      cfg.modResults.contents = contents;
    }
    return cfg;
  });

  // 3. Support permanent Release Keystore via env vars or fallback to Expo deterministic debug keystore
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

  // 4. Write all 5 native Kotlin files + R8 keep rules during Expo prebuild
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const javaDir = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        'com',
        'pulsenote',
        'ai'
      );
      fs.mkdirSync(javaDir, { recursive: true });

      fs.writeFileSync(path.join(javaDir, 'PulseAlarmStore.kt'), PULSE_ALARM_STORE_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'PulseAlarmScheduler.kt'), PULSE_ALARM_SCHEDULER_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'PulseAlarmService.kt'), PULSE_ALARM_SERVICE_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'PulseAlarmReceiver.kt'), PULSE_ALARM_RECEIVER_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'PulseAlarmModule.kt'), PULSE_ALARM_MODULE_KT, 'utf8');
      fs.writeFileSync(path.join(javaDir, 'PulseAlarmPackage.kt'), PULSE_ALARM_PACKAGE_KT, 'utf8');

      const proguardPath = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      if (fs.existsSync(proguardPath)) {
        const existingRules = fs.readFileSync(proguardPath, 'utf8');
        const extraRules =
          '\n# PulseNote AI Native Alarm & Expo R8 Keep Rules\n-dontwarn expo.modules.**\n-keep class expo.modules.** { *; }\n-keep class com.pulsenote.ai.** { *; }\n';
        if (!existingRules.includes('PulseNote AI Native Alarm & Expo R8 Keep Rules')) {
          fs.writeFileSync(proguardPath, existingRules + extraRules, 'utf8');
        }
      }
      return cfg;
    }
  ]);

  return config;
}

module.exports = withAndroidAlarmPermissions;

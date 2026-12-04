import { Platform, Linking, NativeModules } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getLocalRepeatRuleMeta } from './localParser';

export const ALARM_CHANNEL_ID = 'pulsenote-hardware-alarm-v1';
export const ALARM_CATEGORY_ID = 'PULSENOTE_ALARM_ACTIONS';

const { PulseAlarmModule } = NativeModules || {};

let initialized = false;

/**
 * Configures Android notification permissions and verifies our native Kotlin
 * Hardware AlarmClock Service (`PulseAlarmModule` / `AlarmManager.setAlarmClock`).
 */
export async function initializeNativeAndroidAlarms() {
  if (Platform.OS === 'web') {
    return {
      granted: false,
      scheduledCount: 0,
      canScheduleExactAlarms: false,
      isIgnoringBatteryOptimizations: false,
      isRinging: false,
      ringingReminderId: ''
    };
  }

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      priority: Notifications.AndroidNotificationPriority.MAX
    })
  });

  // Request runtime notification permission (Android 13+ POST_NOTIFICATIONS & iOS)
  let finalStatus = 'undetermined';
  try {
    const existing = await Notifications.getPermissionsAsync();
    finalStatus = existing.status;
    if (finalStatus !== 'granted') {
      const req = await Notifications.requestPermissionsAsync({
        ios: {
          allowAlert: true,
          allowBadge: true,
          allowSound: true,
          allowCriticalAlerts: true
        }
      });
      finalStatus = req.status;
    }
  } catch (err) {
    console.warn('Permission request warning:', err?.message);
  }

  initialized = true;
  const diag = await getNativeAlarmDiagnostics();
  return {
    granted: finalStatus === 'granted',
    scheduledCount: diag.armedCount,
    ...diag
  };
}

export async function getNativeAlarmDiagnostics() {
  if (Platform.OS === 'android' && PulseAlarmModule && PulseAlarmModule.getAlarmDiagnostics) {
    try {
      const diag = await PulseAlarmModule.getAlarmDiagnostics();
      return {
        canScheduleExactAlarms: !!diag?.canScheduleExactAlarms,
        isIgnoringBatteryOptimizations: !!diag?.isIgnoringBatteryOptimizations,
        armedCount: Number(diag?.armedCount || 0),
        isRinging: !!diag?.isRinging,
        ringingReminderId: diag?.ringingReminderId || ''
      };
    } catch (e) {}
  }
  return {
    canScheduleExactAlarms: true,
    isIgnoringBatteryOptimizations: true,
    armedCount: 0,
    isRinging: false,
    ringingReminderId: ''
  };
}

/**
 * Stops the native Android Foreground Alarm Service (`PulseAlarmService`) immediately
 * when the user completes, snoozes, or dismisses an alarm inside the app.
 */
export async function stopNativeHardwareRinging() {
  if (Platform.OS === 'android' && PulseAlarmModule && PulseAlarmModule.stopRinging) {
    try {
      await PulseAlarmModule.stopRinging();
    } catch (e) {}
  }
}

/**
 * Syncs ALL active (pending / snoozed) reminders directly into our native Kotlin
 * `PulseAlarmScheduler` (`AlarmManager.setAlarmClock()` + `PulseAlarmService` loud looping audio + Full-Screen Wake-Up!).
 *
 * - Daily recurring alarms auto-reschedule +24h right inside Kotlin `PulseAlarmReceiver` even if app is NEVER opened!
 * - Custom intervals (e.g. every 3 hours) auto-reschedule +intervalMs right inside Kotlin!
 * - Survives Doze Mode, screen lock, app swipe-close, silent/DND mode, and phone reboots!
 */
export async function syncAllNativeAndroidAlarms(reminders = []) {
  if (Platform.OS === 'web') return 0;
  if (!initialized) {
    await initializeNativeAndroidAlarms();
  }

  const now = Date.now();
  const active = reminders.filter(
    (r) => r.status === 'pending' || r.status === 'snoozed'
  );

  // Use our dedicated native Kotlin AlarmClock + Foreground Ringing Service on Android!
  if (Platform.OS === 'android' && PulseAlarmModule && PulseAlarmModule.syncAlarms) {
    try {
      // Cancel any old expo-notifications leftovers so alarms don't double-fire
      await Notifications.cancelAllScheduledNotificationsAsync().catch(() => {});

      const payload = [];
      for (const rem of active) {
        const schedDate = new Date(rem.scheduled_at);
        if (isNaN(schedDate.getTime())) continue;

        const repeatRule = rem.repeat_rule || 'none';
        const repeatMeta = getLocalRepeatRuleMeta(repeatRule);
        const intervalMs = repeatMeta.isRecurring ? repeatMeta.intervalMs : 0;

        let triggerAtMillis = schedDate.getTime();
        if (triggerAtMillis <= now + 1000 && intervalMs > 0) {
          while (triggerAtMillis <= now + 1000) {
            triggerAtMillis += intervalMs;
          }
        }
        if (triggerAtMillis <= now + 500) continue;

        payload.push({
          id: String(rem.id),
          title: rem.title || 'PulseNote Alarm',
          body: rem.raw_input || '',
          triggerAtMillis,
          repeatRule,
          intervalMs
        });
      }

      const armedCount = await PulseAlarmModule.syncAlarms(JSON.stringify(payload));
      return Number(armedCount || 0);
    } catch (err) {
      console.warn('PulseAlarmModule sync failed:', err?.message);
    }
  }

  return 0;
}

export async function openAndroidExactAlarmSettings() {
  if (Platform.OS === 'android' && PulseAlarmModule && PulseAlarmModule.openExactAlarmSettings) {
    try {
      PulseAlarmModule.openExactAlarmSettings();
      return;
    } catch (e) {}
  }
  if (Platform.OS === 'android') {
    await Linking.openSettings().catch(() => {});
  }
}

export async function requestAndroidBatteryUnrestricted() {
  if (
    Platform.OS === 'android' &&
    PulseAlarmModule &&
    PulseAlarmModule.requestIgnoreBatteryOptimizations
  ) {
    try {
      PulseAlarmModule.requestIgnoreBatteryOptimizations();
      return;
    } catch (e) {}
  }
  if (Platform.OS === 'android') {
    await Linking.openSettings().catch(() => {});
  }
}

export async function openAndroidAlarmSettings() {
  await openAndroidExactAlarmSettings();
}

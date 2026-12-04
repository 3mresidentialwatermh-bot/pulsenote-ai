import { Platform, Linking, NativeModules } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getLocalRepeatRuleMeta } from './localParser';

export const ALARM_CHANNEL_ID = 'pulsenote-hardware-alarm-v1';
export const ALARM_CATEGORY_ID = 'PULSENOTE_ALARM_ACTIONS';

const NativeAlarm = Platform.OS === 'android' ? NativeModules.PulseNoteAlarm : null;

let initialized = false;
let syncQueuePromise = Promise.resolve(0);

export async function getNativeAlarmDiagnostics() {
  const defaults = {
    canScheduleExactAlarms: true,
    canUseFullScreenIntent: true,
    isIgnoringBatteryOptimizations: true,
    armedCount: 0,
    isRinging: false,
    ringingReminderId: ''
  };
  if (Platform.OS !== 'android' || !NativeAlarm || !NativeAlarm.getAlarmHealth) {
    return defaults;
  }
  try {
    const h = await NativeAlarm.getAlarmHealth();
    return { ...defaults, ...(h || {}) };
  } catch (e) {
    return defaults;
  }
}

export async function initializeNativeAndroidAlarms() {
  if (Platform.OS === 'web') {
    return {
      granted: false,
      canScheduleExactAlarms: true,
      canUseFullScreenIntent: true,
      isIgnoringBatteryOptimizations: true,
      armedCount: 0,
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

  let finalStatus = 'undetermined';
  try {
    const existing = await Notifications.getPermissionsAsync();
    finalStatus = existing.status;
    if (finalStatus !== 'granted') {
      const req = await Notifications.requestPermissionsAsync();
      finalStatus = req.status;
    }
  } catch (err) {
    console.warn('Permission request warning:', err?.message);
  }

  initialized = true;
  const diag = await getNativeAlarmDiagnostics();
  return {
    granted: finalStatus === 'granted',
    ...diag
  };
}

/**
 * Serialized (race-free) sync of ALL active reminders directly into our dedicated Kotlin
 * AlarmManager.setAlarmClock() + looping USAGE_ALARM MediaPlayer Foreground Service!
 */
export function syncAllNativeAndroidAlarms(reminders = []) {
  if (Platform.OS !== 'android') return Promise.resolve(0);

  syncQueuePromise = syncQueuePromise.then(async () => {
    if (!initialized) {
      await initializeNativeAndroidAlarms();
    }

    const active = (reminders || []).filter(
      (r) => r.status === 'pending' || r.status === 'snoozed'
    );

    if (NativeAlarm && NativeAlarm.syncAlarms) {
      const payload = active
        .map((rem) => {
          const dt = new Date(rem.scheduled_at);
          if (isNaN(dt.getTime())) return null;
          const repeatRule = rem.repeat_rule || 'none';
          const meta = getLocalRepeatRuleMeta(repeatRule);
          return {
            id: String(rem.id),
            title: String(rem.title || 'PulseNote Alarm'),
            rawInput: String(rem.raw_input || ''),
            triggerAtMillis: dt.getTime(),
            repeatRule,
            intervalMs: meta.isRecurring ? meta.intervalMs : 0
          };
        })
        .filter(Boolean);

      try {
        const armed = await NativeAlarm.syncAlarms(JSON.stringify(payload));
        return typeof armed === 'number' ? armed : payload.length;
      } catch (err) {
        console.warn('Native Kotlin syncAlarms failed:', err?.message);
      }
    }

    return 0;
  });

  return syncQueuePromise;
}

export async function stopNativeHardwareRinging() {
  if (Platform.OS === 'android' && NativeAlarm && NativeAlarm.stopRingingAlarm) {
    try {
      await NativeAlarm.stopRingingAlarm();
    } catch (e) {}
  }
}

export async function scheduleNativeTestAlarm(seconds = 10) {
  if (Platform.OS === 'android' && NativeAlarm && NativeAlarm.scheduleTestAlarm) {
    return await NativeAlarm.scheduleTestAlarm(seconds);
  }
  return false;
}

export function openAndroidExactAlarmSettings() {
  if (Platform.OS === 'android' && NativeAlarm && NativeAlarm.requestExactAlarmPermission) {
    NativeAlarm.requestExactAlarmPermission();
  }
}

export function requestFullScreenIntentPermission() {
  if (Platform.OS === 'android' && NativeAlarm && NativeAlarm.requestFullScreenIntentPermission) {
    NativeAlarm.requestFullScreenIntentPermission();
  }
}

export function requestAndroidBatteryUnrestricted() {
  if (Platform.OS === 'android' && NativeAlarm && NativeAlarm.requestIgnoreBatteryOptimizations) {
    NativeAlarm.requestIgnoreBatteryOptimizations();
  }
}

export async function openAndroidAlarmSettings() {
  if (Platform.OS === 'android') {
    try {
      await Linking.openSettings();
    } catch (e) {}
  }
}

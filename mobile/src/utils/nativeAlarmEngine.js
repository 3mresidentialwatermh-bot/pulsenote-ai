import { Platform, Linking } from 'react-native';
import * as Notifications from 'expo-notifications';
import { getLocalRepeatRuleMeta } from './localParser';

export const ALARM_CHANNEL_ID = 'pulsenote-hardware-alarm-v1';
export const ALARM_CATEGORY_ID = 'PULSENOTE_ALARM_ACTIONS';

let initialized = false;

/**
 * Configures Android's MAX-importance Hardware Alarm Notification Channel
 * using AndroidAudioUsage.ALARM + custom 15s alarm_ring.wav + bypassDnd + lockscreenVisibility PUBLIC.
 */
export async function initializeNativeAndroidAlarms() {
  if (Platform.OS === 'web') return { granted: false, scheduledCount: 0 };

  // Ensure notifications show loudly even if the app is currently open in foreground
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

  if (Platform.OS === 'android') {
    try {
      await Notifications.setNotificationChannelAsync(ALARM_CHANNEL_ID, {
        name: 'PulseNote Urgent Alarms',
        description: 'Exact daily and scheduled alarm clock alerts that wake locked screens',
        importance: Notifications.AndroidImportance.MAX,
        sound: 'alarm_ring.wav',
        bypassDnd: true,
        enableVibrate: true,
        vibrationPattern: [0, 600, 300, 600, 300, 900, 300, 600],
        enableLights: true,
        lightColor: '#EF4444',
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        showBadge: true,
        audioAttributes: {
          usage: Notifications.AndroidAudioUsage.ALARM,
          contentType: Notifications.AndroidAudioContentType.SONIFICATION,
          flags: {
            enforceAudibility: true,
            requestHardwareAudioVideoSynchronization: false
          }
        }
      });
    } catch (err) {
      console.warn('Android alarm channel setup warning:', err?.message);
    }
  }

  // Register interactive Lock-Screen Action Buttons
  try {
    await Notifications.setNotificationCategoryAsync(ALARM_CATEGORY_ID, [
      {
        identifier: 'COMPLETE_TASK',
        buttonTitle: '✅ Mark Done',
        options: { opensAppToForeground: false }
      },
      {
        identifier: 'SNOOZE_10M',
        buttonTitle: '💤 Snooze 10m',
        options: { opensAppToForeground: false }
      },
      {
        identifier: 'OPEN_ALARM',
        buttonTitle: '🔔 Open Alarm',
        options: { opensAppToForeground: true }
      }
    ]);
  } catch (err) {
    console.warn('Notification category warning:', err?.message);
  }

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
  const scheduled = await getNativeScheduledAlarmsCount();
  return { granted: finalStatus === 'granted', scheduledCount: scheduled };
}

export async function getNativeScheduledAlarmsCount() {
  if (Platform.OS === 'web') return 0;
  try {
    const all = await Notifications.getAllScheduledNotificationsAsync();
    return Array.isArray(all) ? all.length : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * Syncs ALL active (pending / snoozed) reminders directly into Android's hardware
 * AlarmManager.setAlarmClock() (`delivery: 'alarmClock'`).
 *
 * - Daily recurring alarms use `type: 'daily'` with `delivery: 'alarmClock'` so they fire
 *   EVERY SINGLE DAY automatically even if the phone stays locked overnight and the app is NEVER opened!
 * - Weekly recurring alarms use `type: 'weekly'` with `delivery: 'alarmClock'`.
 * - Custom intervals (e.g. every 3 hours / every 45 mins) schedule the next 8 exact `alarmClock` occurrences.
 * - One-time & snoozed alarms schedule an exact `DATE` trigger with `delivery: 'alarmClock'`.
 */
export async function syncAllNativeAndroidAlarms(reminders = []) {
  if (Platform.OS === 'web') return 0;
  if (!initialized) {
    await initializeNativeAndroidAlarms();
  }

  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch (e) {}

  const now = Date.now();
  const active = reminders.filter(
    (r) => r.status === 'pending' || r.status === 'snoozed'
  );

  let scheduledCount = 0;

  for (const rem of active) {
    const schedDate = new Date(rem.scheduled_at);
    if (isNaN(schedDate.getTime())) continue;

    const baseContent = {
      title: `⏰ PulseNote Alarm: ${rem.title}`,
      body: rem.raw_input || 'Tap to open, snooze, or complete your scheduled task!',
      sound: 'alarm_ring.wav',
      priority: Notifications.AndroidNotificationPriority.MAX,
      categoryIdentifier: ALARM_CATEGORY_ID,
      sticky: true,
      autoDismiss: false,
      vibrate: [0, 600, 300, 600, 300, 900],
      data: {
        reminderId: rem.id,
        title: rem.title,
        rawInput: rem.raw_input || '',
        scheduledAt: rem.scheduled_at
      }
    };

    const repeatRule = rem.repeat_rule || 'none';

    try {
      if (repeatRule === 'daily') {
        // Native OS repeating DAILY hardware AlarmClock trigger — works every day forever without opening the app!
        await Notifications.scheduleNotificationAsync({
          content: baseContent,
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.DAILY,
            channelId: ALARM_CHANNEL_ID,
            hour: schedDate.getHours(),
            minute: schedDate.getMinutes(),
            delivery: 'alarmClock'
          }
        });
        scheduledCount += 1;
      } else if (repeatRule === 'weekly') {
        // Expo weekday: 1 = Sunday .. 7 = Saturday
        const weekday = schedDate.getDay() + 1;
        await Notifications.scheduleNotificationAsync({
          content: baseContent,
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
            channelId: ALARM_CHANNEL_ID,
            weekday,
            hour: schedDate.getHours(),
            minute: schedDate.getMinutes(),
            delivery: 'alarmClock'
          }
        });
        scheduledCount += 1;
      } else {
        const repeatMeta = getLocalRepeatRuleMeta(repeatRule);
        if (repeatMeta.isRecurring && repeatMeta.intervalMs > 0) {
          // Custom interval (e.g. every_3_hours, every_45_minutes): schedule the next 8 exact hardware AlarmClock slots!
          let nextMs = schedDate.getTime();
          while (nextMs <= now + 2000) {
            nextMs += repeatMeta.intervalMs;
          }
          const slotsToPrearm = Math.min(8, Math.max(1, Math.floor((48 * 3600 * 1000) / repeatMeta.intervalMs) + 1));
          for (let i = 0; i < slotsToPrearm; i++) {
            const slotMs = nextMs + i * repeatMeta.intervalMs;
            await Notifications.scheduleNotificationAsync({
              content: baseContent,
              trigger: {
                type: Notifications.SchedulableTriggerInputTypes.DATE,
                channelId: ALARM_CHANNEL_ID,
                date: new Date(slotMs),
                delivery: 'alarmClock'
              }
            });
            scheduledCount += 1;
          }
        } else if (schedDate.getTime() > now + 1000) {
          // One-time or snoozed reminder -> exact hardware AlarmClock trigger
          await Notifications.scheduleNotificationAsync({
            content: baseContent,
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              channelId: ALARM_CHANNEL_ID,
              date: schedDate,
              delivery: 'alarmClock'
            }
          });
          scheduledCount += 1;
        }
      }
    } catch (err) {
      console.warn('Failed to schedule native alarm for', rem.title, err?.message);
    }
  }

  return scheduledCount;
}

export async function openAndroidAlarmSettings() {
  if (Platform.OS === 'android') {
    try {
      await Linking.openSettings();
    } catch (e) {}
  }
}

const {
  withAndroidManifest,
  withAppBuildGradle,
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
  'com.android.alarm.permission.SET_ALARM'
];

function withAndroidAlarmPermissions(config) {
  // 1. Add all exact-alarm, boot-completed, wake-lock, and lock-screen display flags to AndroidManifest.xml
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

    // Enable showWhenLocked and turnScreenOn on MainActivity so full-screen alarm wakes the locked screen!
    const app = manifest.application && manifest.application[0];
    if (app && Array.isArray(app.activity)) {
      const mainActivity = app.activity.find(
        (act) => act.$ && act.$['android:name'] === '.MainActivity'
      );
      if (mainActivity) {
        mainActivity.$['android:showWhenLocked'] = 'true';
        mainActivity.$['android:turnScreenOn'] = 'true';
      }
    }

    return cfg;
  });

  // 2. Support permanent Release Keystore via env vars (for Google Play & seamless upgrades)
  //    or fall back to Expo's deterministic debug keystore so every GitHub Actions build shares the exact same signature!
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

  // 3. Add R8/ProGuard keep rules for Expo modules so release minification never drops optional interfaces
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const proguardPath = path.join(
        cfg.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );
      if (fs.existsSync(proguardPath)) {
        const existingRules = fs.readFileSync(proguardPath, 'utf8');
        const extraRules = '\n# PulseNote AI Expo Modules R8 Keep Rules\n-dontwarn expo.modules.**\n-keep class expo.modules.** { *; }\n';
        if (!existingRules.includes('PulseNote AI Expo Modules R8 Keep Rules')) {
          fs.writeFileSync(proguardPath, existingRules + extraRules, 'utf8');
        }
      }
      return cfg;
    }
  ]);

  return config;
}

module.exports = withAndroidAlarmPermissions;

import { Linking, Platform } from 'react-native';
import appConfig from '../../app.json';

export const CURRENT_APP_VERSION = appConfig?.expo?.version || '1.2.0';
export const CURRENT_VERSION_CODE = appConfig?.expo?.android?.versionCode || 3;

export const VERSION_MANIFEST_URL =
  'https://github.com/3mresidentialwatermh-bot/pulsenote-ai/releases/download/android-apk-latest/version.json';

export const DEFAULT_APK_DOWNLOAD_URL =
  'https://github.com/3mresidentialwatermh-bot/pulsenote-ai/releases/download/android-apk-latest/PulseNote-AI.apk';

function compareSemver(a = '0.0.0', b = '0.0.0') {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

/**
 * Checks GitHub Releases `version.json` (zero API rate limits) to see if a newer
 * PulseNote-AI.apk build is available for in-place 1-tap update.
 */
export async function checkForAppUpdate() {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 7000) : null;

    let res;
    try {
      res = await fetch(`${VERSION_MANIFEST_URL}?t=${Date.now()}`, {
        headers: { 'Cache-Control': 'no-cache' },
        ...(controller ? { signal: controller.signal } : {})
      });
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (!res || !res.ok) {
      return {
        checked: true,
        updateAvailable: false,
        currentVersion: CURRENT_APP_VERSION,
        currentVersionCode: CURRENT_VERSION_CODE,
        latestVersion: CURRENT_APP_VERSION,
        latestVersionCode: CURRENT_VERSION_CODE,
        apkUrl: DEFAULT_APK_DOWNLOAD_URL,
        releaseNotes: ''
      };
    }

    const remote = await res.json();
    const remoteCode = parseInt(remote?.versionCode || '0', 10);
    const remoteVer = remote?.version || CURRENT_APP_VERSION;

    const isNewer =
      (remoteCode > 0 && remoteCode > CURRENT_VERSION_CODE) ||
      compareSemver(remoteVer, CURRENT_APP_VERSION) > 0;

    return {
      checked: true,
      updateAvailable: isNewer,
      currentVersion: CURRENT_APP_VERSION,
      currentVersionCode: CURRENT_VERSION_CODE,
      latestVersion: remoteVer,
      latestVersionCode: remoteCode || CURRENT_VERSION_CODE,
      apkUrl: remote?.apkUrl || DEFAULT_APK_DOWNLOAD_URL,
      releaseNotes: remote?.releaseNotes || 'Bug fixes, AI parser upgrades, and alarm reliability improvements.',
      publishedAt: remote?.publishedAt || null
    };
  } catch (err) {
    return {
      checked: false,
      error: 'Could not reach update server (Offline Mode).',
      updateAvailable: false,
      currentVersion: CURRENT_APP_VERSION,
      currentVersionCode: CURRENT_VERSION_CODE,
      latestVersion: CURRENT_APP_VERSION,
      latestVersionCode: CURRENT_VERSION_CODE,
      apkUrl: DEFAULT_APK_DOWNLOAD_URL,
      releaseNotes: ''
    };
  }
}

export async function openApkUpdateDownload(apkUrl = DEFAULT_APK_DOWNLOAD_URL) {
  const url = apkUrl || DEFAULT_APK_DOWNLOAD_URL;
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    window.open(url, '_blank');
    return;
  }
  await Linking.openURL(url);
}

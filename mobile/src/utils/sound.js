import { Platform } from 'react-native';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import * as Speech from 'expo-speech';
import { API_BASE_URL } from '../config/api';

let alarmInterval = null;
let nativeAlarmSound = null;
let webAudioCtx = null;
let currentVoiceSound = null;
let escalationStep = 0;
let focusTickInterval = null;
let focusNoiseNode = null;
let focusNoiseGain = null;
let keepAliveAudioEl = null;
let keepAliveActive = false;

/**
 * Generates a 2-second near-silent (inaudible 1-LSB heartbeat) WAV data URI.
 * Playing this looped HTML5 <audio> element with MediaSession metadata prevents
 * Android & iOS from freezing the JavaScript timer thread when the phone screen is locked!
 */
function createKeepAliveWavDataUri() {
  const sampleRate = 8000;
  const numSamples = 16000; // 2 seconds
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Write tiny 1-unit amplitude samples so Android's audio hardware mixer sees an active stream without making audible noise
  for (let i = 0; i < numSamples; i++) {
    view.setInt16(44 + i * 2, i % 2 === 0 ? 1 : -1, true);
  }

  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : global.Buffer
      ? global.Buffer.from(buffer).toString('base64')
      : '';
  return `data:audio/wav;base64,${b64}`;
}

export function startBackgroundKeepAliveLoop(activeCount = 1, nextTitle = '') {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.Audio) {
    return false;
  }
  try {
    if (!keepAliveAudioEl) {
      keepAliveAudioEl = new window.Audio(createKeepAliveWavDataUri());
      keepAliveAudioEl.loop = true;
      keepAliveAudioEl.volume = 0.01;
    }

    if (keepAliveAudioEl.paused) {
      keepAliveAudioEl.play().then(() => {
        keepAliveActive = true;
      }).catch(() => {});
    } else {
      keepAliveActive = true;
    }

    // Also resume WebAudio context if suspended
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!webAudioCtx && AudioContext) {
      webAudioCtx = new AudioContext();
    }
    if (webAudioCtx && webAudioCtx.state === 'suspended') {
      webAudioCtx.resume().catch(() => {});
    }

    if ('mediaSession' in navigator && typeof window.MediaMetadata !== 'undefined') {
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: nextTitle
          ? `⏰ Armed: ${nextTitle}`
          : `⏰ ${activeCount} Active Alarm(s) Armed`,
        artist: 'PulseNote AI • Lock-Screen Alarm Engine Active',
        album: 'Keep-Alive Guard'
      });
    }
    return true;
  } catch (e) {
    return false;
  }
}

export function stopBackgroundKeepAliveLoop() {
  if (keepAliveAudioEl) {
    try {
      keepAliveAudioEl.pause();
    } catch (e) {}
  }
  keepAliveActive = false;
}

export function isBackgroundKeepAliveRunning() {
  return !!(keepAliveAudioEl && !keepAliveAudioEl.paused);
}

/**
 * Plays synthesized alarm sound profile with progressive volume escalation:
 * - 'gentle': Soft warm marimba/harmonic chimes (528Hz -> 660Hz -> 792Hz)
 * - 'classic': Standard digital alarm pulse (880Hz -> 1108Hz -> 1318Hz)
 * - 'siren': High-urgency alternating emergency siren (700Hz <-> 1400Hz)
 */
function playTonePattern(profile = 'classic', step = 0) {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!webAudioCtx) {
        webAudioCtx = new AudioContext();
      }
      if (webAudioCtx.state === 'suspended') {
        webAudioCtx.resume();
      }

      // Gradual volume escalation over the first 5 rings (from 0.12 up to 0.45)
      const volume = Math.min(0.45, 0.12 + step * 0.07);
      const now = webAudioCtx.currentTime;

      if (profile === 'gentle') {
        const freqs = [528, 660, 792, 1056];
        freqs.forEach((freq, idx) => {
          const osc = webAudioCtx.createOscillator();
          const gain = webAudioCtx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now + idx * 0.24);
          gain.gain.setValueAtTime(volume * 0.8, now + idx * 0.24);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.24 + 0.22);
          osc.connect(gain);
          gain.connect(webAudioCtx.destination);
          osc.start(now + idx * 0.24);
          osc.stop(now + idx * 0.24 + 0.23);
        });
      } else if (profile === 'siren') {
        const osc = webAudioCtx.createOscillator();
        const gain = webAudioCtx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(720, now);
        osc.frequency.linearRampToValueAtTime(1420, now + 0.35);
        osc.frequency.linearRampToValueAtTime(720, now + 0.7);
        osc.frequency.linearRampToValueAtTime(1420, now + 1.05);
        gain.gain.setValueAtTime(volume, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 1.15);
        osc.connect(gain);
        gain.connect(webAudioCtx.destination);
        osc.start(now);
        osc.stop(now + 1.18);
      } else {
        // 'classic'
        const freqs = [880, 1108.73, 880, 1318.51];
        freqs.forEach((freq, idx) => {
          const osc = webAudioCtx.createOscillator();
          const gain = webAudioCtx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + idx * 0.16);
          gain.gain.setValueAtTime(volume, now + idx * 0.16);
          gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.14);
          osc.connect(gain);
          gain.connect(webAudioCtx.destination);
          osc.start(now + idx * 0.16);
          osc.stop(now + idx * 0.16 + 0.15);
        });
      }
    } catch (e) { }
  }
}

export function previewAlarmTone(profile = 'classic') {
  playTonePattern(profile, 3);
}

export function speakTextAloud(text) {
  if (!text) return;
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
      const utterance = new window.SpeechSynthesisUtterance(text);
      utterance.rate = 1.0;
      utterance.pitch = 1.03;
      window.speechSynthesis.speak(utterance);
    } catch (e) { }
  } else if (Platform.OS !== 'web') {
    try {
      Speech.stop();
      Speech.speak(text, { rate: 1.0, pitch: 1.02 });
    } catch (e) { }
  }
}

export function speakReminderTTS(title, userName = '') {
  const greeting = userName ? `Hey ${userName.split(' ')[0]}, ` : 'Reminder: ';
  speakTextAloud(`${greeting}it is time to ${title}`);
}

export function stopSpokenTTS() {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && window.speechSynthesis) {
    try {
      window.speechSynthesis.cancel();
    } catch (e) { }
  } else if (Platform.OS !== 'web') {
    try {
      Speech.stop();
    } catch (e) { }
  }
}

async function startNativeLoopingAlarmSound() {
  try {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true
    });
    if (nativeAlarmSound) {
      try {
        nativeAlarmSound.pause();
        nativeAlarmSound.remove();
      } catch (e) {}
      nativeAlarmSound = null;
    }
    const player = createAudioPlayer(require('../../assets/alarm_ring.wav'));
    player.loop = true;
    player.volume = 1.0;
    player.play();
    nativeAlarmSound = player;
  } catch (err) {
    console.warn('Native alarm sound playback error:', err?.message);
  }
}

export function startAlarmRinging(reminder = null, userName = '', defaultTone = 'classic') {
  stopAlarmRinging();
  escalationStep = 0;
  const toneProfile = reminder?.alarm_tone || defaultTone || 'classic';

  // If user chose 'voice_loop' and the reminder has a recorded voice note, continuously loop their own recorded voice!
  if (toneProfile === 'voice_loop' && reminder?.audio_url) {
    playVoiceNoteUrl(reminder.audio_url);
    alarmInterval = setInterval(() => {
      playVoiceNoteUrl(reminder.audio_url);
    }, 4500);
    return;
  }

  if (Platform.OS !== 'web') {
    startNativeLoopingAlarmSound();
    if (reminder && reminder.tts_enabled !== 0) {
      speakReminderTTS(reminder.title, userName);
    }
    alarmInterval = setInterval(() => {
      escalationStep += 1;
      if (reminder && reminder.tts_enabled !== 0 && escalationStep % 3 === 0) {
        speakReminderTTS(reminder.title, userName);
      }
    }, 3000);
    return;
  }

  playTonePattern(toneProfile, escalationStep);
  if (reminder && reminder.tts_enabled !== 0) {
    speakReminderTTS(reminder.title, userName);
  }
  alarmInterval = setInterval(() => {
    escalationStep += 1;
    playTonePattern(toneProfile, escalationStep);
    // Re-announce spoken TTS every 4th ring cycle if still unanswered
    if (reminder && reminder.tts_enabled !== 0 && escalationStep % 4 === 0) {
      speakReminderTTS(reminder.title, userName);
    }
  }, 1800);
}

export function stopAlarmRinging() {
  if (alarmInterval) {
    clearInterval(alarmInterval);
    alarmInterval = null;
  }
  if (nativeAlarmSound) {
    const p = nativeAlarmSound;
    nativeAlarmSound = null;
    try {
      p.pause();
      p.remove();
    } catch (e) {}
  }
  escalationStep = 0;
  stopSpokenTTS();
}

export async function playVoiceNoteUrl(audioUrl, onFinish) {
  try {
    await stopVoiceNotePlayback();
    if (!audioUrl) {
      if (onFinish) onFinish();
      return;
    }

    const fullUrl = audioUrl.startsWith('http') || audioUrl.startsWith('data:') || audioUrl.startsWith('blob:')
      ? audioUrl
      : `${API_BASE_URL}${audioUrl}`;

    if (Platform.OS === 'web' && typeof window !== 'undefined' && window.Audio) {
      const htmlAudio = new window.Audio(fullUrl);
      currentVoiceSound = {
        unloadAsync: async () => {
          htmlAudio.pause();
          htmlAudio.currentTime = 0;
        }
      };
      htmlAudio.onended = () => {
        currentVoiceSound = null;
        if (onFinish) onFinish();
      };
      htmlAudio.onerror = () => {
        currentVoiceSound = null;
        if (onFinish) onFinish();
      };
      await htmlAudio.play();
      return;
    }

    const player = createAudioPlayer({ uri: fullUrl });
    currentVoiceSound = {
      unloadAsync: async () => {
        try {
          player.pause();
          player.remove();
        } catch (e) {}
      }
    };
    const sub = player.addListener('playbackStatusUpdate', (status) => {
      if (status && status.didJustFinish) {
        try {
          sub.remove();
          player.remove();
        } catch (e) {}
        currentVoiceSound = null;
        if (onFinish) onFinish();
      }
    });
    player.play();
  } catch (err) {
    console.warn('Voice note playback error:', err);
    if (onFinish) onFinish();
  }
}

export async function stopVoiceNotePlayback() {
  if (currentVoiceSound) {
    try {
      await currentVoiceSound.unloadAsync();
    } catch (e) { }
    currentVoiceSound = null;
  }
}

/**
 * Ambient Focus Audio Engine for Pomodoro Deep-Work Timer
 * Modes:
 * - 'tick': Soft mechanical metronome/watch tick every 1 second
 * - 'rain': Warm low-pass filtered soothing rain / brown noise
 * - 'chime': Completion celebration harmonic chord
 */
export function startFocusAmbientSound(mode = 'tick') {
  stopFocusAmbientSound();
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;

  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!webAudioCtx) {
      webAudioCtx = new AudioContext();
    }
    if (webAudioCtx.state === 'suspended') {
      webAudioCtx.resume();
    }

    if (mode === 'tick') {
      const playSingleTick = () => {
        try {
          const now = webAudioCtx.currentTime;
          const osc = webAudioCtx.createOscillator();
          const gain = webAudioCtx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(950, now);
          osc.frequency.exponentialRampToValueAtTime(280, now + 0.025);
          gain.gain.setValueAtTime(0.06, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
          osc.connect(gain);
          gain.connect(webAudioCtx.destination);
          osc.start(now);
          osc.stop(now + 0.035);
        } catch (e) {}
      };
      playSingleTick();
      focusTickInterval = setInterval(playSingleTick, 1000);
    } else if (mode === 'rain') {
      // Synthesize warm soothing brown/pink rain noise buffer
      const bufferSize = webAudioCtx.sampleRate * 3;
      const noiseBuffer = webAudioCtx.createBuffer(1, bufferSize, webAudioCtx.sampleRate);
      const output = noiseBuffer.getChannelData(0);
      let lastOut = 0.0;
      for (let i = 0; i < bufferSize; i++) {
        const white = Math.random() * 2 - 1;
        output[i] = (lastOut + 0.02 * white) / 1.02;
        lastOut = output[i];
        output[i] *= 1.8;
      }

      const whiteNoise = webAudioCtx.createBufferSource();
      whiteNoise.buffer = noiseBuffer;
      whiteNoise.loop = true;

      const filter = webAudioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 650;

      const gain = webAudioCtx.createGain();
      gain.gain.value = 0.05;

      whiteNoise.connect(filter);
      filter.connect(gain);
      gain.connect(webAudioCtx.destination);
      whiteNoise.start(0);

      focusNoiseNode = whiteNoise;
      focusNoiseGain = gain;
    }
  } catch (e) {}
}

export function stopFocusAmbientSound() {
  if (focusTickInterval) {
    clearInterval(focusTickInterval);
    focusTickInterval = null;
  }
  if (focusNoiseNode) {
    try {
      focusNoiseNode.stop();
      focusNoiseNode.disconnect();
    } catch (e) {}
    focusNoiseNode = null;
  }
  if (focusNoiseGain) {
    try {
      focusNoiseGain.disconnect();
    } catch (e) {}
    focusNoiseGain = null;
  }
}

export function playFocusCompleteChime() {
  stopFocusAmbientSound();
  playTonePattern('gentle', 4);
}

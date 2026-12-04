import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
  StatusBar as RNStatusBar
} from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { ReminderProvider, useReminders } from './src/context/ReminderContext';
import AuthScreen from './src/screens/AuthScreen';
import HomeScreen from './src/screens/HomeScreen';
import TimelineScreen from './src/screens/TimelineScreen';
import LogsScreen from './src/screens/LogsScreen';
import SubscriptionScreen from './src/screens/SubscriptionScreen';
import AlarmModal from './src/components/AlarmModal';
import FocusTimerModal from './src/components/FocusTimerModal';
import { checkForAppUpdate, openApkUpdateDownload } from './src/utils/appUpdater';

function MainShell() {
  const insets = useSafeAreaInsets();
  const { user, loading, isOffline } = useAuth();
  const { reminders, logs } = useReminders();
  const [activeTab, setActiveTab] = useState('home'); // 'home' | 'timeline' | 'logs' | 'subscription'
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'android') {
      checkForAppUpdate().then((info) => {
        if (info && info.updateAvailable) {
          setUpdateInfo(info);
        }
      });
    }
  }, []);

  if (loading) {
    return (
      <View style={styles.loadingScreen}>
        <ActivityIndicator size="large" color="#6366F1" />
        <Text style={styles.loadingText}>Loading PulseNote AI SaaS...</Text>
      </View>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  const activeAlarmsCount = reminders.filter(
    (r) => r.status === 'pending' || r.status === 'snoozed'
  ).length;

  const topPad =
    Platform.OS === 'web'
      ? 0
      : Math.max(insets.top || 0, Platform.OS === 'android' ? RNStatusBar.currentHeight || 0 : 0);
  const bottomNavPad =
    Platform.OS === 'web'
      ? 12
      : Math.max(insets.bottom || 0, Platform.OS === 'android' ? 24 : 12) + 10;

  return (
    <View style={[styles.safeArea, { paddingTop: topPad }]}>
      {/* Top App Bar */}
      <View style={styles.header}>
        <View style={styles.headerBrand}>
          <View style={styles.headerIcon}>
            <Ionicons name="mic" size={20} color="#FFFFFF" />
          </View>
          <View>
            <Text style={styles.headerTitle}>PulseNote AI</Text>
            <Text style={styles.headerSubtitle}>
              {isOffline
                ? '⚡ On-Device Offline Mode Active'
                : '☁️ Cloud Synced • Voice & Text AI'}
            </Text>
          </View>
        </View>

        <TouchableOpacity
          style={[
            styles.headerTierChip,
            user.plan === 'pro' && styles.headerTierChipPro
          ]}
          onPress={() => setActiveTab('subscription')}
        >
          <Ionicons
            name={user.plan === 'pro' ? 'sparkles' : 'person-circle-outline'}
            size={15}
            color="#FFFFFF"
          />
          <Text style={styles.headerTierText}>
            {user.plan === 'pro' ? 'PRO' : 'FREE'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Automatic In-App Update Available Banner (Android APK) */}
      {updateInfo?.updateAvailable && !updateDismissed && (
        <View
          style={{
            backgroundColor: '#1E3A8A',
            borderBottomWidth: 1,
            borderBottomColor: '#38BDF8',
            paddingHorizontal: 14,
            paddingVertical: 10,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10
          }}
        >
          <View style={{ flex: 1 }}>
            <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '800' }}>
              🚀 Update Available: PulseNote AI v{updateInfo.latestVersion}
            </Text>
            <Text style={{ color: '#BAE6FD', fontSize: 11, marginTop: 2 }} numberOfLines={2}>
              {updateInfo.releaseNotes || 'New features and alarm reliability improvements ready.'}
            </Text>
          </View>
          <TouchableOpacity
            style={{
              backgroundColor: '#38BDF8',
              paddingHorizontal: 12,
              paddingVertical: 7,
              borderRadius: 10,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5
            }}
            onPress={() => openApkUpdateDownload(updateInfo.apkUrl)}
          >
            <Ionicons name="cloud-download" size={15} color="#0F172A" />
            <Text style={{ color: '#0F172A', fontWeight: '800', fontSize: 12 }}>
              Update
            </Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setUpdateDismissed(true)} style={{ padding: 4 }}>
            <Ionicons name="close" size={18} color="#93C5FD" />
          </TouchableOpacity>
        </View>
      )}

      {/* Active Screen Content */}
      <View style={styles.body}>
        {activeTab === 'home' && <HomeScreen onNavigateTab={setActiveTab} />}
        {activeTab === 'timeline' && <TimelineScreen />}
        {activeTab === 'logs' && <LogsScreen />}
        {activeTab === 'subscription' && <SubscriptionScreen />}
      </View>

      {/* Persistent Full-Screen Alarm Overlay & Pomodoro Deep-Work Focus Modal */}
      <AlarmModal />
      <FocusTimerModal />

      {/* Bottom Mobile Navigation Bar (Safe-Area Lifted Above Android System Bar + High Contrast) */}
      <View style={[styles.bottomNav, { paddingBottom: bottomNavPad }]}>
        <TouchableOpacity
          style={[styles.navItem, activeTab === 'home' && styles.navItemActive]}
          onPress={() => setActiveTab('home')}
        >
          <View style={styles.navIconWrap}>
            <Ionicons
              name={activeTab === 'home' ? 'alarm' : 'alarm-outline'}
              size={23}
              color={activeTab === 'home' ? '#FFFFFF' : '#CBD5E1'}
            />
            {activeAlarmsCount > 0 && (
              <View style={styles.navBadge}>
                <Text style={styles.navBadgeText}>{activeAlarmsCount}</Text>
              </View>
            )}
          </View>
          <Text
            style={[
              styles.navLabel,
              activeTab === 'home' && styles.navLabelActive
            ]}
          >
            Reminders
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.navItem, activeTab === 'timeline' && styles.navItemActive]}
          onPress={() => setActiveTab('timeline')}
        >
          <View style={styles.navIconWrap}>
            <Ionicons
              name={activeTab === 'timeline' ? 'calendar' : 'calendar-outline'}
              size={23}
              color={activeTab === 'timeline' ? '#FFFFFF' : '#CBD5E1'}
            />
          </View>
          <Text
            style={[
              styles.navLabel,
              activeTab === 'timeline' && styles.navLabelActive
            ]}
          >
            Timeline
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.navItem, activeTab === 'logs' && styles.navItemActive]}
          onPress={() => setActiveTab('logs')}
        >
          <View style={styles.navIconWrap}>
            <Ionicons
              name={
                activeTab === 'logs' ? 'list-circle' : 'list-circle-outline'
              }
              size={23}
              color={activeTab === 'logs' ? '#FFFFFF' : '#CBD5E1'}
            />
            {logs.length > 0 && (
              <View style={[styles.navBadge, { backgroundColor: '#0284C7' }]}>
                <Text style={styles.navBadgeText}>{logs.length}</Text>
              </View>
            )}
          </View>
          <Text
            style={[
              styles.navLabel,
              activeTab === 'logs' && styles.navLabelActive
            ]}
          >
            Audit Log
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.navItem, activeTab === 'subscription' && styles.navItemActive]}
          onPress={() => setActiveTab('subscription')}
        >
          <Ionicons
            name={activeTab === 'subscription' ? 'diamond' : 'diamond-outline'}
            size={23}
            color={activeTab === 'subscription' ? '#FFFFFF' : '#CBD5E1'}
          />
          <Text
            style={[
              styles.navLabel,
              activeTab === 'subscription' && styles.navLabelActive
            ]}
          >
            SaaS Plan
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <ReminderProvider>
          <StatusBar style="light" />
          <MainShell />
        </ReminderProvider>
      </AuthProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#0F172A'
  },
  loadingScreen: {
    flex: 1,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12
  },
  loadingText: {
    color: '#94A3B8',
    fontSize: 14,
    fontWeight: '600'
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    backgroundColor: '#1E293B',
    borderBottomWidth: 1,
    borderBottomColor: '#334155'
  },
  headerBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10
  },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#4F46E5',
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerTitle: {
    color: '#F8FAFC',
    fontSize: 17,
    fontWeight: '800'
  },
  headerSubtitle: {
    color: '#94A3B8',
    fontSize: 11
  },
  headerTierChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999
  },
  headerTierChipPro: {
    backgroundColor: '#4F46E5'
  },
  headerTierText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800'
  },
  body: {
    flex: 1
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: '#0B1120',
    borderTopWidth: 1.5,
    borderTopColor: '#475569',
    paddingTop: 10,
    paddingHorizontal: 8,
    gap: 6
  },
  navItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 12,
    gap: 4
  },
  navItemActive: {
    backgroundColor: '#4F46E5'
  },
  navIconWrap: {
    position: 'relative'
  },
  navBadge: {
    position: 'absolute',
    top: -6,
    right: -13,
    backgroundColor: '#EF4444',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 999,
    minWidth: 18,
    alignItems: 'center'
  },
  navBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800'
  },
  navLabel: {
    color: '#E2E8F0',
    fontSize: 11,
    fontWeight: '700'
  },
  navLabelActive: {
    color: '#FFFFFF',
    fontWeight: '800'
  }
});

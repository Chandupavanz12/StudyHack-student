import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useEffect } from 'react';
import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiFetch } from '../api/client.js';
import { useAuth } from '../contexts/AuthContext.jsx';

const SUPPORT_EMAIL = 'studyhacksupport@gmail.com';

export default function AccountBlockedScreen() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { token, logout } = useAuth();
  const reason = String(
    params.reason || 'Your account has been temporarily blocked by the administrator.'
  );

  useEffect(() => {
    if (!token) return;
    let alive = true;
    const checkStatus = async () => {
      try {
        await apiFetch('/api/student/profile', {
          token,
          noCache: true,
          suppressBlockedRedirect: true,
        });
        if (alive) {
          router.replace('/student/dashboard');
        }
      } catch (_) {
        // Still blocked or offline; do not re-navigate to avoid screen blink
      }
    };
    const id = setInterval(checkStatus, 4000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [token, router]);

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        <View style={styles.card}>
          <View style={styles.iconCircle}>
            <Ionicons name="ban" size={44} color="#dc2626" />
          </View>
          <Text style={styles.title}>Account Temporarily Blocked</Text>
          <Text style={styles.subtitle}>
            Your StudyHack student account is currently suspended by the administrator.
          </Text>

          <View style={styles.reasonBox}>
            <Text style={styles.reasonLabel}>REASON FROM ADMIN</Text>
            <Text style={styles.reasonText}>{reason}</Text>
          </View>

          <Text style={styles.note}>
            Your courses, plans, and progress remain safely preserved.
          </Text>

          <TouchableOpacity
            style={styles.supportBtn}
            onPress={() =>
              Linking.openURL(
                `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Account Unblock / Support Request')}`
              )
            }
            activeOpacity={0.85}
          >
            <Ionicons name="mail-outline" size={20} color="#065f46" />
            <View style={styles.supportTextWrap}>
              <Text style={styles.supportBtnText}>Contact Support</Text>
              <Text style={styles.supportEmailText} numberOfLines={1} adjustsFontSizeToFit>
                {SUPPORT_EMAIL}
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.btn}
            onPress={async () => {
              await logout?.();
              router.replace('/login');
            }}
            activeOpacity={0.85}
          >
            <Text style={styles.btnText}>← Back to Login</Text>
          </TouchableOpacity>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#fef2f2' },
  container: { flex: 1, justifyContent: 'center', padding: 20 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#fecaca',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 16,
    elevation: 4,
    gap: 12,
  },
  iconCircle: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: '#fee2e2',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  title: { fontSize: 22, fontWeight: '900', color: '#991b1b', textAlign: 'center' },
  subtitle: { fontSize: 13.5, color: '#475569', textAlign: 'center', lineHeight: 20 },
  reasonBox: {
    width: '100%',
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fca5a5',
    borderRadius: 14,
    padding: 14,
    gap: 4,
    marginTop: 4,
  },
  reasonLabel: { fontSize: 10.5, fontWeight: '800', color: '#b91c1c', letterSpacing: 0.7 },
  reasonText: { fontSize: 14, fontWeight: '700', color: '#7f1d1d', lineHeight: 20 },
  note: { fontSize: 12.5, color: '#64748b', textAlign: 'center', lineHeight: 19 },
  supportBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#6ee7b7',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    marginTop: 4,
    overflow: 'hidden',
  },
  supportTextWrap: { flexShrink: 1, alignItems: 'center' },
  supportBtnText: { color: '#065f46', fontSize: 13.5, fontWeight: '800' },
  supportEmailText: { color: '#047857', fontSize: 12.5, fontWeight: '700' },
  btn: {
    width: '100%',
    backgroundColor: '#0f172a',
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 2,
  },
  btnText: { color: '#ffffff', fontSize: 14.5, fontWeight: '800' },
});

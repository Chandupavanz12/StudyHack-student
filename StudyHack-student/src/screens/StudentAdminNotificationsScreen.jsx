import { useFocusEffect, useRouter } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiFetch, clearApiCache } from '../api/client.js';
import { useAuth } from '../contexts/AuthContext.jsx';

const CATEGORIES = ['All'];

export default function StudentAdminNotificationsScreen() {
  const { token, user } = useAuth();
  const router = useRouter();
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const markAllRead = useCallback(async () => {
    const studentKey = String(user?.id || user?._id || user?.sub || user?.email || 'default')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_');
    const READ_KEY = `studyhack_notif_last_read_v1_${studentKey}`;
    const nowStr = String(Date.now());
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(READ_KEY, nowStr);
      }
    } catch {}
    try {
      await SecureStore.setItemAsync(READ_KEY, nowStr);
    } catch {}
  }, [user?.id, user?._id, user?.sub, user?.email]);

  const loadNotifications = async (opts = { showLoading: true }) => {
    try {
      setError('');
      if (opts.showLoading) setLoading(true);

      clearApiCache('/api/student/notifications');
      const res = await apiFetch('/api/student/notifications', { token });
      setNotifications(res?.notifications || []);
      await markAllRead();
    } catch (e) {
      setError(e?.message || 'Failed to load notifications');
    } finally {
      if (opts.showLoading) setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadNotifications({ showLoading: true });
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      loadNotifications({ showLoading: false });
    }, [token])
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <TouchableOpacity
            onPress={() => router.back()}
            style={{
              backgroundColor: 'rgba(255,255,255,0.14)',
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 10,
            }}
            activeOpacity={0.8}
          >
            <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>← Back</Text>
          </TouchableOpacity>
          <View style={{ backgroundColor: '#10b981', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 }}>
            <Text style={{ color: '#fff', fontSize: 11.5, fontWeight: '800' }}>
              {notifications.length} {notifications.length === 1 ? 'Alert' : 'Alerts'}
            </Text>
          </View>
        </View>
        <Text style={styles.headerTitle}>📢 Admin Alerts</Text>
        <Text style={styles.headerSubtitle}>Official announcements, banners &amp; schedule updates</Text>
      </View>

      {!!error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      )}

      {loading && !refreshing ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#059669" />
          <Text style={{ marginTop: 10, color: '#64748b', fontSize: 13.5, fontWeight: '600' }}>
            Loading announcements...
          </Text>
        </View>
      ) : (
        <FlatList
          data={notifications}
          keyExtractor={item => String(item._id || item.id || Math.random())}
          style={styles.list}
          contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            loadNotifications({ showLoading: false });
          }}
          ListEmptyComponent={
            <View style={{ alignItems: 'center', backgroundColor: '#fff', padding: 28, borderRadius: 20, borderWidth: 1, borderColor: '#e2e8f0', marginTop: 16 }}>
              <Text style={{ fontSize: 36, marginBottom: 8 }}>🔔</Text>
              <Text style={{ fontSize: 16, fontWeight: '800', color: '#0f172a' }}>No Admin Alerts Yet</Text>
              <Text style={{ fontSize: 13, color: '#64748b', textAlign: 'center', marginTop: 4 }}>
                Official announcements and promotional banners from StudyHack will appear here.
              </Text>
            </View>
          }
          renderItem={({ item: n }) => (
            <View style={styles.card}>
              <View style={[styles.cardHeader, { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }]}>
                <View style={[styles.badge, { backgroundColor: n.image_url ? '#059669' : '#ef4444', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 }]}>
                  <Text style={[styles.badgeText, { color: '#fff', fontSize: 11, fontWeight: '800' }]}>
                    {n.image_url ? '🖼️ Banner Notice' : '📢 Admin Notice'}
                  </Text>
                </View>
                <Text style={{ fontSize: 11, color: '#64748b', fontWeight: '600' }}>
                  {n.created_at ? new Date(n.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''}
                </Text>
              </View>
              <Text style={[styles.title, { fontSize: 16, fontWeight: '800', color: '#0f172a' }]}>{n.title}</Text>
              {!!n.message && (
                <Text style={[styles.summary, { fontSize: 13.5, color: '#475569', marginTop: 4, lineHeight: 19 }]}>{n.message}</Text>
              )}
              {!!n.image_url && (
                <View style={{ marginTop: 12, borderRadius: 14, overflow: 'hidden', borderWidth: 1, borderColor: '#e2e8f0', backgroundColor: '#f8fafc' }}>
                  <Image
                    source={{ uri: n.image_url }}
                    style={{ width: '100%', height: 240 }}
                    resizeMode="contain"
                  />
                </View>
              )}
              {!!n.cta_text && !!n.action_route && (
                <TouchableOpacity
                  onPress={() => router.push(n.action_route)}
                  style={{
                    marginTop: 12,
                    backgroundColor: '#2563eb',
                    paddingVertical: 10,
                    paddingHorizontal: 16,
                    borderRadius: 12,
                    alignSelf: 'flex-start',
                  }}
                  activeOpacity={0.85}
                >
                  <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>{n.cta_text} →</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  header: {
    padding: 20,
    backgroundColor: '#0f172a',
    borderBottomLeftRadius: 24,
    borderBottomRightRadius: 24,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    elevation: 5,
  },
  headerTitle: { fontSize: 24, fontWeight: '900', color: '#fff' },
  headerSubtitle: { fontSize: 13, color: '#cbd5e1', marginTop: 4, fontWeight: '500' },
  chipScroll: { paddingHorizontal: 16, marginTop: 16, paddingBottom: 16 },
  chip: { backgroundColor: '#ffffff', borderWidth: 1, borderColor: '#e2e8f0', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, marginRight: 8 },
  chipActive: { backgroundColor: '#059669', borderColor: '#059669' },
  chipText: { fontSize: 13, color: '#475569', fontWeight: '700' },
  chipTextActive: { color: '#ffffff' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  errorBox: { marginHorizontal: 16, backgroundColor: '#fef2f2', borderColor: '#fecaca', borderWidth: 1, borderRadius: 12, padding: 12 },
  errorText: { color: '#b91c1c', fontSize: 14 },
  list: { flex: 1 },
  emptyText: { textAlign: 'center', fontSize: 15, color: '#64748b', marginTop: 32 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 20,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    elevation: 2,
    shadowColor: '#0f172a',
    shadowOpacity: 0.04,
    shadowRadius: 8,
  },
  cardUnread: { backgroundColor: '#f0fdf4', borderColor: '#86efac', borderWidth: 1.5 },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 },
  badge: { backgroundColor: '#ecfdf5', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  badgeText: { fontSize: 11, color: '#059669', fontWeight: '800', textTransform: 'uppercase' },
  unreadDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#10b981', marginTop: 4 },
  title: { fontSize: 16, fontWeight: '800', color: '#0f172a', marginBottom: 8, lineHeight: 22 },
  summary: { fontSize: 14, color: '#475569', lineHeight: 20, marginBottom: 16 },
  cardFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', borderTopWidth: 1, borderTopColor: '#f1f5f9', paddingTop: 12 },
  dateText: { fontSize: 12, color: '#94a3b8' },
  btnAction: { backgroundColor: '#059669', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10 },
  btnActionText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  btnActionOutlined: { borderColor: '#059669', borderWidth: 1, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10 },
  btnActionTextOutlined: { color: '#059669', fontSize: 13, fontWeight: '700' },
});

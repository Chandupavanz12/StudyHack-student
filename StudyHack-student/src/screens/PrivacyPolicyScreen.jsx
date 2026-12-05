import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const SECTIONS = [
  {
    title: '1. Information We Collect',
    body: 'When you register or use StudyHack, we collect your full name, email address, selected exam track (PUC, KCET, NEET, or Agri Practical), test scores, study progress, and support/feedback messages.',
  },
  {
    title: '2. Camera & Live Proctoring',
    body: 'Certain assessments marked as Live Proctored Tests require front-camera access to maintain exam integrity. Live video frames are transmitted only while the test is active for real-time invigilation by authorized administrators and are NOT permanently recorded or stored in our database.',
  },
  {
    title: '3. Screen Protection & Test Integrity',
    body: 'To protect copyrighted study materials, question papers (PYQs), and mock test integrity, screenshot/screen-recording capture is restricted on protected study and exam screens, and tab-switching activity may be monitored during active tests.',
  },
  {
    title: '4. Payments & Subscriptions',
    body: 'Subscription purchases and coupon redemptions are processed securely through Razorpay. StudyHack does not collect or store your credit/debit card numbers, UPI PINs, or net-banking credentials.',
  },
  {
    title: '5. Push Notifications',
    body: 'With your permission, we send push notifications for scheduled live tests, new study materials, announcements, and account updates. You can manage notification permissions anytime in your device settings.',
  },
  {
    title: '6. Data Security & Account Deletion',
    body: 'We use encrypted HTTPS communication and token-based authentication to safeguard your data. You may request account or data deletion at any time through the Feedback section in the app or by contacting our support team.',
  },
];

export default function PrivacyPolicyScreen() {
  const router = useRouter();

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} activeOpacity={0.75}>
          <Ionicons name="arrow-back" size={20} color="#0f172a" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Privacy Policy</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
        <View style={styles.heroCard}>
          <Text style={styles.heroBadge}>STUDYHACK • LEGAL</Text>
          <Text style={styles.heroTitle}>Your Privacy Matters</Text>
          <Text style={styles.heroSub}>Effective Date: December 2026</Text>
          <Text style={styles.heroDesc}>
            This Privacy Policy explains how StudyHack (&quot;we&quot;, &quot;our&quot;, or &quot;the App&quot;) collects, uses, and protects your information across our mobile and web platforms.
          </Text>
        </View>

        {SECTIONS.map((sec) => (
          <View key={sec.title} style={styles.card}>
            <Text style={styles.secTitle}>{sec.title}</Text>
            <Text style={styles.secBody}>{sec.body}</Text>
          </View>
        ))}

        <View style={styles.card}>
          <Text style={styles.secTitle}>7. Contact Us</Text>
          <Text style={styles.secBody}>
            If you have any questions about this Privacy Policy or your data, please reach out via the Feedback / Doubts section inside the StudyHack app.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17, fontWeight: '800', color: '#0f172a' },
  container: { padding: 16, gap: 12, paddingBottom: 40 },
  heroCard: {
    backgroundColor: '#064e3b',
    borderRadius: 18,
    padding: 18,
    gap: 6,
  },
  heroBadge: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#6ee7b7',
    letterSpacing: 0.8,
  },
  heroTitle: { fontSize: 22, fontWeight: '900', color: '#ffffff' },
  heroSub: { fontSize: 12, color: '#a7f3d0', fontWeight: '600' },
  heroDesc: { fontSize: 13, color: '#ecfdf5', lineHeight: 20, marginTop: 4 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 6,
  },
  secTitle: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  secBody: { fontSize: 13.5, color: '#475569', lineHeight: 21 },
});

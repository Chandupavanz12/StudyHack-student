import React from 'react';
import { Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';

/**
 * Google Play User Choice Billing Selector Modal.
 * Presents both Google Play Billing and Razorpay (Alternative Billing) cleanly
 * without breaking existing web, Expo Go, or coupon flows.
 */
export default function PaymentChoiceModal({
  visible,
  plan,
  priceLabel = '',
  busy = false,
  onClose,
  onSelectGooglePlay,
  onSelectRazorpay,
}) {
  if (!visible || !plan) return null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.header}>
            <Text style={styles.badge}>USER CHOICE BILLING</Text>
            <Text style={styles.title}>Choose Payment Method</Text>
            <Text style={styles.sub}>
              {plan.name || plan.title || 'StudyHack Plan'}
              {priceLabel ? ` • ${priceLabel}` : ''}
            </Text>
          </View>

          <View style={styles.body}>
            <TouchableOpacity
              style={[styles.optionBtn, styles.razorpayBtn]}
              onPress={onSelectRazorpay}
              disabled={busy}
              activeOpacity={0.85}
            >
              <View style={[styles.iconBox, { backgroundColor: '#e0f2fe' }]}>
                <Text style={styles.iconText}>💳</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.optionTitle}>Razorpay (UPI / Cards / NetBanking)</Text>
                <Text style={styles.optionSub}>Direct checkout via Razorpay India</Text>
              </View>
              <Text style={styles.arrow}>➔</Text>
            </TouchableOpacity>

            {Platform.OS === 'android' && (
              <TouchableOpacity
                style={[styles.optionBtn, styles.googlePlayBtn]}
                onPress={onSelectGooglePlay}
                disabled={busy}
                activeOpacity={0.85}
              >
                <View style={styles.iconBox}>
                  <Text style={styles.iconText}>▶️</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.optionTitle}>Google Play Billing</Text>
                  <Text style={styles.optionSub}>Pay with Google Play Balance, UPI, or Cards</Text>
                </View>
                <Text style={styles.arrow}>➔</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity style={styles.cancelBtn} onPress={onClose} disabled={busy} activeOpacity={0.75}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
    justifyContent: 'center',
    padding: 18,
  },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 22,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  header: {
    backgroundColor: '#0f172a',
    padding: 18,
  },
  badge: {
    fontSize: 10,
    fontWeight: '900',
    color: '#38bdf8',
    letterSpacing: 1,
    marginBottom: 4,
  },
  title: { fontSize: 18, fontWeight: '900', color: '#ffffff' },
  sub: { fontSize: 13, color: '#cbd5e1', marginTop: 3, fontWeight: '600' },
  body: { padding: 16, gap: 12 },
  optionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1.5,
  },
  googlePlayBtn: {
    backgroundColor: '#f0fdf4',
    borderColor: '#86efac',
  },
  razorpayBtn: {
    backgroundColor: '#f8fafc',
    borderColor: '#cbd5e1',
  },
  iconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: '#dcfce7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconText: { fontSize: 18 },
  optionTitle: { fontSize: 14.5, fontWeight: '800', color: '#0f172a' },
  optionSub: { fontSize: 12, color: '#64748b', marginTop: 2 },
  arrow: { fontSize: 15, fontWeight: '900', color: '#475569' },
  cancelBtn: {
    marginTop: 4,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
  },
  cancelText: { fontSize: 13.5, fontWeight: '800', color: '#475569' },
});

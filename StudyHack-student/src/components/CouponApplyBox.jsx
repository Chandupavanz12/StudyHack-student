import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { apiFetch } from '../api/client.js';

export default function CouponApplyBox({
  token,
  planCode = '',
  planId = null,
  exam = '',
  originalPricePaise = 0,
  appliedCoupon = null,
  onApply,
  onRemove,
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!originalPricePaise || originalPricePaise <= 0) return null;

  const handleApply = async () => {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) {
      setError('Enter a coupon code');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const res = await apiFetch('/api/student/coupons/validate', {
        token,
        method: 'POST',
        body: {
          code: clean,
          planCode,
          planId,
          exam,
          originalPricePaise,
        },
      });
      if (res?.valid) {
        onApply?.({
          code: res.coupon?.code || clean,
          name: res.coupon?.name || clean,
          discountType: res.coupon?.discountType,
          discountValue: res.coupon?.discountValue,
          discountPaise: Number(res.discountPaise || 0),
          finalPricePaise: Number(res.finalPricePaise ?? originalPricePaise),
        });
      } else {
        setError(res?.message || 'Invalid or expired coupon');
      }
    } catch (err) {
      setError(err?.message || 'Invalid or expired coupon');
    } finally {
      setBusy(false);
    }
  };

  if (appliedCoupon) {
    const discountRs = Math.round(Number(appliedCoupon.discountPaise || 0) / 100);
    const finalRs = Math.round(Number(appliedCoupon.finalPricePaise || 0) / 100);
    return (
      <View style={styles.appliedBox}>
        <View style={{ flex: 1 }}>
          <Text style={styles.appliedTitle}>
            🎟️ {appliedCoupon.code} applied! (-₹{discountRs})
          </Text>
          <Text style={styles.appliedSub}>
            Final Payable: {finalRs <= 0 ? 'FREE' : `₹${finalRs}`}
          </Text>
        </View>
        <TouchableOpacity
          style={styles.removeBtn}
          onPress={() => {
            setCode('');
            setError('');
            onRemove?.();
          }}
        >
          <Text style={styles.removeText}>Remove</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <TextInput
          style={styles.input}
          placeholder="Have a coupon code?"
          placeholderTextColor="#94a3b8"
          autoCapitalize="characters"
          value={code}
          onChangeText={(v) => {
            setCode(v.toUpperCase());
            if (error) setError('');
          }}
        />
        <TouchableOpacity
          style={[styles.applyBtn, busy && { opacity: 0.6 }]}
          onPress={handleApply}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <Text style={styles.applyText}>Apply</Text>
          )}
        </TouchableOpacity>
      </View>
      {!!error && <Text style={styles.errorText}>{error}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginTop: 8, marginBottom: 8, gap: 4 },
  row: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12.5,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  applyBtn: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  errorText: { color: '#dc2626', fontSize: 11.5, fontWeight: '600' },
  appliedBox: {
    marginTop: 8,
    marginBottom: 8,
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#6ee7b7',
    borderRadius: 10,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  appliedTitle: { fontSize: 12.5, fontWeight: '800', color: '#065f46' },
  appliedSub: { fontSize: 11.5, fontWeight: '700', color: '#047857', marginTop: 2 },
  removeBtn: {
    backgroundColor: '#fee2e2',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  removeText: { fontSize: 11, fontWeight: '800', color: '#b91c1c' },
});

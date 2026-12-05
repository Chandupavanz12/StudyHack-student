import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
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

  const slideUpAnim = useRef(new Animated.Value(28)).current;
  const scaleAnim = useRef(new Animated.Value(0.9)).current;
  const opacityAnim = useRef(new Animated.Value(0)).current;
  const badgePulseAnim = useRef(new Animated.Value(1)).current;
  const float1Y = useRef(new Animated.Value(24)).current;
  const float1Op = useRef(new Animated.Value(0)).current;
  const float2Y = useRef(new Animated.Value(28)).current;
  const float2Op = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!appliedCoupon) return;
    slideUpAnim.setValue(28);
    scaleAnim.setValue(0.9);
    opacityAnim.setValue(0);
    badgePulseAnim.setValue(1);
    float1Y.setValue(24);
    float1Op.setValue(0);
    float2Y.setValue(28);
    float2Op.setValue(0);

    Animated.parallel([
      Animated.spring(slideUpAnim, {
        toValue: 0,
        friction: 6,
        tension: 95,
        useNativeDriver: true,
      }),
      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 5,
        tension: 120,
        useNativeDriver: true,
      }),
      Animated.timing(opacityAnim, {
        toValue: 1,
        duration: 280,
        easing: Easing.out(Easing.ease),
        useNativeDriver: true,
      }),
      Animated.sequence([
        Animated.timing(badgePulseAnim, {
          toValue: 1.3,
          duration: 200,
          useNativeDriver: true,
        }),
        Animated.spring(badgePulseAnim, {
          toValue: 1,
          friction: 4,
          useNativeDriver: true,
        }),
      ]),
      Animated.sequence([
        Animated.timing(float1Op, { toValue: 1, duration: 150, useNativeDriver: true }),
        Animated.parallel([
          Animated.timing(float1Y, {
            toValue: -28,
            duration: 950,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(float1Op, {
            toValue: 0,
            duration: 950,
            easing: Easing.in(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      ]),
      Animated.sequence([
        Animated.delay(140),
        Animated.timing(float2Op, { toValue: 1, duration: 150, useNativeDriver: true }),
        Animated.parallel([
          Animated.timing(float2Y, {
            toValue: -32,
            duration: 950,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(float2Op, {
            toValue: 0,
            duration: 950,
            easing: Easing.in(Easing.ease),
            useNativeDriver: true,
          }),
        ]),
      ]),
    ]).start();
  }, [appliedCoupon, slideUpAnim, scaleAnim, opacityAnim, badgePulseAnim, float1Y, float1Op, float2Y, float2Op]);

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
    const pctTag =
      appliedCoupon.discountType === 'percentage' && appliedCoupon.discountValue
        ? ` (${appliedCoupon.discountValue}% OFF)`
        : '';

    return (
      <View style={{ position: 'relative' }}>
        <Animated.Text
          pointerEvents="none"
          style={[
            styles.floatingParticle,
            { left: 16, opacity: float1Op, transform: [{ translateY: float1Y }] },
          ]}
        >
          🎉 ✨
        </Animated.Text>
        <Animated.Text
          pointerEvents="none"
          style={[
            styles.floatingParticle,
            { right: 24, opacity: float2Op, transform: [{ translateY: float2Y }] },
          ]}
        >
          💸 🎊
        </Animated.Text>
        <Animated.View
          style={[
            styles.appliedBox,
            {
              opacity: opacityAnim,
              transform: [{ translateY: slideUpAnim }, { scale: scaleAnim }],
            },
          ]}
        >
          <Animated.View style={[styles.celebrateBadge, { transform: [{ scale: badgePulseAnim }] }]}>
            <Text style={{ fontSize: 18 }}>🎉</Text>
          </Animated.View>
          <View style={{ flex: 1 }}>
            <Text style={styles.appliedTitle}>
              {appliedCoupon.code} Applied!{pctTag}
            </Text>
            <Text style={styles.savingsBanner}>
              You saved ₹{discountRs} with this coupon!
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
        </Animated.View>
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
  floatingParticle: {
    position: 'absolute',
    bottom: 8,
    fontSize: 18,
    zIndex: 10,
  },
  appliedBox: {
    marginTop: 8,
    marginBottom: 8,
    backgroundColor: '#ecfdf5',
    borderWidth: 1.5,
    borderColor: '#10b981',
    borderRadius: 12,
    padding: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  celebrateBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#d1fae5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  appliedTitle: { fontSize: 12.5, fontWeight: '900', color: '#065f46' },
  savingsBanner: { fontSize: 12, fontWeight: '800', color: '#059669', marginTop: 1 },
  appliedSub: { fontSize: 11, fontWeight: '700', color: '#047857', marginTop: 1 },
  removeBtn: {
    backgroundColor: '#fee2e2',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  removeText: { fontSize: 11, fontWeight: '800', color: '#b91c1c' },
});

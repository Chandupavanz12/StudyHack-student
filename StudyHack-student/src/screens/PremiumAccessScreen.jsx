import { useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiFetch, clearApiCache } from '../api/client.js';
import PaymentChoiceModal from '../components/PaymentChoiceModal.jsx';
import PlansCarouselSection from '../components/PlansCarouselSection.jsx';
import { API_BASE_URL } from '../config/env.js';
import { useAuth } from '../contexts/AuthContext.jsx';
import { isPlayBillingSupported, startGooglePlayUserChoicePurchase } from '../services/playBilling.js';

WebBrowser.maybeCompleteAuthSession();

function formatINR(paise) {
  const n = Number(paise || 0) / 100;
  return `₹${n.toFixed(2)}`;
}

const PLAN_META = {
  pyq: { icon: '📄', color: '#0284c7', badge: 'PYQ Access', highlight: false },
  materials: { icon: '📚', color: '#059669', badge: 'Study PDFs', highlight: false },
  combo: { icon: '⭐', color: '#d97706', badge: 'Best Value', highlight: true },
};

const PLAN_BULLETS = {
  pyq: ['All centres PYQ', 'Agri practical exam guidance', 'KCET counselling guidance', 'Mobile and desktop friendly and 365 days validity'],
  materials: ['20+ Chapter study materials', 'Agri practical exam guidance', 'KCET counselling guidance', 'Doubts clarification in WhatsApp (limited messages)', 'New uploads unlock automatically', '365 days validity'],
  combo: ['All centres PYQ & 20+ chapters study materials', 'Agri practical exam guidance', 'KCET counselling guidance', 'Doubts clarification through call and WhatsApp', 'New uploads unlock automatically', '365 days validity'],
};

export default function PremiumAccessScreen() {
  const { token, user } = useAuth();
  const params = useLocalSearchParams();
  const router = useRouter();

  const [plans, setPlans] = useState([]);
  const [status, setStatus] = useState(null);
  const [subscriptionDisabled, setSubscriptionDisabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [payingPlanId, setPayingPlanId] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const bustAndRefresh = async () => {
    clearApiCache();
    const [p, s] = await Promise.all([
      apiFetch('/api/student/premium/plans', { token, noCache: true }),
      apiFetch('/api/student/premium/status', { token, noCache: true }),
    ]);
    setPlans(Array.isArray(p?.plans) ? p.plans : []);
    setSubscriptionDisabled(Boolean(p?.subscriptionDisabled));
    setStatus(s?.access || null);
  };

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') {
        apiFetch('/api/student/premium/payment-status', { token })
          .then((payCheck) => {
            if (payCheck?.activated) {
              setMessage(`🎉 Payment successful! ${payCheck.planName || 'Premium'} is now active.`);
              bustAndRefresh();
            }
          })
          .catch(() => { });
      }
    });
    return () => {
      sub.remove();
    };
  }, [token]);

  useEffect(() => {
    let alive = true;
    let pollTimer = null;
    (async () => {
      try {
        setLoading(true);
        setError('');

        const isJustPaid = Boolean(params.success === 'PremiumActivated' || params.payment === 'success' || params.success);
        if (isJustPaid) {
          setMessage('🎉 Payment successful! Activating your Agri Practical plan...');
          setCheckingPayment(true);
          try {
            const payCheck = await apiFetch('/api/student/premium/payment-status', { token, noCache: true });
            if (payCheck?.activated && alive) {
              setMessage(`🎉 Payment successful! ${payCheck.planName || 'Agri Plan'} is now active.`);
            }
          } catch (_) { } finally {
            if (alive) setCheckingPayment(false);
          }

          // Background silent poll every 3s for up to 30s so plans auto-unlock without manual refresh
          let attempts = 0;
          pollTimer = setInterval(async () => {
            attempts += 1;
            if (!alive || attempts > 10) {
              clearInterval(pollTimer);
              return;
            }
            try {
              const payCheck = await apiFetch('/api/student/premium/payment-status', { token, noCache: true });
              if (payCheck?.activated && alive) {
                setMessage(`🎉 Payment successful! ${payCheck.planName || 'Agri Plan'} is now active.`);
                await bustAndRefresh();
                clearInterval(pollTimer);
              }
            } catch (_) { }
          }, 3000);
        } else if (params.error) {
          setError('Payment verification failed. Please contact support if amount was deducted.');
        }

        await bustAndRefresh();
      } catch (e) {
        if (!alive) return;
        setError(e?.message || 'Failed to load premium plans');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [token, params.success, params.payment, params.error]);

  const [choiceTarget, setChoiceTarget] = useState(null);

  const launchRazorpayBuy = async (planCode, couponCode = '', externalTransactionToken = '') => {
    try {
      setPayingPlanId(planCode);
      setMessage('');
      setError('');

      const orderRes = await apiFetch('/api/student/premium/order', {
        token, method: 'POST', body: { planCode, couponCode: couponCode || undefined },
      });

      if (orderRes?.alreadyActive) {
        setMessage('✅ Your premium access is already active!');
        setPlans((prev) =>
          prev.map((p) =>
            String(p.code || '').toLowerCase() === String(planCode).toLowerCase()
              ? { ...p, isActive: true }
              : p
          )
        );
        await bustAndRefresh();
        return;
      }

      if (orderRes?.free) {
        setMessage('🎉 Premium activated successfully!');
        setPlans((prev) =>
          prev.map((p) =>
            String(p.code || '').toLowerCase() === String(planCode).toLowerCase()
              ? { ...p, isActive: true }
              : p
          )
        );
        setStatus((prev) => ({
          ...(prev || {}),
          [String(planCode).toLowerCase()]: { unlocked: true },
          ...(String(planCode).toLowerCase() === 'combo'
            ? { pyq: { unlocked: true }, materials: { unlocked: true } }
            : {}),
        }));
        await bustAndRefresh();
        return;
      }

      if (externalTransactionToken && orderRes?.orderId) {
        apiFetch('/api/student/google-play/report-alternative', {
          token,
          method: 'POST',
          body: { orderId: orderRes.orderId, externalTransactionToken },
        }).catch(() => {});
      }

      // Open Hosted Web Checkout for Razorpay
      const { orderId, amountPaise, user: orderUser, plan } = orderRes;
      const isWeb = Platform.OS === 'web';
      let appRedirectUrl = 'mymobileapp://student/premium';
      if (isWeb && typeof window !== 'undefined') {
        const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
        appRedirectUrl = `${window.location.origin}/student/premium?payment=success${tokenParam}`;
      }
      const checkoutBase = API_BASE_URL || 'https://kcet-agri-practical.onrender.com';
      const checkoutUrl = `${checkoutBase}/api/student/premium/checkout?orderId=${orderId}&amount=${amountPaise}&name=${encodeURIComponent(orderUser?.name || user?.name || '')}&email=${encodeURIComponent(orderUser?.email || user?.email || '')}&planId=${plan?.code || ''}&redirect_url=${encodeURIComponent(appRedirectUrl)}`;

      if (isWeb && typeof window !== 'undefined') {
        window.location.href = checkoutUrl;
        return;
      }

      try {
        const result = await WebBrowser.openAuthSessionAsync(checkoutUrl, appRedirectUrl);
        if (result?.type === 'success' && result?.url && result.url.includes('error=')) {
          setError('Payment verification failed. Please contact support if amount was deducted.');
        }
      } catch (_browserErr) {
        await Linking.openURL(checkoutUrl);
      }

      // Automatically verify and refresh status after browser session
      setCheckingPayment(true);
      try {
        const payCheck = await apiFetch('/api/student/premium/payment-status', { token });
        if (payCheck?.activated) {
          setMessage(`🎉 Payment successful! ${payCheck.planName || 'Premium'} is now active.`);
        }
      } catch (_) { } finally {
        setCheckingPayment(false);
      }

      await bustAndRefresh();

    } catch (e) {
      setError(e?.message || 'Payment failed. Please try again.');
    } finally {
      setPayingPlanId(null);
    }
  };

  const checkMyPayment = async () => {
    try {
      setCheckingPayment(true);
      setError('');
      const payCheck = await apiFetch('/api/student/premium/payment-status', { token });
      if (payCheck?.activated) {
        setMessage(`🎉 Payment confirmed! ${payCheck.planName} is now active.`);
        await bustAndRefresh();
      } else if (payCheck?.hasPending) {
        setMessage('⏳ Your payment is still being processed by the bank. Please wait a minute and tap "Check My Payment" again.');
      } else {
        setMessage('ℹ️ No pending payment found. If you were charged, please contact support with your payment reference number.');
      }
    } catch (_e) {
      setError('Could not check payment status. Please try again.');
    } finally {
      setCheckingPayment(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color="#d97706" />
        </View>
      </SafeAreaView>
    );
  }

  const hasAnyAccess = !!(status?.combo?.unlocked || status?.pyq?.unlocked || status?.materials?.unlocked);

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.container}>
        {checkingPayment && (
          <View style={styles.alertBoxInfo}>
            <ActivityIndicator size="small" color="#2563eb" style={{ marginRight: 8 }} />
            <Text style={styles.alertBoxInfoText}>Checking your payment status…</Text>
          </View>
        )}

        {!!message && (
          <View style={styles.alertBoxSuccess}>
            <Text style={styles.alertBoxSuccessText}>{message}</Text>
          </View>
        )}

        {!!error && (
          <View style={styles.alertBoxError}>
            <Text style={styles.alertBoxErrorText}>{error}</Text>
          </View>
        )}

        <View style={styles.header}>
          <TouchableOpacity
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/student/dashboard'))}
            style={{ alignSelf: 'flex-start', backgroundColor: '#e2e8f0', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, marginBottom: 10 }}
          >
            <Text style={{ fontSize: 13, fontWeight: '700', color: '#0f172a' }}>← Back</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>💳 Choose Your Plan</Text>
          <Text style={styles.headerSubtitle}>Get unlimited access to all 20 chapter materials, PYQs, and everything you need to score top marks.</Text>
        </View>

        {subscriptionDisabled ? (
          <View style={styles.recoveryBox}>
            <Text style={styles.recoveryText}>Subscription plans are currently unavailable.</Text>
          </View>
        ) : (
          <>
            <PlansCarouselSection
              plans={plans.map((p) => {
                const code = String(p.code || '').toLowerCase();
                return {
                  ...p,
                  features: PLAN_BULLETS[code] || (Array.isArray(p.features) ? p.features : []),
                };
              })}
              examName="Agri Practical"
              themeColor="#059669"
              payingPlanId={payingPlanId}
              isPlanActiveFn={(p) => {
                const code = String(p.code || '').toLowerCase();
                return Boolean(p.isActive || status?.[code]?.unlocked);
              }}
              onSelectPlan={(p, couponCode) => {
                const code = String(p.code || '').toLowerCase();
                if (Platform.OS === 'android' && isPlayBillingSupported()) {
                  setChoiceTarget({ plan: p, planCode: code, couponCode });
                } else {
                  launchRazorpayBuy(code, couponCode);
                }
              }}
              onAccessUnlocked={() => router.push('/student/materials?exam=agri')}
              onViewAllPlans={() => router.push('/student/all-plans?exam=agri')}
            />

            {!hasAnyAccess && !checkingPayment && (
              <View style={styles.recoveryBox}>
                <Text style={styles.recoveryText}><Text style={{ fontWeight: 'bold' }}>Already paid?</Text> If you completed payment in your UPI / bank app but this page still shows locked, tap the button — we&apos;ll recover your access instantly without charging you again.</Text>
                <TouchableOpacity style={styles.btnRecovery} onPress={checkMyPayment} disabled={checkingPayment}>
                  <Text style={styles.btnRecoveryText}>🔍 Check My Payment</Text>
                </TouchableOpacity>
              </View>
            )}
          </>
        )}
      </ScrollView>

      <PaymentChoiceModal
        visible={!!choiceTarget}
        plan={choiceTarget?.plan}
        busy={!!payingPlanId}
        onClose={() => setChoiceTarget(null)}
        onSelectGooglePlay={async () => {
          const target = choiceTarget;
          if (!target) return;
          setChoiceTarget(null);
          try {
            setPayingPlanId(target.planCode);
            const gpRes = await startGooglePlayUserChoicePurchase({
              plan: target.plan,
              exam: 'agri',
              token,
              couponCode: target.couponCode || '',
              onAlternativeSelected: (extToken) => {
                launchRazorpayBuy(target.planCode, target.couponCode, extToken);
              },
            });
            if (gpRes?.verified) {
              setMessage('🎉 Premium activated via Google Play!');
              await bustAndRefresh();
            }
          } catch (e) {
            setError(e?.message || 'Unable to complete Google Play purchase');
          } finally {
            setPayingPlanId(null);
          }
        }}
        onSelectRazorpay={() => {
          const target = choiceTarget;
          setChoiceTarget(null);
          if (target) launchRazorpayBuy(target.planCode, target.couponCode);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  loadingContainer: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  container: { padding: 16, paddingVertical: 24, gap: 16 },
  alertBoxInfo: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#eff6ff', borderColor: '#bfdbfe', borderWidth: 1, padding: 12, borderRadius: 12 },
  alertBoxInfoText: { color: '#1d4ed8', fontSize: 14, fontWeight: '500' },
  alertBoxSuccess: { backgroundColor: '#f0fdf4', borderColor: '#bbf7d0', borderWidth: 1, padding: 12, borderRadius: 12 },
  alertBoxSuccessText: { color: '#15803d', fontSize: 14, fontWeight: 'bold' },
  alertBoxError: { backgroundColor: '#fef2f2', borderColor: '#fecaca', borderWidth: 1, padding: 12, borderRadius: 12 },
  alertBoxErrorText: { color: '#b91c1c', fontSize: 14, fontWeight: 'bold' },
  recoveryBox: { backgroundColor: '#fffbeb', borderColor: '#fde68a', borderWidth: 1, padding: 16, borderRadius: 16, gap: 12 },
  recoveryText: { color: '#92400e', fontSize: 14, lineHeight: 20 },
  btnRecovery: { backgroundColor: '#f59e0b', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, alignSelf: 'flex-start' },
  btnRecoveryText: { color: '#fff', fontSize: 14, fontWeight: 'bold' },
  header: { alignItems: 'center', marginVertical: 16 },
  headerTitle: { fontSize: 24, fontWeight: 'bold', color: '#0f172a', marginBottom: 8, textAlign: 'center' },
  headerSubtitle: { fontSize: 14, color: '#475569', textAlign: 'center', lineHeight: 20 },
  plansGrid: { gap: 24, alignItems: 'center' },
  planCard: { backgroundColor: '#fff', borderRadius: 24, padding: 24, width: '100%', maxWidth: 420, borderWidth: 1, borderColor: '#e2e8f0', shadowColor: '#000', shadowOpacity: 0.06, shadowRadius: 12, elevation: 3 },
  planCardHighlight: { borderColor: '#10b981', borderWidth: 2 },
  highlightBadge: { position: 'absolute', top: 0, alignSelf: 'center', backgroundColor: '#059669', paddingHorizontal: 16, paddingVertical: 4, borderBottomLeftRadius: 10, borderBottomRightRadius: 10 },
  highlightBadgeText: { color: '#fff', fontSize: 10, fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: 1 },
  planHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, marginTop: 8 },
  planIconBox: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  planIcon: { fontSize: 24, color: '#fff' },
  statusBadge: { backgroundColor: '#f1f5f9', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 16 },
  statusBadgeText: { fontSize: 12, fontWeight: 'bold', color: '#475569' },
  statusBadgeActive: { backgroundColor: '#dcfce7', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 16 },
  statusBadgeActiveText: { fontSize: 12, fontWeight: 'bold', color: '#166534' },
  planName: { fontSize: 20, fontWeight: 'bold', color: '#0f172a' },
  planPrice: { fontSize: 32, fontWeight: 'extrabold', color: '#0f172a', marginTop: 4 },
  planPricePeriod: { fontSize: 14, fontWeight: '500', color: '#64748b' },
  planDuration: { fontSize: 14, fontWeight: '500', color: '#64748b', marginTop: 8 },
  planExpiry: { fontSize: 12, fontWeight: 'bold', color: '#059669', marginTop: 4 },
  planBullets: { marginTop: 24, gap: 12, marginBottom: 24 },
  bulletRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  bulletIcon: { fontSize: 14, fontWeight: 'bold', marginTop: 2 },
  bulletText: { fontSize: 14, color: '#475569', lineHeight: 20, flex: 1 },
  planActions: { marginTop: 'auto' },
  btnBuy: { paddingVertical: 14, borderRadius: 12, alignItems: 'center', shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 5, elevation: 3 },
  btnBuyText: { color: '#fff', fontSize: 16, fontWeight: 'bold' },
  btnDisabled: { backgroundColor: '#f1f5f9', paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  btnDisabledText: { color: '#94a3b8', fontSize: 16, fontWeight: 'bold' },
});

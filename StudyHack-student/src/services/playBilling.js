import { isRunningInExpoGo } from 'expo';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';
import { apiFetch } from '../api/client.js';

function isExpoGoClient() {
  try {
    if (typeof isRunningInExpoGo === 'function' && isRunningInExpoGo()) return true;
  } catch {}
  return (
    Constants.appOwnership === 'expo' ||
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  );
}

function getIapModule() {
  if (Platform.OS !== 'android' || isExpoGoClient()) return null;
  try {
    return require('react-native-iap');
  } catch {
    return null;
  }
}

export function isPlayBillingSupported() {
  return Platform.OS === 'android' && !isExpoGoClient() && Boolean(getIapModule());
}

export function getPlayProductId(plan, exam = 'agri') {
  if (plan?.googlePlayProductId) return String(plan.googlePlayProductId).trim();
  const raw = `studyhack_${String(exam || 'agri').toLowerCase()}_${String(plan?.code || plan?.id || 'plan')}`;
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

/**
 * Initiates a Google Play User Choice Billing purchase on native Android builds.
 * If the user selects Alternative Billing (Razorpay) inside Google Play's User Choice dialog,
 * `onAlternativeSelected(externalTransactionToken)` is invoked so Razorpay checkout launches.
 */
export async function startGooglePlayUserChoicePurchase({
  plan,
  exam = 'agri',
  token,
  couponCode = '',
  onAlternativeSelected,
}) {
  const iap = getIapModule();
  if (!iap) {
    throw new Error('Google Play Billing is only available in the Play Store / native Android build.');
  }

  const productId = getPlayProductId(plan, exam);

  // Connect with User Choice Billing enabled
  let connected = false;
  try {
    connected = await iap.initConnection({ enableBillingProgramAndroid: 'user-choice-billing' });
  } catch {
    connected = await iap.initConnection();
  }
  if (!connected) {
    throw new Error('Unable to connect to Google Play Billing service.');
  }

  return new Promise(async (resolve, reject) => {
    let settled = false;
    let purchaseSub = null;
    let errorSub = null;
    let choiceSub = null;

    const cleanup = () => {
      try { purchaseSub?.remove?.(); } catch {}
      try { errorSub?.remove?.(); } catch {}
      try { choiceSub?.remove?.(); } catch {}
    };

    try {
      if (typeof iap.userChoiceBillingListenerAndroid === 'function') {
        choiceSub = iap.userChoiceBillingListenerAndroid((details) => {
          if (settled) return;
          settled = true;
          cleanup();
          const extToken = details?.externalTransactionToken || '';
          if (typeof onAlternativeSelected === 'function') {
            onAlternativeSelected(extToken);
          }
          resolve({ gateway: 'user_choice_alternative', externalTransactionToken: extToken });
        });
      }

      purchaseSub = iap.purchaseUpdatedListener(async (purchase) => {
        if (settled) return;
        const pToken = purchase?.purchaseToken || '';
        const pProduct = purchase?.productId || productId;
        if (!pToken) return;
        try {
          const verifyRes = await apiFetch('/api/student/google-play/verify', {
            token,
            method: 'POST',
            body: {
              exam,
              planId: plan?.id,
              planCode: plan?.code,
              productId: pProduct,
              purchaseToken: pToken,
              orderId: purchase?.transactionId || purchase?.orderId || '',
              couponCode: couponCode || undefined,
            },
          });
          if (!verifyRes?.ok) {
            throw new Error(verifyRes?.message || 'Google Play purchase verification failed');
          }
          try {
            await iap.finishTransaction({ purchase, isConsumable: false });
          } catch {}
          settled = true;
          cleanup();
          resolve({ gateway: 'google_play', verified: true });
        } catch (err) {
          settled = true;
          cleanup();
          reject(err);
        }
      });

      errorSub = iap.purchaseErrorListener((err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err?.code === 'E_USER_CANCELLED' || err?.code === 'user-cancelled') {
          resolve({ cancelled: true });
        } else {
          reject(new Error(err?.message || 'Google Play purchase failed'));
        }
      });

      let products = [];
      try {
        products = await iap.fetchProducts({ skus: [productId], type: 'in-app' });
      } catch (qErr) {
        settled = true;
        cleanup();
        reject(
          new Error(
            `Google Play could not query product "${productId}". Ensure: (1) "${productId}" is created & Active in Play Console -> In-app products, and (2) the app is installed from a Google Play Internal/Closed Testing track.`
          )
        );
        return;
      }
      if (!Array.isArray(products) || products.length === 0) {
        settled = true;
        cleanup();
        reject(
          new Error(
            `Google Play product "${productId}" is not yet configured in Play Console. Please use Razorpay or configure this SKU in Play Console.`
          )
        );
        return;
      }

      await iap.requestPurchase({
        request: { google: { skus: [productId] } },
        type: 'in-app',
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    }
  });
}

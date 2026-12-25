import { LinearGradient } from 'expo-linear-gradient';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  FlatList,
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiFetch, clearApiCache } from '../api/client.js';
import PaymentChoiceModal from '../components/PaymentChoiceModal.jsx';
import PlansCarouselSection from '../components/PlansCarouselSection.jsx';
import { API_BASE_URL } from '../config/env.js';
import { getChaptersForExamSubject } from '../constants/chapters.js';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useBlockScreenshots } from '../hooks/useBlockScreenshots.js';
import { isPlayBillingSupported, startGooglePlayUserChoicePurchase } from '../services/playBilling.js';

const EXAM_CONFIG = {
  puc: {
    name: 'PUC',
    fullName: 'Pre-University Certificate (Class 12)',
    tagline: 'Study • Practice • Ace',
    themeColor: '#4f46e5',
    accentColor: '#818cf8',
    gradient: ['#1e1b4b', '#4338ca'],
    icon: '📄',
    subjects: [
      { name: 'Physics', icon: '⚛️', color: '#0284c7', bg: '#e0f2fe' },
      { name: 'Chemistry', icon: '🧪', color: '#7c3aed', bg: '#f3e8ff' },
      { name: 'Mathematics', icon: '📐', color: '#ea580c', bg: '#ffedd5' },
      { name: 'Biology', icon: '🧬', color: '#16a34a', bg: '#dcfce7' },
    ],
    hasVideos: true,
  },
  kcet: {
    name: 'KCET',
    fullName: 'Karnataka Common Entrance Test',
    tagline: 'Target Your Rank',
    themeColor: '#0284c7',
    accentColor: '#38bdf8',
    gradient: ['#082f49', '#0284c7'],
    icon: '🎯',
    subjects: [
      { name: 'Physics', icon: '⚛️', color: '#0284c7', bg: '#e0f2fe' },
      { name: 'Chemistry', icon: '🧪', color: '#7c3aed', bg: '#f3e8ff' },
      { name: 'Mathematics', icon: '📐', color: '#ea580c', bg: '#ffedd5' },
      { name: 'Biology', icon: '🧬', color: '#16a34a', bg: '#dcfce7' },
    ],
    hasVideos: false,
  },
  neet: {
    name: 'NEET',
    fullName: 'National Eligibility cum Entrance Test',
    tagline: 'Prepare for Success',
    themeColor: '#e11d48',
    accentColor: '#fb7185',
    gradient: ['#4c0519', '#e11d48'],
    icon: '🩺',
    subjects: [
      { name: 'Physics', icon: '⚛️', color: '#0284c7', bg: '#e0f2fe' },
      { name: 'Chemistry', icon: '🧪', color: '#7c3aed', bg: '#f3e8ff' },
      { name: 'Botany', icon: '🌿', color: '#16a34a', bg: '#dcfce7' },
      { name: 'Zoology', icon: '🧬', color: '#e11d48', bg: '#ffe4e6' },
      // STRICTLY NO MATHEMATICS FOR NEET
    ],
    hasVideos: false,
  },
  agri: {
    name: 'Agri Practical',
    fullName: 'KCET Agriculture Practical Exam',
    tagline: 'Grow Your Future',
    themeColor: '#16a34a',
    accentColor: '#4ade80',
    gradient: ['#064e3b', '#10b981'],
    icon: '🌱',
    subjects: [], // No subjects for Agri
    hasVideos: true, // Only Agri has video guidance
  },
};

// ─── Client In-Memory Cache for Instant 0-second landing ────────────────────
const EXAM_CLIENT_CACHE = new Map();

export default function ExamDetailsScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const params = useLocalSearchParams();
  const { token, user } = useAuth();

  const examId = String(params.examId || 'puc').toLowerCase().trim();
  const initialModule = String(params.module || '').toLowerCase().trim();
  const config = EXAM_CONFIG[examId] || EXAM_CONFIG.puc;

  // Navigation flow state: 'modules' | 'content' | 'plans' | 'activity'
  const [view, setView] = useState(
    initialModule === 'plans' ? 'plans' : ['materials', 'tests', 'pyqs'].includes(initialModule) ? 'content' : 'modules'
  );
  const [selectedModule, setSelectedModule] = useState(
    ['materials', 'tests', 'pyqs', 'plans'].includes(initialModule) ? initialModule : 'materials'
  ); // 'materials' | 'tests' | 'pyqs' | 'plans'

  useEffect(() => {
    const mod = String(params.module || '').toLowerCase().trim();
    if (mod === 'plans') {
      setView('plans');
    } else if (['materials', 'tests', 'pyqs'].includes(mod)) {
      setSelectedModule(mod);
      if (mod === 'materials') {
        setSelectedSubject((prev) =>
          !prev || prev === 'All' ? EXAM_CONFIG[examId]?.subjects?.[0]?.name || 'Physics' : prev
        );
      }
      setView('content');
    }
  }, [params.module, examId]);
  const [selectedSubject, setSelectedSubject] = useState(
    initialModule === 'materials' ? EXAM_CONFIG[examId]?.subjects?.[0]?.name || 'Physics' : 'All'
  );
  const [selectedPucYear, setSelectedPucYear] = useState('1st_puc');
  const [expandedChapters, setExpandedChapters] = useState({});
  const toggleChapter = (key) => {
    setExpandedChapters((prev) => ({ ...prev, [key]: !prev[key] }));
  };
  const cachedData = EXAM_CLIENT_CACHE.get(examId);

  // Prevent screenshots when viewing Study Materials, PYQs, or Mock Tests
  useBlockScreenshots(view === 'content');

  const [activities, setActivities] = useState(cachedData?.activities || []);
  const [selectedActivity, setSelectedActivity] = useState(null);
  const [examProgress, setExamProgress] = useState(
    cachedData?.examProgress || { progressPercent: 0, testsAttended: 0, avgAccuracy: 0 }
  );

  const [banners, setBanners] = useState(cachedData?.banners || [
    {
      id: 1,
      title: `Master ${config.name}`,
      highlight_text: config.tagline,
      subtitle: config.fullName,
      button_text: 'Explore Content >',
      bg_gradient_start: config.gradient[0],
      bg_gradient_end: config.gradient[1],
    },
  ]);
  const [activeBannerIdx, setActiveBannerIdx] = useState(0);
  const bannerFlatListRef = useRef(null);
  const { width: windowWidth } = useWindowDimensions();
  const screenWidth = Math.min(windowWidth || 380, 480);
  const BANNER_CARD_WIDTH = screenWidth - 32;
  const [materials, setMaterials] = useState(cachedData?.materials || []);
  const [modelPapers, setModelPapers] = useState(cachedData?.modelPapers || []);
  const [pyqs, setPyqs] = useState(cachedData?.pyqs || []);
  const [tests, setTests] = useState(cachedData?.tests || []);
  const [selectedPyqYear, setSelectedPyqYear] = useState(null);
  const [selectedModelYear, setSelectedModelYear] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const hasLive = tests.some((t) => String(t.testMode || '').toLowerCase() === 'live_proctored' && t.endTime);
    if (!hasLive) return;
    const id = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(id);
  }, [tests]);
  const [plans, setPlans] = useState(cachedData?.plans || []);
  const [activePlanCodes, setActivePlanCodes] = useState(cachedData?.activePlanCodes || []);
  const [isSubscribed, setIsSubscribed] = useState(cachedData?.isSubscribed || false);
  const [justActivated, setJustActivated] = useState(false);
  const [subscriptionDisabled, setSubscriptionDisabled] = useState(cachedData?.subscriptionDisabled || false);
  const [activePlanCode, setActivePlanCode] = useState(cachedData?.activePlanCode || null);
  const [loading, setLoading] = useState(!cachedData);
  const [fetchingContent, setFetchingContent] = useState(!cachedData);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [payingPlanId, setPayingPlanId] = useState(null);

  // Auto-scroll banners one-by-one every 4 seconds with smooth sliding animation
  useEffect(() => {
    if (banners.length <= 1) return;
    const interval = setInterval(() => {
      setActiveBannerIdx((prev) => {
        const next = (prev + 1) % banners.length;
        bannerFlatListRef.current?.scrollToOffset({
          offset: next * (BANNER_CARD_WIDTH + 12),
          animated: true,
        });
        return next;
      });
    }, 4000);
    return () => clearInterval(interval);
  }, [banners.length]);

  // Hardware back button & swipe-back gesture handler for Android/iOS
  useFocusEffect(
    useCallback(() => {
      const onBackPress = () => {
        if (view === 'content' && selectedModule === 'pyqs' && selectedPyqYear) {
          setSelectedPyqYear(null);
          return true;
        }
        if (view === 'content' && selectedModule === 'model-papers' && selectedModelYear) {
          setSelectedModelYear(null);
          return true;
        }
        if (['content', 'plans', 'activity', 'subjects'].includes(view)) {
          setView('modules');
          return true;
        }
        return false; // let system navigate back to dashboard
      };

      const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => sub.remove();
    }, [view, selectedModule, selectedPyqYear, selectedModelYear])
  );

  useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', (e) => {
      if (view === 'content' && selectedModule === 'pyqs' && selectedPyqYear) {
        e.preventDefault();
        setSelectedPyqYear(null);
        return;
      }
      if (view === 'content' && selectedModule === 'model-papers' && selectedModelYear) {
        e.preventDefault();
        setSelectedModelYear(null);
        return;
      }
      if (['content', 'plans', 'activity', 'subjects'].includes(view)) {
        e.preventDefault();
        setView('modules');
      }
    });
    return unsubscribe;
  }, [navigation, view, selectedModule, selectedPyqYear, selectedModelYear]);

  // Load ALL Exam Data together before rendering dashboard so banners, packages, progress & content appear simultaneously
  const loadExamData = async (showContentSpinner = false) => {
    if (showContentSpinner) {
      setLoading(true);
      setFetchingContent(true);
    }
    try {
      setError('');

      if (examId === 'agri') {
        const [bannerRes, actRes, progRes, planRes] = await Promise.all([
          apiFetch(`/api/student/banners?exam=${examId}`, { token }).catch(() => null),
          apiFetch(`/api/student/activities?exam=${examId}`, { token }).catch(() => null),
          apiFetch('/api/student/aggregated-progress?fresh=true', { token, noCache: true }).catch(() => null),
          apiFetch('/api/student/premium/plans', { token }).catch(() => null),
        ]);

        const nextActivities = Array.isArray(actRes?.activities) ? actRes.activities : [];
        let nextProgress = examProgress;
        if (Array.isArray(progRes?.exams)) {
          const foundProg = progRes.exams.find((e) => String(e.exam).toLowerCase() === examId);
          if (foundProg) {
            nextProgress = {
              progressPercent: Number(foundProg.progressPercent || 0),
              testsAttended: Number(foundProg.testsAttended || 0),
              avgAccuracy: Number(foundProg.avgAccuracy || 0),
            };
          }
        }
        const currentBanners =
          Array.isArray(bannerRes?.banners) && bannerRes.banners.length > 0 ? bannerRes.banners : banners;

        const newPlans = Array.isArray(planRes?.plans) ? planRes.plans : [];
        const newSubscribed = Boolean(planRes?.hasActivePlan);
        const subDisabled = Boolean(planRes?.subscriptionDisabled);
        const activeCode = planRes?.activePlanCode || null;
        const activeCodes = Array.isArray(planRes?.activePlanCodes)
          ? planRes.activePlanCodes
          : activeCode
            ? [activeCode]
            : [];

        setActivities(nextActivities);
        setExamProgress(nextProgress);
        setBanners(currentBanners);
        setPlans(newPlans);
        setActivePlanCodes(activeCodes);
        setIsSubscribed(newSubscribed);
        setSubscriptionDisabled(subDisabled);
        setActivePlanCode(activeCode);

        EXAM_CLIENT_CACHE.set(examId, {
          banners: currentBanners,
          activities: nextActivities,
          examProgress: nextProgress,
          plans: newPlans,
          activePlanCodes: activeCodes,
          isSubscribed: newSubscribed,
          subscriptionDisabled: subDisabled,
          activePlanCode: activeCode,
          materials: [],
          pyqs: [],
          tests: [],
        });
      } else {
        // PUC / KCET / NEET: fetch banners, activities, progress, materials, PYQs, tests, plans (+ model papers for PUC) all in parallel
        const [bannerRes, actRes, progRes, matRes, pyqRes, testRes, planRes, modelRes] = await Promise.all([
          apiFetch(`/api/student/banners?exam=${examId}`, { token }).catch(() => null),
          apiFetch(`/api/student/activities?exam=${examId}`, { token }).catch(() => null),
          apiFetch('/api/student/aggregated-progress?fresh=true', { token, noCache: true }).catch(() => null),
          apiFetch(`/api/student/exam/materials?exam=${examId}`, { token }).catch(() => null),
          apiFetch(`/api/student/exam/pyqs?exam=${examId}`, { token }).catch(() => null),
          apiFetch(`/api/student/exam/tests?exam=${examId}`, { token, noCache: true }).catch(() => null),
          apiFetch(`/api/student/exam/plans?exam=${examId}`, { token }).catch(() => null),
          examId === 'puc'
            ? apiFetch('/api/student/exam/model-papers?exam=puc', { token }).catch(() => null)
            : Promise.resolve(null),
        ]);

        const nextActivities = Array.isArray(actRes?.activities) ? actRes.activities : [];
        let nextProgress = examProgress;
        if (Array.isArray(progRes?.exams)) {
          const foundProg = progRes.exams.find((e) => String(e.exam).toLowerCase() === examId);
          if (foundProg) {
            nextProgress = {
              progressPercent: Number(foundProg.progressPercent || 0),
              testsAttended: Number(foundProg.testsAttended || 0),
              avgAccuracy: Number(foundProg.avgAccuracy || 0),
            };
          }
        }
        const currentBanners =
          Array.isArray(bannerRes?.banners) && bannerRes.banners.length > 0 ? bannerRes.banners : banners;

        const newMaterials = Array.isArray(matRes?.materials) ? matRes.materials : [];
        const newModelPapers = Array.isArray(modelRes?.modelPapers) ? modelRes.modelPapers : [];
        const newPyqs = Array.isArray(pyqRes?.pyqs) ? pyqRes.pyqs : [];
        const newTests = Array.isArray(testRes?.tests) ? testRes.tests : [];
        const newPlans = Array.isArray(planRes?.plans) ? planRes.plans : [];
        const newSubscribed = Boolean(planRes?.hasActivePlan || matRes?.isSubscribed);
        const subDisabled = Boolean(planRes?.subscriptionDisabled);
        const activeCode = planRes?.activePlanCode || null;
        const activeCodes = Array.isArray(planRes?.activePlanCodes)
          ? planRes.activePlanCodes
          : activeCode
            ? [activeCode]
            : [];

        setActivities(nextActivities);
        setExamProgress(nextProgress);
        setBanners(currentBanners);
        setMaterials(newMaterials);
        setModelPapers(newModelPapers);
        setPyqs(newPyqs);
        setTests(newTests);
        setPlans(newPlans);
        setActivePlanCodes(activeCodes);
        setIsSubscribed(newSubscribed);
        setSubscriptionDisabled(subDisabled);
        setActivePlanCode(activeCode);

        EXAM_CLIENT_CACHE.set(examId, {
          banners: currentBanners,
          activities: nextActivities,
          examProgress: nextProgress,
          plans: newPlans,
          activePlanCodes: activeCodes,
          isSubscribed: newSubscribed,
          subscriptionDisabled: subDisabled,
          activePlanCode: activeCode,
          materials: newMaterials,
          modelPapers: newModelPapers,
          pyqs: newPyqs,
          tests: newTests,
        });
      }
    } catch (err) {
      setError(err?.message || 'Failed to load exam data');
    } finally {
      setLoading(false);
      setFetchingContent(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadExamData(!cachedData);
  }, [examId]);

  const onRefresh = () => {
    setRefreshing(true);
    loadExamData(false);
  };

  const handleBack = () => {
    if (['content', 'plans', 'activity', 'subjects'].includes(view)) {
      setView('modules');
    } else {
      router.back();
    }
  };

  // Select Module Action (go straight to content with inline Subject Filter Row)
  const handleSelectModule = (mod) => {
    if (mod === 'videos') {
      return router.push(`/student/videos?exam=${examId}`);
    }
    if (examId === 'agri') {
      if (mod === 'materials') return router.push('/student/materials?exam=agri');
      if (mod === 'tests') return router.push('/student/tests?exam=agri');
      if (mod === 'pyqs') return router.push('/student/pyqs?exam=agri');
      if (mod === 'plans') return router.push('/student/premium');
    }

    if (mod === 'plans') {
      setSelectedModule('plans');
      setView('plans');
    } else {
      setSelectedModule(mod);
      if (mod === 'pyqs') setSelectedPyqYear(null);
      if (mod === 'model-papers') setSelectedModelYear(null);
      const firstSubj = config.subjects?.[0]?.name || 'Physics';
      setSelectedSubject(mod === 'materials' ? firstSubj : 'All');
      setView('content');
    }
  };

  // Select Subject Action
  const handleSelectSubject = (subjName) => {
    setSelectedSubject(subjName);
    setView('content');
  };

  const isItemLocked = (item) => {
    if (!item) return false;
    if (item.isFree === true || item.is_free === true) return false;
    return Boolean(item.locked);
  };

  // View PDF
  const handleOpenPdf = async (item) => {
    if (isItemLocked(item)) {
      if (subscriptionDisabled) {
        Alert.alert('Notice', 'This content is currently locked.');
        return;
      }
      Alert.alert(
        '🔒 Premium Content',
        'This material is exclusive to premium members. Upgrade your plan to unlock full access.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Unlock Now 💳', onPress: () => setView('plans') },
        ]
      );
      return;
    }

    let rawUrl = item.pdfUrl || item.pdf_url;
    if (!rawUrl) {
      Alert.alert('Notice', 'Document link is not available yet.');
      return;
    }

    // Convert GridFS reference to the streaming endpoint if needed
    if (rawUrl.startsWith('gridfs:') || (!rawUrl.startsWith('http') && !rawUrl.startsWith('/'))) {
      rawUrl = `/api/student/materials/${item.id}/file`;
    }

    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${API_BASE_URL}${rawUrl}`;
    const tokenParam = token ? (fullUrl.includes('?') ? `&token=${encodeURIComponent(token)}` : `?token=${encodeURIComponent(token)}`) : '';
    const authenticatedUrl = `${fullUrl}${tokenParam}`;

    try {
      await WebBrowser.openBrowserAsync(authenticatedUrl);
    } catch (_) {
      Alert.alert('Error', 'Unable to preview PDF document.');
    }
  };

  // Listen for payment return redirect params
  useEffect(() => {
    if (params.payment === 'success' || params.success) {
      const syncPaymentAndRefresh = async (notify = false) => {
        try {
          await apiFetch('/api/student/premium/payment-status', { token });
        } catch (_) { }
        EXAM_CLIENT_CACHE.delete(examId);
        clearApiCache();
        await loadExamData(false);
      };

      syncPaymentAndRefresh(true);
      setTimeout(() => syncPaymentAndRefresh(false), 1000);
      setTimeout(() => syncPaymentAndRefresh(false), 2500);

      setJustActivated(true);
      setView('modules');
      Alert.alert(
        'Study Material Plan Activated! 🎉',
        `Congratulations! Your ${config.name} study materials, mock tests, and previous year question papers are now fully unlocked!`,
        [{ text: 'Start Learning ➔', onPress: () => setView('modules') }]
      );
    }
  }, [params.payment, params.success]);

  // Auto-refresh access when app returns to foreground from UPI / payment apps
  useEffect(() => {
    const sub = AppState.addEventListener('change', async (nextState) => {
      if (nextState === 'active') {
        try {
          await apiFetch('/api/student/premium/payment-status', { token });
        } catch (_) { }
        EXAM_CLIENT_CACHE.delete(examId);
        clearApiCache();
        loadExamData(false);
      }
    });
    return () => sub.remove();
  }, [examId, token]);

  const [choiceTarget, setChoiceTarget] = useState(null);

  // Subscribe / Payment via Razorpay (matching Agri Practical flow)
  const launchRazorpaySubscribe = async (plan, couponCode = '', externalTransactionToken = '') => {
    try {
      setPayingPlanId(plan.id);
      const res = await apiFetch('/api/student/premium/create-order', {
        token,
        method: 'POST',
        body: { planId: plan.id, planCode: plan.code, exam: examId, couponCode: couponCode || undefined },
      });

      if (res?.alreadyActive) {
        Alert.alert('Notice', 'This plan is already active on your account.');
        await loadExamData();
        return;
      }

      if (res?.free) {
        setJustActivated(true);
        Alert.alert('Success', 'Plan activated successfully!');
        await loadExamData();
        return;
      }

      if (!res?.orderId) {
        throw new Error(res?.message || 'Could not initiate checkout');
      }

      if (externalTransactionToken) {
        apiFetch('/api/student/google-play/report-alternative', {
          token,
          method: 'POST',
          body: { orderId: res.orderId, externalTransactionToken },
        }).catch(() => { });
      }

      const isWeb = Platform.OS === 'web';
      let appRedirectUrl = `mymobileapp://student/exam/${examId}`;
      if (isWeb && typeof window !== 'undefined') {
        const tokenParam = token ? `&token=${encodeURIComponent(token)}` : '';
        appRedirectUrl = `${window.location.origin}/student/exam/${examId}?payment=success${tokenParam}`;
      }

      const checkoutBase = API_BASE_URL || 'https://kcet-agri-practical.onrender.com';
      const checkoutUrl = `${checkoutBase}/api/student/premium/checkout?orderId=${encodeURIComponent(res.orderId)}&amount=${res.amountPaise || 0}&name=${encodeURIComponent(res.user?.name || user?.name || '')}&email=${encodeURIComponent(res.user?.email || user?.email || '')}&planId=${encodeURIComponent(plan.code || '')}&redirect_url=${encodeURIComponent(appRedirectUrl)}`;

      if (isWeb && typeof window !== 'undefined') {
        window.location.href = checkoutUrl;
        return;
      }

      try {
        await WebBrowser.openAuthSessionAsync(checkoutUrl, appRedirectUrl);
      } catch (_) {
        await WebBrowser.openBrowserAsync(checkoutUrl);
      }

      // Automatically verify and refresh status after browser session
      setTimeout(async () => {
        try {
          await apiFetch('/api/student/premium/payment-status', { token });
        } catch (_) { }
        EXAM_CLIENT_CACHE.delete(examId);
        clearApiCache();
        loadExamData(true);
      }, 1500);

      setTimeout(async () => {
        try {
          await apiFetch('/api/student/premium/payment-status', { token });
        } catch (_) { }
        EXAM_CLIENT_CACHE.delete(examId);
        clearApiCache();
        loadExamData(false);
      }, 4000);
    } catch (err) {
      Alert.alert('Payment Error', err?.message || 'Could not launch payment gateway.');
    } finally {
      setPayingPlanId(null);
    }
  };

  const currentBanner = banners[activeBannerIdx] || banners[0] || {
    title: `Master ${config.name}`,
    highlight_text: config.tagline,
    subtitle: config.fullName,
    button_text: 'Explore Content >',
    bg_gradient_start: config.gradient[0],
    bg_gradient_end: config.gradient[1],
  };

  const handleSubscribe = async (plan, couponCode = '') => {
    if (Platform.OS === 'android') {
      setChoiceTarget({ plan, couponCode });
      return;
    }
    await launchRazorpaySubscribe(plan, couponCode);
  };

  const handleChooseGooglePlay = async () => {
    const target = choiceTarget;
    if (!target) return;
    setChoiceTarget(null);
    try {
      setPayingPlanId(target.plan.id);
      const gpRes = await startGooglePlayUserChoicePurchase({
        plan: target.plan,
        exam: examId,
        token,
        couponCode: target.couponCode || '',
        onAlternativeSelected: (extToken) => {
          launchRazorpaySubscribe(target.plan, target.couponCode, extToken);
        },
      });
      if (gpRes?.verified) {
        setJustActivated(true);
        Alert.alert('Success', 'Plan activated via Google Play!');
        EXAM_CLIENT_CACHE.delete(examId);
        clearApiCache();
        await loadExamData(true);
      }
    } catch (e) {
      Alert.alert('Google Play Billing', e?.message || 'Unable to complete Google Play purchase');
    } finally {
      setPayingPlanId(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      {/* ─── Top Bar with Back Button, Exam Title & Quick Profile ──────────────── */}
      <View style={styles.topBar}>
        <TouchableOpacity style={styles.backButton} onPress={handleBack} activeOpacity={0.7}>
          <Text style={styles.backButtonIcon}>←</Text>
          <Text style={styles.backButtonText}>
            {view === 'content' || view === 'plans' || view === 'activity' ? `${config.name} Exam` : 'Back'}
          </Text>
        </TouchableOpacity>

        <Text style={{ fontSize: 17, fontWeight: '900', color: '#0f172a' }}>{config.name} Exam</Text>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <TouchableOpacity
            onPress={() => router.push('/student/admin-notifications')}
            style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: '#f1f5f9', alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ fontSize: 15 }}>🔔</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => router.push('/student/profile')}
            style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: config.themeColor, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: '#fff', fontWeight: '900', fontSize: 14 }}>
              {(user?.name?.trim()?.[0] || 'S').toUpperCase()}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[config.themeColor]} />}
      >
        {loading ? (
          <View style={{ paddingVertical: 110, alignItems: 'center', justifyContent: 'center', gap: 18 }}>
            <ActivityIndicator
              size="large"
              color={config.themeColor}
              style={{ transform: [{ scale: 1.7 }] }}
            />
            <Text style={{ fontSize: 16, fontWeight: '800', color: '#0f172a', marginTop: 10 }}>
              Loading {config.name} Dashboard...
            </Text>
            <Text style={{ fontSize: 13, color: '#64748b', fontWeight: '500' }}>
              Preparing banners, packages, progress &amp; study materials
            </Text>
          </View>
        ) : (
          <>
            {/* Error Notification */}
            {!!error && (
              <View style={styles.errorBanner}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            )}

            {/* ─── LEVEL 1: MODULES SELECTION PAGE ─────────────────────────────────── */}
            {view === 'modules' && (
              <View style={styles.pageSection}>
                {/* 1. Exam Top Banner Slider (Smooth left-to-right sliding animation) */}
                <View style={{ marginBottom: 4 }}>
                  <FlatList
                    ref={bannerFlatListRef}
                    data={banners}
                    horizontal
                    pagingEnabled={false}
                    snapToInterval={BANNER_CARD_WIDTH + 12}
                    decelerationRate="fast"
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 12 }}
                    keyExtractor={(item, index) => String(item.id || index)}
                    onMomentumScrollEnd={(e) => {
                      const offsetX = e.nativeEvent.contentOffset.x;
                      const index = Math.round(offsetX / (BANNER_CARD_WIDTH + 12));
                      setActiveBannerIdx(index);
                    }}
                    renderItem={({ item }) => (
                      <LinearGradient
                        colors={[item.bg_gradient_start || config.gradient[0], item.bg_gradient_end || config.gradient[1]]}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                        style={[styles.bannerCard, { width: BANNER_CARD_WIDTH }]}
                      >
                        <View style={styles.bannerLeft}>
                          <View style={styles.bannerPill}>
                            <Text style={styles.bannerPillText}>{config.name} PREPARATION</Text>
                          </View>
                          <Text style={styles.bannerHeading}>
                            {item.title}{'\n'}
                            {!!item.highlight_text && (
                              <Text style={styles.bannerHeadingHighlight}>{item.highlight_text}</Text>
                            )}
                          </Text>
                          <Text style={styles.bannerSubText}>{item.subtitle || config.fullName}</Text>
                          {!!item.action_route && (
                            <TouchableOpacity
                              style={{
                                marginTop: 8,
                                alignSelf: 'flex-start',
                                backgroundColor: 'rgba(255,255,255,0.2)',
                                paddingHorizontal: 12,
                                paddingVertical: 6,
                                borderRadius: 999,
                              }}
                              onPress={() => router.push(item.action_route)}
                              activeOpacity={0.85}
                            >
                              <Text style={{ color: '#fff', fontSize: 12, fontWeight: '800' }}>
                                {item.button_text || 'Explore Now >'}
                              </Text>
                            </TouchableOpacity>
                          )}
                        </View>
                        <View style={styles.bannerRightIcon}>
                          <Text style={styles.bannerEmoji}>{config.icon}</Text>
                        </View>
                      </LinearGradient>
                    )}
                  />

                  {/* Banner Dots */}
                  {banners.length > 1 && (
                    <View style={styles.carouselDotsRow}>
                      {banners.map((_, idx) => (
                        <TouchableOpacity
                          key={idx}
                          onPress={() => {
                            setActiveBannerIdx(idx);
                            bannerFlatListRef.current?.scrollToOffset({
                              offset: idx * (BANNER_CARD_WIDTH + 12),
                              animated: true,
                            });
                          }}
                          style={[styles.dot, idx === activeBannerIdx && styles.dotActive]}
                        />
                      ))}
                    </View>
                  )}
                </View>

                {/* Recommended Packages (2-per-row matching reference UI, hidden if none created) */}
                {activities.length > 0 && (
                  <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Text style={styles.sectionHeading}>👑 Recommended Packages</Text>
                    </View>

                    <View style={styles.modulesTwoColGrid}>
                      {activities.map((act, idx) => {
                        const isSecond = idx % 2 === 1;
                        const cardBg = isSecond ? '#f0fdf4' : '#eff6ff';
                        const cardBorder = isSecond ? '#bbf7d0' : '#bfdbfe';
                        const badgeBg = act.access_type === 'free' ? '#10b981' : isSecond ? '#10b981' : '#f59e0b';
                        const badgeLabel = act.access_type === 'free' ? '★ Free' : isSecond ? '★ Best Value' : '★ Most Popular';
                        const btnBg = isSecond ? '#dcfce7' : '#dbeafe';

                        return (
                          <TouchableOpacity
                            key={act.id}
                            style={[styles.pkgGridCard, { backgroundColor: cardBg, borderColor: cardBorder }]}
                            onPress={() => {
                              setSelectedActivity(act);
                              setView('activity');
                            }}
                            activeOpacity={0.85}
                          >
                            <View style={[styles.pkgTopPill, { backgroundColor: badgeBg }]}>
                              <Text style={styles.pkgTopPillText}>{badgeLabel}</Text>
                            </View>

                            <View style={styles.pkgIconTitleRow}>
                              <Text style={{ fontSize: 28 }}>{isSecond ? '✅' : '🎯'}</Text>
                              <Text style={styles.pkgTitle} numberOfLines={2}>{act.title}</Text>
                            </View>

                            <Text style={styles.pkgSub} numberOfLines={2}>
                              {act.subtitle || `${Array.isArray(act.items) ? act.items.length : 0} curated items included`}
                            </Text>

                            <View style={[styles.pkgExploreBtn, { backgroundColor: btnBg }]}>
                              <Text style={styles.pkgExploreText}>Explore Package →</Text>
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  </View>
                )}

                {/* Quick Access Section (matching reference UI) */}
                <View style={styles.quickAccessCard}>
                  <Text style={styles.quickAccessHeading}>📖 Quick Access</Text>
                  <View style={styles.quickAccessRow}>
                    {config.hasVideos && (
                      <TouchableOpacity style={styles.quickCircleItem} onPress={() => handleSelectModule('videos')} activeOpacity={0.8}>
                        <View style={[styles.quickCircleIcon, { backgroundColor: '#fce7f3' }]}>
                          <Text style={{ fontSize: 20 }}>🎥</Text>
                        </View>
                        <Text style={styles.quickCircleLabel}>Video{'\n'}Guidance</Text>
                      </TouchableOpacity>
                    )}

                    <TouchableOpacity style={styles.quickCircleItem} onPress={() => handleSelectModule('materials')} activeOpacity={0.8}>
                      <View style={[styles.quickCircleIcon, { backgroundColor: '#e0e7ff' }]}>
                        <Text style={{ fontSize: 20 }}>📖</Text>
                      </View>
                      <Text style={styles.quickCircleLabel}>Study{'\n'}Materials</Text>
                    </TouchableOpacity>

                    {examId === 'puc' && (
                      <TouchableOpacity style={styles.quickCircleItem} onPress={() => handleSelectModule('model-papers')} activeOpacity={0.8}>
                        <View style={[styles.quickCircleIcon, { backgroundColor: '#dcfce7' }]}>
                          <Text style={{ fontSize: 20 }}>📘</Text>
                        </View>
                        <Text style={styles.quickCircleLabel}>Model{'\n'}Papers</Text>
                      </TouchableOpacity>
                    )}

                    <TouchableOpacity style={styles.quickCircleItem} onPress={() => handleSelectModule('pyqs')} activeOpacity={0.8}>
                      <View style={[styles.quickCircleIcon, { backgroundColor: '#dbeafe' }]}>
                        <Text style={{ fontSize: 20 }}>📄</Text>
                      </View>
                      <Text style={styles.quickCircleLabel}>PYQ{'\n'}Papers</Text>
                    </TouchableOpacity>

                    <TouchableOpacity style={styles.quickCircleItem} onPress={() => handleSelectModule('tests')} activeOpacity={0.8}>
                      <View style={[styles.quickCircleIcon, { backgroundColor: '#ede9fe' }]}>
                        <Text style={{ fontSize: 20 }}>📝</Text>
                      </View>
                      <Text style={styles.quickCircleLabel}>Mock{'\n'}Test</Text>
                    </TouchableOpacity>

                    {!subscriptionDisabled && (
                      <TouchableOpacity style={styles.quickCircleItem} onPress={() => handleSelectModule('plans')} activeOpacity={0.8}>
                        <View style={[styles.quickCircleIcon, { backgroundColor: '#fef3c7' }]}>
                          <Text style={{ fontSize: 20 }}>👑</Text>
                        </View>
                        <Text style={styles.quickCircleLabel}>Plans</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                {/* Your {config.name} Progress Card (3-column white card matching reference UI) */}
                <View style={{ gap: 10 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={styles.sectionHeading}>📊 Your {config.name} Progress</Text>
                    <TouchableOpacity onPress={() => router.push('/student/progress')}>
                      <Text style={{ fontSize: 12.5, fontWeight: '800', color: config.themeColor }}>View Details →</Text>
                    </TouchableOpacity>
                  </View>

                  <TouchableOpacity
                    activeOpacity={0.88}
                    onPress={() => router.push('/student/progress')}
                    style={styles.whiteProgressCard}
                  >
                    <View style={styles.progressCol}>
                      <View style={styles.progressRing}>
                        <Text style={styles.progressRingText}>{examProgress.progressPercent}%</Text>
                      </View>
                      <Text style={styles.progressColLabel}>Overall Progress</Text>
                    </View>

                    <View style={styles.progressDivider} />

                    <View style={styles.progressCol}>
                      <Text style={{ fontSize: 20 }}>📝</Text>
                      <Text style={styles.progressColVal}>{examProgress.testsAttended}</Text>
                      <Text style={styles.progressColLabel}>Tests Attended</Text>
                    </View>

                    <View style={styles.progressDivider} />

                    <View style={styles.progressCol}>
                      <Text style={{ fontSize: 20 }}>⭐</Text>
                      <Text style={styles.progressColVal}>{examProgress.avgAccuracy}%</Text>
                      <Text style={styles.progressColLabel}>Avg Accuracy</Text>
                    </View>
                  </TouchableOpacity>
                </View>

                {/* Bottom Progress Test CTA Banner */}
                <TouchableOpacity activeOpacity={0.88} onPress={() => handleSelectModule('tests')}>
                  <LinearGradient
                    colors={['#eef2ff', '#e0e7ff', '#dbeafe']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.takeTestBanner}
                  >
                    <Text style={{ fontSize: 30 }}>🏆</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.takeTestTitle}>Take a Progress Test</Text>
                      <Text style={styles.takeTestSub}>Know where you stand!</Text>
                    </View>
                    <View style={styles.takeTestBtn}>
                      <Text style={styles.takeTestBtnText}>Start Test →</Text>
                    </View>
                  </LinearGradient>
                </TouchableOpacity>
              </View>
            )}

            {/* ─── LEVEL 2: SUBJECT SELECTION PAGE ─────────────────────────────────── */}
            {view === 'subjects' && (
              <View style={styles.pageSection}>
                <View style={styles.sectionHeaderCol}>
                  <View style={styles.subHeaderBadge}>
                    <Text style={styles.subHeaderBadgeText}>
                      {selectedModule === 'materials'
                        ? 'STUDY MATERIALS'
                        : selectedModule === 'tests'
                          ? 'MOCK TESTS'
                          : 'PREVIOUS YEAR PAPERS'}
                    </Text>
                  </View>
                  <Text style={styles.sectionHeading}>Select Subject</Text>
                  <Text style={styles.sectionSubHeading}>
                    Choose a subject to view all {selectedModule === 'materials' ? 'notes & PDFs' : selectedModule === 'tests' ? 'practice tests' : 'solved papers'}
                  </Text>
                </View>

                <View style={styles.subjectsGrid}>
                  {config.subjects.map((subj) => (
                    <TouchableOpacity
                      key={subj.name}
                      style={[styles.subjectTile, { borderColor: subj.bg }]}
                      onPress={() => handleSelectSubject(subj.name)}
                      activeOpacity={0.8}
                    >
                      <View style={[styles.subjectIconBox, { backgroundColor: subj.bg }]}>
                        <Text style={styles.subjectIcon}>{subj.icon}</Text>
                      </View>
                      <View style={styles.subjectDetails}>
                        <Text style={styles.subjectName}>{subj.name}</Text>
                        <Text style={styles.subjectSub}>
                          {config.name} • {subj.name} syllabus
                        </Text>
                      </View>
                      <View style={[styles.selectCircle, { backgroundColor: subj.color }]}>
                        <Text style={styles.selectCircleArrow}>➔</Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}

            {/* ─── LEVEL 3: INLINE SUBJECT FILTER + CONTENT PAGE ─────────────────── */}
            {view === 'content' && (() => {
              const isAll = !selectedSubject || selectedSubject === 'All';
              const displayedMaterials = materials.filter(
                (item) => isAll || !item.subject || item.subject.toLowerCase() === selectedSubject.toLowerCase()
              );
              const displayedTests = tests.filter((test) => {
                if (String(test.testMode || '').toLowerCase() === 'live_proctored' && test.endTime) {
                  const endMs = new Date(test.endTime).getTime();
                  if (Number.isFinite(endMs) && nowMs > endMs) return false;
                }
                return isAll || !test.subject || test.subject.toLowerCase() === selectedSubject.toLowerCase();
              });
              const displayedPyqs = pyqs.filter(
                (pyq) => isAll || !pyq.subject || pyq.subject.toLowerCase() === selectedSubject.toLowerCase()
              );

              return (
                <View style={styles.pageSection}>
                  <View style={styles.contentHeaderBox}>
                    <View style={styles.contentBreadcrumbRow}>
                      <Text style={styles.breadcrumbExam}>{config.name}</Text>
                      <Text style={styles.breadcrumbSlash}>/</Text>
                      <Text style={styles.breadcrumbModule}>
                        {selectedModule === 'materials'
                          ? 'Study Materials'
                          : selectedModule === 'model-papers'
                            ? 'Model Question Papers'
                            : selectedModule === 'tests'
                              ? 'Mock Tests'
                              : 'PYQs'}
                      </Text>
                    </View>

                    {/* Top Row Inline Subject Filter Pills */}
                    {config.subjects.length > 0 &&
                      !(selectedModule === 'pyqs' && !selectedPyqYear) &&
                      !(selectedModule === 'model-papers' && !selectedModelYear) && (
                        <ScrollView
                          horizontal
                          showsHorizontalScrollIndicator={false}
                          contentContainerStyle={{ gap: 8, paddingVertical: 4 }}
                        >
                          {(selectedModule === 'materials'
                            ? config.subjects
                            : [{ name: 'All', icon: '✨' }, ...config.subjects]
                          ).map((subj) => {
                            const effectiveSubj =
                              selectedModule === 'materials' && (!selectedSubject || selectedSubject === 'All')
                                ? config.subjects[0]?.name
                                : selectedSubject;
                            const active = effectiveSubj === subj.name;
                            return (
                              <TouchableOpacity
                                key={subj.name}
                                onPress={() => setSelectedSubject(subj.name)}
                                activeOpacity={0.8}
                                style={{
                                  flexDirection: 'row',
                                  alignItems: 'center',
                                  gap: 5,
                                  paddingHorizontal: 14,
                                  paddingVertical: 8,
                                  borderRadius: 20,
                                  backgroundColor: active ? config.themeColor : '#ffffff',
                                  borderWidth: 1,
                                  borderColor: active ? config.themeColor : '#e2e8f0',
                                }}
                              >
                                <Text style={{ fontSize: 13 }}>{subj.icon}</Text>
                                <Text style={{ fontSize: 13, fontWeight: '800', color: active ? '#ffffff' : '#334155' }}>
                                  {subj.name}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </ScrollView>
                      )}

                    {/* 1st PUC / 2nd PUC Toggle for KCET & NEET Study Materials */}
                    {selectedModule === 'materials' && (examId === 'kcet' || examId === 'neet') && (
                      <View style={styles.pucYearToggleRow}>
                        {[
                          { key: '1st_puc', label: '1st PUC' },
                          { key: '2nd_puc', label: '2nd PUC' },
                        ].map((yr) => {
                          const active = selectedPucYear === yr.key;
                          return (
                            <TouchableOpacity
                              key={yr.key}
                              style={[
                                styles.pucYearBtn,
                                active && { backgroundColor: config.themeColor, borderColor: config.themeColor },
                              ]}
                              onPress={() => setSelectedPucYear(yr.key)}
                              activeOpacity={0.85}
                            >
                              <Text style={[styles.pucYearBtnText, active && { color: '#ffffff' }]}>
                                {yr.label}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}

                  </View>

                  {/* 1b. Model Question Papers Module (PUC ONLY) */}
                  {selectedModule === 'model-papers' && examId === 'puc' && (() => {
                    const effectiveSubj = selectedSubject || 'All';
                    const isSubjAll = effectiveSubj === 'All';
                    const years = [...new Set(modelPapers.map((p) => String(p.year || '')).filter(Boolean))].sort(
                      (a, b) => Number(b) - Number(a)
                    );

                    if (!selectedModelYear) {
                      return (
                        <View style={styles.itemsList}>
                          {fetchingContent && modelPapers.length === 0 ? (
                            <View style={styles.emptyCard}>
                              <ActivityIndicator size="large" color={config.themeColor} />
                              <Text style={[styles.emptyTitle, { marginTop: 12 }]}>Loading Model Question Papers...</Text>
                            </View>
                          ) : years.length === 0 ? (
                            <View style={styles.emptyCard}>
                              <Text style={styles.emptyIcon}>📘</Text>
                              <Text style={styles.emptyTitle}>No Model Question Papers Yet</Text>
                              <Text style={styles.emptySub}>PUC model question papers will appear here once added by the admin.</Text>
                            </View>
                          ) : (
                            <View style={{ gap: 10 }}>
                              <Text style={{ fontSize: 13, fontWeight: '800', color: '#475569', marginBottom: 2 }}>
                                Select Year to View Model Question Papers
                              </Text>
                              {years.map((yr) => {
                                const count = modelPapers.filter((p) => String(p.year) === yr).length;
                                return (
                                  <TouchableOpacity
                                    key={yr}
                                    style={styles.chapterAccordionCard}
                                    onPress={() => {
                                      setSelectedModelYear(yr);
                                      setSelectedSubject('All');
                                    }}
                                    activeOpacity={0.85}
                                  >
                                    <View style={styles.chapterAccordionHeader}>
                                      <View style={[styles.chapterNumBadge, { backgroundColor: '#dcfce7' }]}>
                                        <Text style={{ fontSize: 16 }}>📘</Text>
                                      </View>
                                      <View style={styles.chapterTitleCol}>
                                        <Text style={styles.chapterTitleText}>{yr} Model Question Papers</Text>
                                        <Text style={styles.chapterCountSub}>
                                          {count} {count === 1 ? 'paper' : 'papers'} available
                                        </Text>
                                      </View>
                                      <View style={styles.chapterChevronPill}>
                                        <Text style={styles.chapterChevronText}>➔</Text>
                                      </View>
                                    </View>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          )}
                        </View>
                      );
                    }

                    const yearSubjectPapers = modelPapers.filter(
                      (p) =>
                        String(p.year) === String(selectedModelYear) &&
                        (isSubjAll || !p.subject || p.subject.toLowerCase() === effectiveSubj.toLowerCase())
                    );

                    return (
                      <View style={styles.itemsList}>
                        <TouchableOpacity
                          onPress={() => setSelectedModelYear(null)}
                          style={{
                            alignSelf: 'flex-start',
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            borderRadius: 10,
                            backgroundColor: '#f1f5f9',
                            borderWidth: 1,
                            borderColor: '#cbd5e1',
                            marginBottom: 4,
                          }}
                        >
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>
                            ← All Years ({selectedModelYear})
                          </Text>
                        </TouchableOpacity>
                        {yearSubjectPapers.length === 0 ? (
                          <View style={styles.emptyCard}>
                            <Text style={styles.emptyIcon}>📘</Text>
                            <Text style={styles.emptyTitle}>No Papers Found</Text>
                            <Text style={styles.emptySub}>
                              No {selectedModelYear} model question papers found for {effectiveSubj}.
                            </Text>
                          </View>
                        ) : (
                          yearSubjectPapers.map((mp) => {
                            const locked = isItemLocked(mp);
                            return (
                              <View key={mp.id} style={styles.contentCard}>
                                <View style={styles.contentCardTop}>
                                  <View style={[styles.contentTypeIconBox, { backgroundColor: '#dcfce7' }]}>
                                    <Text style={{ fontSize: 20 }}>📘</Text>
                                  </View>
                                  <View style={styles.contentCardTitleCol}>
                                    <Text style={styles.contentCardTitle}>{mp.title}</Text>
                                    <Text style={styles.contentCardMeta}>
                                      Year: {mp.year} • {effectiveSubj}
                                    </Text>
                                  </View>
                                  <View
                                    style={[
                                      styles.itemStatusBadge,
                                      locked ? styles.statusBadgeLocked : styles.statusBadgeFree,
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.itemStatusBadgeText,
                                        locked ? styles.statusTextLocked : styles.statusTextFree,
                                      ]}
                                    >
                                      {locked ? '🔒 Locked' : mp.isFree ? 'Free' : '✓ Unlocked'}
                                    </Text>
                                  </View>
                                </View>
                                {locked ? (
                                  !subscriptionDisabled ? (
                                    <TouchableOpacity
                                      style={styles.unlockItemBtn}
                                      onPress={() => setView('plans')}
                                      activeOpacity={0.85}
                                    >
                                      <Text style={styles.unlockItemBtnText}>🔒 Click to Unlock Paper 💳</Text>
                                    </TouchableOpacity>
                                  ) : null
                                ) : (
                                  <TouchableOpacity
                                    style={styles.viewPdfBtn}
                                    onPress={() => handleOpenPdf(mp)}
                                    activeOpacity={0.85}
                                  >
                                    <Text style={styles.viewPdfBtnText}>View Model Paper 📄</Text>
                                  </TouchableOpacity>
                                )}
                              </View>
                            );
                          })
                        )}
                      </View>
                    );
                  })()}

                  {/* 1. If Materials Module */}
                  {selectedModule === 'materials' && (() => {
                    const effectiveSubject =
                      !selectedSubject || selectedSubject === 'All'
                        ? config.subjects?.[0]?.name || 'Physics'
                        : selectedSubject;
                    const subjectMaterials = materials.filter(
                      (item) => !item.subject || item.subject.toLowerCase() === effectiveSubject.toLowerCase()
                    );
                    const predefinedChapters = getChaptersForExamSubject(
                      examId,
                      effectiveSubject,
                      selectedPucYear
                    );
                    const hasChapters =
                      (examId === 'puc' || examId === 'kcet' || examId === 'neet') &&
                      predefinedChapters.length > 0;

                    const renderMaterialCard = (item) => {
                      const locked = isItemLocked(item);
                      return (
                        <View key={item.id} style={styles.contentCard}>
                          {item.thumbnailUrl ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                              <TouchableOpacity
                                activeOpacity={0.85}
                                onPress={() => {
                                  if (!locked) handleOpenPdf(item);
                                  else if (!subscriptionDisabled) setView('plans');
                                }}
                              >
                                <Image
                                  source={{
                                    uri:
                                      String(item.thumbnailUrl).startsWith('http') || String(item.thumbnailUrl).startsWith('data:')
                                        ? item.thumbnailUrl
                                        : `${API_BASE_URL}${String(item.thumbnailUrl).startsWith('/') ? '' : '/'}${item.thumbnailUrl}`,
                                  }}
                                  style={{
                                    width: 82,
                                    height: 112,
                                    borderRadius: 10,
                                    backgroundColor: '#f8fafc',
                                  }}
                                  resizeMode="contain"
                                />
                              </TouchableOpacity>
                              <View style={{ flex: 1, gap: 6 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6 }}>
                                  <TouchableOpacity
                                    style={styles.contentCardTitleCol}
                                    activeOpacity={0.75}
                                    onPress={() => {
                                      if (!locked) handleOpenPdf(item);
                                      else if (!subscriptionDisabled) setView('plans');
                                    }}
                                  >
                                    <Text style={styles.contentCardTitle}>{item.title}</Text>
                                    <Text style={styles.contentCardMeta}>
                                      {item.subject ? item.subject.toUpperCase() : effectiveSubject} • {item.type?.toUpperCase() || 'PDF'}
                                    </Text>
                                  </TouchableOpacity>
                                  <View
                                    style={[
                                      styles.itemStatusBadge,
                                      locked ? styles.statusBadgeLocked : styles.statusBadgeFree,
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.itemStatusBadgeText,
                                        locked ? styles.statusTextLocked : styles.statusTextFree,
                                      ]}
                                    >
                                      {locked ? '🔒 Locked' : (item.isFree || String(item.accessType || '').toLowerCase() === 'free') ? 'Free' : '✓ Unlocked'}
                                    </Text>
                                  </View>
                                </View>
                                {locked ? (
                                  !subscriptionDisabled ? (
                                    <TouchableOpacity
                                      style={styles.unlockItemBtn}
                                      onPress={() => setView('plans')}
                                      activeOpacity={0.85}
                                    >
                                      <Text style={styles.unlockItemBtnText}>🔒 Unlock with Plan 💳</Text>
                                    </TouchableOpacity>
                                  ) : null
                                ) : (
                                  <TouchableOpacity
                                    style={styles.viewPdfBtn}
                                    onPress={() => handleOpenPdf(item)}
                                    activeOpacity={0.85}
                                  >
                                    <Text style={styles.viewPdfBtnText}>View / Download PDF 📄</Text>
                                  </TouchableOpacity>
                                )}
                              </View>
                            </View>
                          ) : (
                            <>
                              <View style={styles.contentCardTop}>
                                <View style={styles.contentTypeIconBox}>
                                  <Text style={{ fontSize: 20 }}>📄</Text>
                                </View>
                                <TouchableOpacity
                                  style={styles.contentCardTitleCol}
                                  activeOpacity={0.75}
                                  onPress={() => !locked && handleOpenPdf(item)}
                                >
                                  <Text style={styles.contentCardTitle}>{item.title}</Text>
                                  <Text style={styles.contentCardMeta}>
                                    {item.subject ? item.subject.toUpperCase() : effectiveSubject} • {item.type?.toUpperCase() || 'PDF'}
                                  </Text>
                                </TouchableOpacity>

                                {/* Status Badge */}
                                <View
                                  style={[
                                    styles.itemStatusBadge,
                                    locked ? styles.statusBadgeLocked : styles.statusBadgeFree,
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.itemStatusBadgeText,
                                      locked ? styles.statusTextLocked : styles.statusTextFree,
                                    ]}
                                  >
                                    {locked ? '🔒 Locked' : (item.isFree || String(item.accessType || '').toLowerCase() === 'free') ? 'Free' : '✓ Unlocked'}
                                  </Text>
                                </View>
                              </View>

                              {!!item.description && (
                                <Text style={styles.contentCardDesc}>{item.description}</Text>
                              )}

                              {/* Action Button */}
                              {locked ? (
                                !subscriptionDisabled ? (
                                  <TouchableOpacity
                                    style={styles.unlockItemBtn}
                                    onPress={() => setView('plans')}
                                    activeOpacity={0.85}
                                  >
                                    <Text style={styles.unlockItemBtnText}>🔒 Click to Unlock with Plan 💳</Text>
                                  </TouchableOpacity>
                                ) : null
                              ) : (
                                <TouchableOpacity
                                  style={styles.viewPdfBtn}
                                  onPress={() => handleOpenPdf(item)}
                                  activeOpacity={0.85}
                                >
                                  <Text style={styles.viewPdfBtnText}>View / Download PDF 📄</Text>
                                </TouchableOpacity>
                              )}
                            </>
                          )}
                        </View>
                      );
                    };

                    if (fetchingContent && subjectMaterials.length === 0 && !hasChapters) {
                      return (
                        <View style={styles.itemsList}>
                          <View style={styles.emptyCard}>
                            <ActivityIndicator size="large" color={config.themeColor} />
                            <Text style={[styles.emptyTitle, { marginTop: 12 }]}>Loading Study Materials...</Text>
                            <Text style={styles.emptySub}>Fetching {config.name} notes &amp; PDFs</Text>
                          </View>
                        </View>
                      );
                    }

                    if (hasChapters) {
                      const universalMaterials = subjectMaterials.filter(
                        (m) => !m.chapter || !String(m.chapter).trim()
                      );
                      const universalKey = `${examId}:${selectedPucYear}:${effectiveSubject}:__universal__`;
                      const universalExpanded = expandedChapters[universalKey] ?? true;

                      return (
                        <View style={styles.itemsList}>
                          {predefinedChapters.map((chapterName, idx) => {
                            const chapterKey = `${examId}:${selectedPucYear}:${effectiveSubject}:${chapterName}`;
                            const isExpanded = !!expandedChapters[chapterKey];
                            const chapterItems = subjectMaterials.filter((m) => {
                              if (!m.chapter) return false;
                              const sameChapter =
                                String(m.chapter).trim().toLowerCase() === chapterName.toLowerCase();
                              if (!sameChapter) return false;
                              if ((examId === 'kcet' || examId === 'neet') && m.pucYear) {
                                return m.pucYear === selectedPucYear;
                              }
                              return true;
                            });

                            return (
                              <View key={chapterName} style={styles.chapterAccordionCard}>
                                <TouchableOpacity
                                  style={[
                                    styles.chapterAccordionHeader,
                                    isExpanded && styles.chapterAccordionHeaderActive,
                                  ]}
                                  onPress={() => toggleChapter(chapterKey)}
                                  activeOpacity={0.8}
                                >
                                  <View
                                    style={[
                                      styles.chapterNumBadge,
                                      isExpanded && { backgroundColor: config.themeColor },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.chapterNumText,
                                        isExpanded && { color: '#ffffff' },
                                      ]}
                                    >
                                      {String(idx + 1).padStart(2, '0')}
                                    </Text>
                                  </View>

                                  <View style={styles.chapterTitleCol}>
                                    <Text style={styles.chapterTitleText}>{chapterName}</Text>
                                    <Text style={styles.chapterCountSub}>
                                      {chapterItems.length === 0
                                        ? 'No materials yet'
                                        : `${chapterItems.length} ${chapterItems.length === 1 ? 'material' : 'materials'}`}
                                    </Text>
                                  </View>

                                  <View style={styles.chapterChevronPill}>
                                    <Text style={styles.chapterChevronText}>{isExpanded ? '▲' : '▼'}</Text>
                                  </View>
                                </TouchableOpacity>

                                {isExpanded && (
                                  <View style={styles.chapterDropdownBody}>
                                    {chapterItems.length === 0 ? (
                                      <View style={styles.chapterEmptyBox}>
                                        <Text style={styles.chapterEmptyText}>
                                          No study materials uploaded for this chapter yet.
                                        </Text>
                                      </View>
                                    ) : (
                                      <View style={{ gap: 10 }}>
                                        {chapterItems.map(renderMaterialCard)}
                                      </View>
                                    )}
                                  </View>
                                )}
                              </View>
                            );
                          })}

                          {/* Universal / General Materials at the very bottom */}
                          {universalMaterials.length > 0 && (
                            <View style={[styles.chapterAccordionCard, styles.universalAccordionCard]}>
                              <TouchableOpacity
                                style={[
                                  styles.chapterAccordionHeader,
                                  universalExpanded && styles.universalAccordionHeaderActive,
                                ]}
                                onPress={() => toggleChapter(universalKey)}
                                activeOpacity={0.8}
                              >
                                <View style={[styles.chapterNumBadge, { backgroundColor: '#0f172a' }]}>
                                  <Text style={[styles.chapterNumText, { color: '#ffffff' }]}>★</Text>
                                </View>
                                <View style={styles.chapterTitleCol}>
                                  <Text style={styles.chapterTitleText}>Universal / All Chapters</Text>
                                  <Text style={styles.chapterCountSub}>
                                    {universalMaterials.length}{' '}
                                    {universalMaterials.length === 1 ? 'material' : 'materials'} • Common for all chapters
                                  </Text>
                                </View>
                                <View style={styles.chapterChevronPill}>
                                  <Text style={styles.chapterChevronText}>{universalExpanded ? '▲' : '▼'}</Text>
                                </View>
                              </TouchableOpacity>

                              {universalExpanded && (
                                <View style={styles.chapterDropdownBody}>
                                  <View style={{ gap: 10 }}>
                                    {universalMaterials.map(renderMaterialCard)}
                                  </View>
                                </View>
                              )}
                            </View>
                          )}
                        </View>
                      );
                    }

                    return (
                      <View style={styles.itemsList}>
                        {displayedMaterials.length === 0 ? (
                          <View style={styles.emptyCard}>
                            <Text style={styles.emptyIcon}>📂</Text>
                            <Text style={styles.emptyTitle}>No Materials Found</Text>
                            <Text style={styles.emptySub}>
                              Study materials for {config.name} {effectiveSubject} will appear here once added by the admin.
                            </Text>
                          </View>
                        ) : (
                          displayedMaterials.map(renderMaterialCard)
                        )}
                      </View>
                    );
                  })()}

                  {/* 2. If Mock Tests Module */}
                  {selectedModule === 'tests' && (
                    <View style={styles.itemsList}>
                      {fetchingContent && displayedTests.length === 0 ? (
                        <View style={styles.emptyCard}>
                          <ActivityIndicator size="large" color={config.themeColor} />
                          <Text style={[styles.emptyTitle, { marginTop: 12 }]}>Loading Mock Tests...</Text>
                          <Text style={styles.emptySub}>Fetching {config.name} practice tests</Text>
                        </View>
                      ) : displayedTests.length === 0 ? (
                        <View style={styles.emptyCard}>
                          <Text style={styles.emptyIcon}>📝</Text>
                          <Text style={styles.emptyTitle}>No Mock Tests Found</Text>
                          <Text style={styles.emptySub}>
                            Tests for {config.name} {selectedSubject} will appear here once published.
                          </Text>
                        </View>
                      ) : (
                        displayedTests.map((test) => {
                          const locked = isItemLocked(test);
                          return (
                            <View key={test.id} style={styles.contentCard}>
                              <View style={styles.contentCardTop}>
                                <View style={[styles.contentTypeIconBox, { backgroundColor: '#dcfce7' }]}>
                                  <Text style={{ fontSize: 20 }}>🎯</Text>
                                </View>
                                <View style={styles.contentCardTitleCol}>
                                  <Text style={styles.contentCardTitle}>{test.title}</Text>
                                  <Text style={styles.contentCardMeta}>
                                    {test.durationMinutes || 30} mins • {test.questionCount || 0} Questions • Total {test.totalMarks || 60} marks
                                  </Text>
                                </View>

                                {/* Status Badge */}
                                <View
                                  style={[
                                    styles.itemStatusBadge,
                                    locked ? styles.statusBadgeLocked : styles.statusBadgeFree,
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.itemStatusBadgeText,
                                      locked ? styles.statusTextLocked : styles.statusTextFree,
                                    ]}
                                  >
                                    {locked ? '🔒 Locked' : (test.isFree || String(test.accessType || '').toLowerCase() === 'free') ? 'Free' : '✓ Unlocked'}
                                  </Text>
                                </View>
                              </View>

                              {locked ? (
                                !subscriptionDisabled ? (
                                  <TouchableOpacity
                                    style={styles.unlockItemBtn}
                                    onPress={() => setView('plans')}
                                    activeOpacity={0.85}
                                  >
                                    <Text style={styles.unlockItemBtnText}>🔒 Click to Unlock Mock Test 💳</Text>
                                  </TouchableOpacity>
                                ) : null
                              ) : (
                                <TouchableOpacity
                                  style={[styles.viewPdfBtn, { backgroundColor: config.themeColor }]}
                                  onPress={() => router.push(`/student/mock-test/${test.id}?exam=${examId}`)}
                                  activeOpacity={0.85}
                                >
                                  <Text style={[styles.viewPdfBtnText, { color: '#ffffff' }]}>Start Mock Test 🚀</Text>
                                </TouchableOpacity>
                              )}
                            </View>
                          );
                        })
                      )}
                    </View>
                  )}

                  {/* 3. If PYQs Module (Year-First Flow across all exams, with All subject option) */}
                  {selectedModule === 'pyqs' && (() => {
                    const effectiveSubj = selectedSubject || 'All';
                    const isSubjAll = effectiveSubj === 'All';
                    const years = [...new Set(pyqs.map((p) => String(p.year || '')).filter(Boolean))].sort(
                      (a, b) => Number(b) - Number(a)
                    );

                    if (!selectedPyqYear) {
                      return (
                        <View style={styles.itemsList}>
                          {fetchingContent && pyqs.length === 0 ? (
                            <View style={styles.emptyCard}>
                              <ActivityIndicator size="large" color={config.themeColor} />
                              <Text style={[styles.emptyTitle, { marginTop: 12 }]}>Loading Previous Year Papers...</Text>
                              <Text style={styles.emptySub}>Fetching {config.name} past papers</Text>
                            </View>
                          ) : years.length === 0 ? (
                            <View style={styles.emptyCard}>
                              <Text style={styles.emptyIcon}>📑</Text>
                              <Text style={styles.emptyTitle}>No PYQs Found</Text>
                              <Text style={styles.emptySub}>
                                Previous year question papers for {config.name} will be uploaded soon.
                              </Text>
                            </View>
                          ) : (
                            <View style={{ gap: 10 }}>
                              <Text style={{ fontSize: 13, fontWeight: '800', color: '#475569', marginBottom: 2 }}>
                                Select Year to View {config.name} PYQs
                              </Text>
                              {years.map((yr) => {
                                const count = pyqs.filter((p) => String(p.year) === yr).length;
                                return (
                                  <TouchableOpacity
                                    key={yr}
                                    style={styles.chapterAccordionCard}
                                    onPress={() => {
                                      setSelectedPyqYear(yr);
                                      setSelectedSubject('All');
                                    }}
                                    activeOpacity={0.85}
                                  >
                                    <View style={styles.chapterAccordionHeader}>
                                      <View style={[styles.chapterNumBadge, { backgroundColor: '#ffedd5' }]}>
                                        <Text style={{ fontSize: 16 }}>📝</Text>
                                      </View>
                                      <View style={styles.chapterTitleCol}>
                                        <Text style={styles.chapterTitleText}>{yr} Question Papers</Text>
                                        <Text style={styles.chapterCountSub}>
                                          {count} {count === 1 ? 'paper' : 'papers'} available
                                        </Text>
                                      </View>
                                      <View style={styles.chapterChevronPill}>
                                        <Text style={styles.chapterChevronText}>➔</Text>
                                      </View>
                                    </View>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          )}
                        </View>
                      );
                    }

                    const yearSubjectPyqs = pyqs.filter(
                      (p) =>
                        String(p.year) === String(selectedPyqYear) &&
                        (isSubjAll || !p.subject || p.subject.toLowerCase() === effectiveSubj.toLowerCase())
                    );

                    return (
                      <View style={styles.itemsList}>
                        <TouchableOpacity
                          onPress={() => setSelectedPyqYear(null)}
                          style={{
                            alignSelf: 'flex-start',
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            borderRadius: 10,
                            backgroundColor: '#f1f5f9',
                            borderWidth: 1,
                            borderColor: '#cbd5e1',
                            marginBottom: 4,
                          }}
                        >
                          <Text style={{ fontSize: 12.5, fontWeight: '800', color: '#334155' }}>
                            ← All Years ({selectedPyqYear})
                          </Text>
                        </TouchableOpacity>
                        {yearSubjectPyqs.length === 0 ? (
                          <View style={styles.emptyCard}>
                            <Text style={styles.emptyIcon}>📑</Text>
                            <Text style={styles.emptyTitle}>No PYQs Found</Text>
                            <Text style={styles.emptySub}>
                              No {selectedPyqYear} PYQs found for {config.name} {effectiveSubj}.
                            </Text>
                          </View>
                        ) : (
                          yearSubjectPyqs.map((pyq) => {
                            const locked = isItemLocked(pyq);
                            return (
                              <View key={pyq.id} style={styles.contentCard}>
                                <View style={styles.contentCardTop}>
                                  <View style={[styles.contentTypeIconBox, { backgroundColor: '#ffedd5' }]}>
                                    <Text style={{ fontSize: 20 }}>📝</Text>
                                  </View>
                                  <View style={styles.contentCardTitleCol}>
                                    <Text style={styles.contentCardTitle}>{pyq.title}</Text>
                                    <Text style={styles.contentCardMeta}>
                                      Exam Year: {pyq.year || 'Past Paper'} • {effectiveSubj}
                                    </Text>
                                  </View>

                                  <View
                                    style={[
                                      styles.itemStatusBadge,
                                      locked ? styles.statusBadgeLocked : styles.statusBadgeFree,
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.itemStatusBadgeText,
                                        locked ? styles.statusTextLocked : styles.statusTextFree,
                                      ]}
                                    >
                                      {locked ? '🔒 Locked' : (pyq.isFree || String(pyq.accessType || '').toLowerCase() === 'free') ? 'Free' : '✓ Unlocked'}
                                    </Text>
                                  </View>
                                </View>

                                {locked ? (
                                  !subscriptionDisabled ? (
                                    <TouchableOpacity
                                      style={styles.unlockItemBtn}
                                      onPress={() => setView('plans')}
                                      activeOpacity={0.85}
                                    >
                                      <Text style={styles.unlockItemBtnText}>🔒 Click to Unlock Paper 💳</Text>
                                    </TouchableOpacity>
                                  ) : null
                                ) : (
                                  <TouchableOpacity
                                    style={styles.viewPdfBtn}
                                    onPress={() => handleOpenPdf(pyq)}
                                    activeOpacity={0.85}
                                  >
                                    <Text style={styles.viewPdfBtnText}>View Question Paper 📄</Text>
                                  </TouchableOpacity>
                                )}
                              </View>
                            );
                          })
                        )}
                      </View>
                    );
                  })()}
                </View>
              );
            })()}

            {/* ─── LEVEL 3B: ACTIVITY / PACKAGE DETAIL PAGE ─────────────────────── */}
            {view === 'activity' && selectedActivity && (() => {
              const ourRs = Math.round(Number(selectedActivity.price_paise || 0) / 100);
              const mrpRs = Math.round(Number(selectedActivity.original_price_paise || 0) / 100);
              const isFreePkg = selectedActivity.access_type === 'free' || ourRs <= 0;
              const pkgUnlocked = Boolean(selectedActivity.unlocked || isFreePkg);
              const pkgBenefits = Array.isArray(selectedActivity.benefits) ? selectedActivity.benefits : [];
              const pkgItems = Array.isArray(selectedActivity.items) ? selectedActivity.items : [];

              return (
                <View style={styles.pageSection}>
                  <LinearGradient
                    colors={config.gradient}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.bannerCard}
                  >
                    <View style={styles.bannerLeft}>
                      <View style={styles.bannerPill}>
                        <Text style={styles.bannerPillText}>
                          {isFreePkg ? 'FREE PACKAGE' : pkgUnlocked ? '✓ UNLOCKED PACKAGE' : `${config.name} PACKAGE`}
                        </Text>
                      </View>
                      <Text style={styles.bannerHeading}>{selectedActivity.title}</Text>
                      {!!selectedActivity.subtitle && (
                        <Text style={styles.bannerSubText}>{selectedActivity.subtitle}</Text>
                      )}
                    </View>
                    <View style={styles.bannerRightIcon}>
                      <Text style={styles.bannerEmoji}>🎯</Text>
                    </View>
                  </LinearGradient>

                  {/* Benefits Card */}
                  {pkgBenefits.length > 0 && (
                    <View style={styles.contentCard}>
                      <Text style={styles.contentCardTitle}>✨ What You Will Get</Text>
                      <View style={{ gap: 6 }}>
                        {pkgBenefits.map((b, idx) => (
                          <View key={idx} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                            <Text style={{ color: '#059669', fontWeight: '900' }}>✓</Text>
                            <Text style={{ flex: 1, fontSize: 13.5, color: '#334155', lineHeight: 19 }}>{b}</Text>
                          </View>
                        ))}
                      </View>
                    </View>
                  )}

                  {/* Pricing & Unlock Card (Only if Paid/Partial and not yet unlocked) */}
                  {!pkgUnlocked && !isFreePkg && (
                    <View style={[styles.contentCard, { borderColor: '#10b981', borderWidth: 1.5 }]}>
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                        {mrpRs > ourRs && (
                          <Text style={{ fontSize: 16, fontWeight: '700', color: '#94a3b8', textDecorationLine: 'line-through' }}>
                            ₹{mrpRs}
                          </Text>
                        )}
                        <Text style={{ fontSize: 28, fontWeight: '900', color: '#059669' }}>₹{ourRs}</Text>
                        <Text style={{ fontSize: 12, color: '#64748b', fontWeight: '600' }}>
                          /{selectedActivity.duration_days || 365} days
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={[styles.viewPdfBtn, { backgroundColor: '#059669' }]}
                        onPress={() =>
                          handleSubscribe({
                            id: selectedActivity.id,
                            code: selectedActivity.code || `activity_${selectedActivity.id}`,
                            name: selectedActivity.title,
                            price_paise: selectedActivity.price_paise,
                          })
                        }
                        disabled={payingPlanId === (selectedActivity.code || `activity_${selectedActivity.id}`)}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.viewPdfBtnText}>
                          {payingPlanId === (selectedActivity.code || `activity_${selectedActivity.id}`)
                            ? 'Opening Payment...'
                            : `💳 Unlock ${selectedActivity.title} Now`}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  {/* Included Package Items */}
                  <View style={styles.sectionHeaderCol}>
                    <Text style={styles.sectionHeading}>📦 Included Content ({pkgItems.length})</Text>
                  </View>

                  <View style={styles.itemsList}>
                    {pkgItems.map((it, idx) => {
                      const itemUnlocked = Boolean(it.isFree || pkgUnlocked);
                      const iconMap = { materials: '📄', pyqs: '📑', tests: '📝', videos: '🎥' };
                      return (
                        <View key={`${it.itemType}_${it.itemId}_${idx}`} style={styles.contentCard}>
                          <View style={styles.contentCardTop}>
                            <View style={styles.contentTypeIconBox}>
                              <Text style={{ fontSize: 20 }}>{iconMap[it.itemType] || '📚'}</Text>
                            </View>
                            <View style={styles.contentCardTitleCol}>
                              <Text style={styles.contentCardTitle}>{it.title}</Text>
                              <Text style={styles.contentCardMeta}>
                                {String(it.itemType || '').toUpperCase()} • {it.subject || 'General'}
                              </Text>
                            </View>
                            <View style={[styles.itemStatusBadge, itemUnlocked ? styles.statusBadgeFree : styles.statusBadgeLocked]}>
                              <Text style={[styles.itemStatusBadgeText, itemUnlocked ? styles.statusTextFree : styles.statusTextLocked]}>
                                {it.isFree ? 'FREE' : itemUnlocked ? '✓ Unlocked' : '🔒 Locked'}
                              </Text>
                            </View>
                          </View>

                          {itemUnlocked ? (
                            <TouchableOpacity
                              style={styles.viewPdfBtn}
                              onPress={() => {
                                if (it.pdfUrl) {
                                  const targetUrl = it.pdfUrl.startsWith('http') ? it.pdfUrl : `${API_BASE_URL}${it.pdfUrl}`;
                                  WebBrowser.openBrowserAsync(targetUrl).catch(() => { });
                                  return;
                                }
                                if (it.youtubeUrl) {
                                  const yt = it.youtubeUrl.startsWith('http') ? it.youtubeUrl : `https://www.youtube.com/watch?v=${it.youtubeUrl}`;
                                  WebBrowser.openBrowserAsync(yt).catch(() => { });
                                  return;
                                }
                                if (it.itemType === 'tests') {
                                  handleStartTest({ id: it.itemId, uniqueId: examId === 'agri' ? String(it.itemId) : `${examId}_${it.itemId}` });
                                } else if (it.itemType === 'videos') {
                                  router.push(`/student/videos?exam=${examId}`);
                                } else if (it.itemType === 'pyqs') {
                                  const found = pyqs.find((p) => Number(p.id) === Number(it.itemId));
                                  if (found) handleOpenPdf(found);
                                  else handleSelectModule('pyqs');
                                } else {
                                  const found = materials.find((m) => Number(m.id) === Number(it.itemId));
                                  if (found) handleOpenPdf(found);
                                  else handleSelectModule('materials');
                                }
                              }}
                              activeOpacity={0.85}
                            >
                              <Text style={styles.viewPdfBtnText}>
                                {it.itemType === 'tests' ? 'Start Mock Test →' : it.itemType === 'videos' ? 'Watch Video 🎥' : 'Open Content 📄'}
                              </Text>
                            </TouchableOpacity>
                          ) : (
                            <TouchableOpacity
                              style={styles.unlockItemBtn}
                              onPress={() =>
                                handleSubscribe({
                                  id: selectedActivity.id,
                                  code: selectedActivity.code || `activity_${selectedActivity.id}`,
                                  name: selectedActivity.title,
                                  price_paise: selectedActivity.price_paise,
                                })
                              }
                              activeOpacity={0.85}
                            >
                              <Text style={styles.unlockItemBtnText}>🔒 Unlock Package to Access 💳</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    })}
                  </View>
                </View>
              );
            })()}

            {/* ─── LEVEL 4: EXAM SUBSCRIPTION PLANS PAGE ──────────────────────────── */}
            {view === 'plans' && !subscriptionDisabled && (
              <View style={styles.pageSection}>
                {justActivated && (
                  <View style={styles.activePlanBannerCard}>
                    <View style={styles.activePlanBannerRow}>
                      <View style={styles.activePlanBannerIconBox}>
                        <Text style={styles.activePlanBannerEmoji}>🎉</Text>
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.activePlanBannerTitle}>{config.name} Plan Activated!</Text>
                        <Text style={styles.activePlanBannerSub}>
                          Your plan is active! Your selected study materials, mock tests, and previous year question papers are unlocked.
                        </Text>
                      </View>
                    </View>
                    <TouchableOpacity
                      style={[styles.activePlanBannerBtn, { backgroundColor: config.themeColor }]}
                      onPress={() => {
                        setJustActivated(false);
                        setView('modules');
                      }}
                      activeOpacity={0.85}
                    >
                      <Text style={styles.activePlanBannerBtnText}>Access Unlocked Materials ➔</Text>
                    </TouchableOpacity>
                  </View>
                )}

                <View style={styles.sectionHeaderCol}>
                  <Text style={styles.sectionHeading}>{config.name} Subscription Plans</Text>
                  <Text style={styles.sectionSubHeading}>
                    Select an official plan to unlock subjects, tests and premium materials for {config.fullName}
                  </Text>
                </View>

                <PlansCarouselSection
                  plans={plans}
                  examName={config.name}
                  themeColor={config.themeColor}
                  payingPlanId={payingPlanId}
                  isPlanActiveFn={(plan) =>
                    Boolean(
                      plan.isActive ||
                      activePlanCodes.some((c) => String(c).toLowerCase() === String(plan.code || '').toLowerCase()) ||
                      activePlanCodes.some((c) => String(c) === String(plan.id)) ||
                      (activePlanCode && String(plan.code || '').toLowerCase() === String(activePlanCode).toLowerCase()) ||
                      (isSubscribed && plans.length === 1)
                    )
                  }
                  onSelectPlan={(plan, couponCode) => handleSubscribe(plan, couponCode)}
                  onAccessUnlocked={(unlockedPlan) => {
                    const rawMods = unlockedPlan?.accessModules || unlockedPlan?.access_modules || [];
                    const mods = (Array.isArray(rawMods) ? rawMods : [rawMods]).map((m) => String(m || '').toLowerCase().trim());
                    if (!mods.includes('all')) {
                      if (mods.includes('pyqs') || mods.includes('pyq')) {
                        setSelectedModule('pyqs');
                        setView('content');
                        return;
                      }
                      if (mods.includes('tests')) {
                        setSelectedModule('tests');
                        setView('content');
                        return;
                      }
                      if (mods.includes('materials')) {
                        setSelectedModule('materials');
                        setView('content');
                        return;
                      }
                    }
                    const ai = unlockedPlan?.allowed_items;
                    if (ai && typeof ai === 'object') {
                      if (Array.isArray(ai.pyqs) && ai.pyqs.length > 0 && (!ai.materials || ai.materials.length === 0)) {
                        setSelectedModule('pyqs');
                        setView('content');
                        return;
                      }
                      if (Array.isArray(ai.tests) && ai.tests.length > 0 && (!ai.materials || ai.materials.length === 0)) {
                        setSelectedModule('tests');
                        setView('content');
                        return;
                      }
                      if (Array.isArray(ai.materials) && ai.materials.length > 0) {
                        setSelectedModule('materials');
                        setView('content');
                        return;
                      }
                    }
                    setView('modules');
                  }}
                  onViewAllPlans={() => router.push(`/student/all-plans?exam=${examId}`)}
                />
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
        onSelectGooglePlay={handleChooseGooglePlay}
        onSelectRazorpay={() => {
          const target = choiceTarget;
          setChoiceTarget(null);
          if (target) launchRazorpaySubscribe(target.plan, target.couponCode);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  scrollContent: { padding: 16, paddingBottom: 40, gap: 16 },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10 },
  loadingText: { fontSize: 14, color: '#64748b', fontWeight: '600' },
  opacity60: { opacity: 0.6 },

  // Top Bar
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#ffffff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowRadius: 6,
    elevation: 2,
  },
  backButton: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#f1f5f9', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  backButtonIcon: { fontSize: 18, color: '#0f172a', fontWeight: 'bold' },
  backButtonText: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  examBadgeHeader: { paddingVertical: 5, paddingHorizontal: 14, borderRadius: 20 },
  examBadgeHeaderText: { color: '#ffffff', fontWeight: '900', fontSize: 12, letterSpacing: 0.3 },

  errorBanner: { backgroundColor: '#fef2f2', borderColor: '#fecaca', borderWidth: 1, borderRadius: 14, padding: 12 },
  errorText: { color: '#b91c1c', fontSize: 13, fontWeight: '600' },

  pageSection: { gap: 16 },

  // Top Banner
  bannerCard: {
    borderRadius: 24,
    padding: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 148,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 12,
    elevation: 5,
  },
  bannerLeft: { flex: 1, gap: 6 },
  bannerPill: {
    alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.2)',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
  bannerPillText: { color: '#ffffff', fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  bannerHeading: { fontSize: 19, fontWeight: '900', color: '#ffffff', lineHeight: 25 },
  bannerHeadingHighlight: { color: '#facc15' },
  bannerSubText: { fontSize: 12, color: '#e2e8f0', fontWeight: '500' },
  bannerRightIcon: { width: 64, height: 64, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  bannerEmoji: { fontSize: 32 },

  // Section Headers
  sectionHeaderCol: { gap: 4 },
  sectionHeading: { fontSize: 19, fontWeight: '900', color: '#0f172a' },
  sectionSubHeading: { fontSize: 13, color: '#64748b', fontWeight: '500' },

  // Level 1: Modules Grid
  modulesGrid: { gap: 12 },
  modulesTwoColGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 12 },
  moduleGridCard: {
    width: '48.2%',
    maxWidth: '48.2%',
    flexBasis: '48.2%',
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 15,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 5,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  moduleGridTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  moduleGridIconBox: { width: 44, height: 44, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  moduleGridArrow: { fontSize: 18, fontWeight: '900', color: '#cbd5e1' },
  moduleGridTitle: { fontSize: 15.5, fontWeight: '900', color: '#0f172a' },
  moduleGridDesc: { fontSize: 11.5, fontWeight: '600', color: '#64748b', lineHeight: 15 },
  examProgressCard: { borderRadius: 24, padding: 18, gap: 14, shadowColor: '#000', shadowOpacity: 0.14, shadowRadius: 12, elevation: 5 },
  examProgressTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  examProgressTitle: { fontSize: 13, fontWeight: '900', color: '#ffffff', letterSpacing: 0.4 },
  examProgressPill: { backgroundColor: 'rgba(255,255,255,0.12)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  examProgressPillText: { color: '#38bdf8', fontSize: 11, fontWeight: '800' },
  examProgressBody: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  examProgressCircle: { width: 54, height: 54, borderRadius: 27, borderWidth: 4, borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.12)', alignItems: 'center', justifyContent: 'center' },
  examProgressPct: { fontSize: 14, fontWeight: '900', color: '#ffffff' },
  examStatPill: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, alignItems: 'center', minWidth: 56 },
  examStatVal: { fontSize: 15, fontWeight: '900', color: '#ffffff' },
  examStatLbl: { fontSize: 8.5, fontWeight: '800', color: '#e2e8f0', letterSpacing: 0.5, marginTop: 2 },
  pkgGridCard: {
    width: '48.2%',
    maxWidth: '48.2%',
    flexBasis: '48.2%',
    borderRadius: 20,
    padding: 14,
    borderWidth: 1,
    gap: 8,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  pkgTopPill: { alignSelf: 'flex-end', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 12 },
  pkgTopPillText: { color: '#ffffff', fontSize: 9.5, fontWeight: '900' },
  pkgIconTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pkgTitle: { flex: 1, fontSize: 15, fontWeight: '900', color: '#0f172a', lineHeight: 19 },
  pkgSub: { fontSize: 11.5, color: '#475569', fontWeight: '500', lineHeight: 15, minHeight: 30 },
  pkgExploreBtn: { borderRadius: 12, paddingVertical: 8, alignItems: 'center', marginTop: 2 },
  pkgExploreText: { fontSize: 12, fontWeight: '800', color: '#0f172a' },
  quickAccessCard: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.03,
    shadowRadius: 8,
    elevation: 2,
  },
  quickAccessHeading: { fontSize: 15.5, fontWeight: '900', color: '#0f172a' },
  quickAccessRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  quickCircleItem: { flex: 1, alignItems: 'center', gap: 6 },
  quickCircleIcon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  quickCircleLabel: { fontSize: 10.5, fontWeight: '700', color: '#334155', textAlign: 'center', lineHeight: 13 },
  whiteProgressCard: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  progressCol: { flex: 1, alignItems: 'center', gap: 5 },
  progressRing: { width: 52, height: 52, borderRadius: 26, borderWidth: 4.5, borderColor: '#10b981', alignItems: 'center', justifyContent: 'center', backgroundColor: '#f0fdf4' },
  progressRingText: { fontSize: 14, fontWeight: '900', color: '#0f172a' },
  progressColVal: { fontSize: 16, fontWeight: '900', color: '#0f172a' },
  progressColLabel: { fontSize: 10.5, fontWeight: '700', color: '#64748b', textAlign: 'center' },
  progressDivider: { width: 1, height: 46, backgroundColor: '#e2e8f0' },
  takeTestBanner: {
    borderRadius: 20,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderColor: '#c7d2fe',
  },
  takeTestTitle: { fontSize: 15, fontWeight: '900', color: '#0f172a' },
  takeTestSub: { fontSize: 12, color: '#475569', fontWeight: '600' },
  takeTestBtn: { backgroundColor: '#1e1b4b', paddingHorizontal: 14, paddingVertical: 9, borderRadius: 18 },
  takeTestBtnText: { color: '#ffffff', fontSize: 12, fontWeight: '800' },
  moduleCard: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
    gap: 14,
  },
  moduleIconBox: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  moduleIcon: { fontSize: 24 },
  moduleInfo: { flex: 1, gap: 4 },
  moduleTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  moduleTitle: { fontSize: 16, fontWeight: '900', color: '#0f172a' },
  moduleTag: { paddingVertical: 2, paddingHorizontal: 8, borderRadius: 8 },
  moduleTagText: { fontSize: 10, fontWeight: '800' },
  moduleDesc: { fontSize: 12, color: '#64748b', lineHeight: 16, fontWeight: '500' },
  moduleArrow: { fontSize: 18, color: '#94a3b8', fontWeight: '900' },

  // Level 2: Subject Selection Page
  subHeaderBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#ecfdf5',
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  subHeaderBadgeText: { color: '#059669', fontSize: 10, fontWeight: '800', letterSpacing: 0.5 },
  subjectsGrid: { gap: 12 },
  subjectTile: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 14,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  subjectIconBox: { width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  subjectIcon: { fontSize: 26 },
  subjectDetails: { flex: 1, gap: 2 },
  subjectName: { fontSize: 17, fontWeight: '900', color: '#0f172a' },
  subjectSub: { fontSize: 12, color: '#64748b', fontWeight: '500' },
  selectCircle: { width: 34, height: 34, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  selectCircleArrow: { color: '#ffffff', fontWeight: 'bold', fontSize: 14 },

  // Level 3: Content Page
  contentHeaderBox: { gap: 10 },
  contentBreadcrumbRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  breadcrumbExam: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  breadcrumbSlash: { fontSize: 13, color: '#94a3b8' },
  breadcrumbSubject: { fontSize: 13, fontWeight: '800', color: '#059669' },
  breadcrumbModule: { fontSize: 13, fontWeight: '600', color: '#64748b' },

  unlockTopBanner: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  unlockTopBannerIcon: { fontSize: 20 },
  unlockTopBannerTextCol: { flex: 1, gap: 1 },
  unlockTopBannerTitle: { fontSize: 13, fontWeight: '800', color: '#854d0e' },
  unlockTopBannerSub: { fontSize: 11, color: '#a16207' },
  unlockTopBannerCta: { fontSize: 12, fontWeight: '800', color: '#854d0e' },

  itemsList: { gap: 12 },
  contentCard: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 12,
    shadowColor: '#000',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  contentCardTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  contentTypeIconBox: { width: 44, height: 44, borderRadius: 12, backgroundColor: '#f1f5f9', alignItems: 'center', justifyContent: 'center' },
  contentCardTitleCol: { flex: 1, gap: 2 },
  contentCardTitle: { fontSize: 15, fontWeight: '800', color: '#0f172a' },
  contentCardMeta: { fontSize: 11, color: '#64748b', fontWeight: '600' },
  contentCardDesc: { fontSize: 12, color: '#475569', lineHeight: 17 },

  itemStatusBadge: { paddingVertical: 3, paddingHorizontal: 8, borderRadius: 6 },
  statusBadgeFree: { backgroundColor: '#dcfce7' },
  statusBadgeLocked: { backgroundColor: '#fef3c7' },
  itemStatusBadgeText: { fontSize: 11, fontWeight: '700' },
  statusTextFree: { color: '#16a34a' },
  statusTextLocked: { color: '#b45309' },

  viewPdfBtn: {
    backgroundColor: '#f1f5f9',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  viewPdfBtnText: { color: '#0f172a', fontWeight: '800', fontSize: 13 },
  unlockItemBtn: {
    backgroundColor: '#f59e0b',
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  unlockItemBtnText: { color: '#ffffff', fontWeight: '800', fontSize: 13 },

  emptyCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    padding: 30,
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  emptyIcon: { fontSize: 40 },
  emptyTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  emptySub: { fontSize: 12, color: '#64748b', textAlign: 'center', lineHeight: 18 },

  // Level 4: Plans Page
  plansList: { gap: 14 },
  planCard: {
    backgroundColor: '#ffffff',
    borderRadius: 18,
    padding: 20,
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    gap: 16,
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  planHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  planName: { fontSize: 18, fontWeight: '900', color: '#0f172a' },
  planDuration: { fontSize: 12, color: '#64748b', marginTop: 2 },
  planPriceBox: { alignItems: 'flex-end' },
  planPriceRupees: { fontSize: 24, fontWeight: '900', color: '#0f172a' },
  planPricePeriod: { fontSize: 11, color: '#64748b' },

  planFeaturesList: { gap: 8, borderTopWidth: 1, borderTopColor: '#f1f5f9', paddingTop: 12 },
  planFeatureItem: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  planFeatureCheck: { color: '#16a34a', fontWeight: '900', fontSize: 14 },
  planFeatureText: { fontSize: 13, color: '#334155', fontWeight: '500' },

  planPayBtn: { paddingVertical: 12, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  planPayBtnText: { color: '#ffffff', fontWeight: '800', fontSize: 14 },

  // Active Plan Specific Styles
  activePlanBannerCard: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1.5,
    borderColor: '#a7f3d0',
    borderRadius: 18,
    padding: 16,
    gap: 14,
    shadowColor: '#10b981',
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 2,
    marginBottom: 6,
  },
  activePlanBannerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  activePlanBannerIconBox: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#d1fae5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  activePlanBannerEmoji: {
    fontSize: 22,
  },
  activePlanBannerTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#065f46',
  },
  activePlanBannerSub: {
    fontSize: 12.5,
    color: '#047857',
    marginTop: 2,
    lineHeight: 17,
  },
  activePlanBannerBtn: {
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activePlanBannerBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  planCardActive: {
    borderColor: '#10b981',
    borderWidth: 2,
    backgroundColor: '#ffffff',
    shadowColor: '#10b981',
    shadowOpacity: 0.15,
    shadowRadius: 10,
    elevation: 3,
  },
  activePlanBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#dcfce7',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#86efac',
    marginBottom: 2,
  },
  activePlanBadgeText: {
    color: '#15803d',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  planActiveBtn: {
    backgroundColor: '#10b981',
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#10b981',
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  planActiveBtnText: {
    color: '#ffffff',
    fontSize: 14.5,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  carouselDotsRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
    marginTop: -8,
    marginBottom: 4,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#cbd5e1',
  },
  dotActive: {
    width: 20,
    backgroundColor: '#0284c7',
  },
  pucYearToggleRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  pucYearBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#f8fafc',
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    alignItems: 'center',
  },
  pucYearBtnText: {
    fontSize: 13,
    fontWeight: '800',
    color: '#334155',
  },
  chapterAccordionCard: {
    backgroundColor: '#ffffff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
    shadowColor: '#0f172a',
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  chapterAccordionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 12,
    backgroundColor: '#ffffff',
  },
  chapterAccordionHeaderActive: {
    backgroundColor: '#f8fafc',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
  },
  chapterNumBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: '#eef2ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chapterNumText: {
    fontSize: 13,
    fontWeight: '900',
    color: '#4338ca',
  },
  chapterTitleCol: {
    flex: 1,
    gap: 2,
  },
  chapterTitleText: {
    fontSize: 14.5,
    fontWeight: '800',
    color: '#0f172a',
    lineHeight: 20,
  },
  chapterCountSub: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  chapterChevronPill: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chapterChevronText: {
    fontSize: 11,
    fontWeight: '900',
    color: '#475569',
  },
  chapterDropdownBody: {
    padding: 12,
    backgroundColor: '#f8fafc',
  },
  chapterEmptyBox: {
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#cbd5e1',
    alignItems: 'center',
  },
  chapterEmptyText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748b',
    textAlign: 'center',
  },
  universalAccordionCard: {
    borderColor: '#cbd5e1',
    marginTop: 4,
  },
  universalAccordionHeaderActive: {
    backgroundColor: '#f1f5f9',
    borderBottomWidth: 1,
    borderBottomColor: '#cbd5e1',
  },
});

import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Modal, Platform, ScrollView, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiFetch } from '../api/client.js';
import MathText from '../components/MathText.jsx';
import { API_BASE_URL as apiBaseUrl } from '../config/env';
import { useAuth } from '../contexts/AuthContext.jsx';
import { useBlockScreenshots } from '../hooks/useBlockScreenshots.js';

let ExpoCamera = null;
let ExpoCameraView = null;
if (Platform.OS !== 'web') {
  try {
    const camMod = require('expo-camera');
    ExpoCamera = camMod.Camera || null;
    ExpoCameraView = camMod.CameraView || null;
  } catch {}
}

export default function MockTestScreen() {
  useBlockScreenshots(true);
  const { id: testId, exam: paramExam } = useLocalSearchParams();
  const examQuery = paramExam ? `?exam=${encodeURIComponent(String(paramExam).toLowerCase().trim())}` : '';
  const { token } = useAuth();
  const router = useRouter();

  const [test, setTest] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [responses, setResponses] = useState({});
  const [secondsLeft, setSecondsLeft] = useState(null);
  const [startTime, setStartTime] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [testStarted, setTestStarted] = useState(false);
  const [cameraGranted, setCameraGranted] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [startingTest, setStartingTest] = useState(false);
  const [liveNowMs, setLiveNowMs] = useState(Date.now());
  const serverOffsetRef = useRef(0);
  const [tabSwitchCount, setTabSwitchCount] = useState(0);
  const [switchModal, setSwitchModal] = useState({ visible: false, title: '', message: '' });
  const intervalRef = useRef(null);
  const submittedRef = useRef(false);
  const responsesRef = useRef({});
  const questionsRef = useRef([]);
  const testRef = useRef(null);
  const tabSwitchCountRef = useRef(0);
  const lastSwitchTsRef = useRef(0);
  const appStateRef = useRef(AppState.currentState || 'active');
  const cameraRef = useRef(null);
  const webStreamRef = useRef(null);
  const webVideoRef = useRef(null);
  const webCanvasRef = useRef(null);
  const webPreviewMountRef = useRef(null);
  const webTestPipMountRef = useRef(null);
  const wsRef = useRef(null);
  const cameraReadyRef = useRef(false);

  const current = questions[currentIndex];

  useEffect(() => {
    let alive = true;
    (async () => {
      let resolvedTestId = testId;
      try {
        setLoading(true);
        setLoadError('');
        setSubmitting(false);
        submittedRef.current = false;
        setCurrentIndex(0);
        setResponses({});
        setStartTime(Date.now());

        if (!resolvedTestId) {
          const list = await apiFetch('/api/student/tests', { token });
          const first = list.tests?.[0];
          if (!first?.id) throw new Error('No active tests available');
          resolvedTestId = String(first.id);
          if (alive) {
            router.replace(`/student/mock-test/${resolvedTestId}`);
          }
          return;
        }

        const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Test load timeout')), 12000));
        const res = await Promise.race([
          apiFetch(`/api/student/tests/${resolvedTestId}/start${examQuery}`, { token }),
          timeout,
        ]);
        if (!alive) return;
        if (res.serverTime) {
          serverOffsetRef.current = Number(res.serverTime) - Date.now();
        }
        setLiveNowMs(Date.now() + serverOffsetRef.current);
        setTest(res.test);
        setQuestions(Array.isArray(res.questions) ? res.questions : []);
        const totalDurationSec = (res.test?.questionCount || 0) * (res.test?.perQuestionSeconds || 0);
        if (res.test?.testMode === 'live_proctored' && res.test?.endTime) {
          const remainingWindowSec = Math.max(
            0,
            Math.floor((new Date(res.test.endTime).getTime() - (Date.now() + serverOffsetRef.current)) / 1000)
          );
          setSecondsLeft(totalDurationSec > 0 ? Math.min(totalDurationSec, remainingWindowSec) : remainingWindowSec);
        } else {
          setSecondsLeft(totalDurationSec);
        }

        // Preload images to ensure they display quickly when user navigates to them
        if (Array.isArray(res.questions)) {
          res.questions.forEach((q) => {
            if (q.imageUrl && !q.imageUrl.startsWith('data:')) {
              const url = q.imageUrl.startsWith('http')
                ? q.imageUrl
                : `${apiBaseUrl}${q.imageUrl.startsWith('/') ? '' : '/'}${q.imageUrl}`;
              Image.prefetch(url).catch(() => { });
            }
          });
        }

        if (!res.test || !Array.isArray(res.questions) || res.questions.length === 0) {
          throw new Error('No questions returned for this test');
        }
      } catch (err) {
        if (!alive) return;
        if (err?.data?.code === 'ALREADY_ATTEMPTED') {
          router.replace(`/student/mock-test/result?testId=${resolvedTestId}&liveSubmitted=1&alreadyCompleted=1`);
          return;
        }
        setLoadError(err?.message || 'Failed to start test');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [testId, token]);

  useEffect(() => {
    if (!testStarted) return;
    if (secondsLeft === null || secondsLeft <= 0) {
      if (secondsLeft === 0) handleSubmit();
      return;
    }
    intervalRef.current = setInterval(() => {
      setSecondsLeft((v) => {
        if (v <= 1) {
          clearInterval(intervalRef.current);
          handleSubmit();
          return 0;
        }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(intervalRef.current);
  }, [testStarted, secondsLeft]);

  useEffect(() => {
    responsesRef.current = responses;
  }, [responses]);

  useEffect(() => {
    questionsRef.current = questions;
  }, [questions]);

  useEffect(() => {
    testRef.current = test;
  }, [test]);

  const handleSelect = useCallback((optionIndex) => {
    setResponses((r) => ({ ...r, [current.id]: optionIndex }));
  }, [current]);

  const handleNext = () => {
    if (currentIndex < questions.length - 1) {
      setCurrentIndex((i) => i + 1);
    } else {
      handleSubmit();
    }
  };

  const handleSubmit = useCallback(async (isAutoSwitchSubmit = false) => {
    if (submitting || submittedRef.current) return;
    setSubmitting(true);
    submittedRef.current = true;
    try {
      const timeTakenSec = Math.round((Date.now() - startTime) / 1000);
      const currentQuestions = questionsRef.current;
      const currentResponses = responsesRef.current;
      const mappedResponses = currentQuestions.map((q) => ({
        specimenId: q.id,
        selected: currentResponses[q.id] ?? null,
      }));
      const resolvedTestId = testId || testRef.current?.id;
      if (webStreamRef.current) {
        try {
          webStreamRef.current.getTracks().forEach((t) => t.stop());
        } catch {}
        webStreamRef.current = null;
      }
      await apiFetch('/api/student/proctor/stop', {
        token,
        method: 'POST',
        body: { testId: resolvedTestId },
      }).catch(() => {});
      await apiFetch(`/api/student/tests/${resolvedTestId}/submit${examQuery}`, {
        token,
        method: 'POST',
        body: { responses: mappedResponses, timeTakenSec, exam: paramExam || undefined },
      });
      const autoFlag = isAutoSwitchSubmit === true ? '&autoSubmitted=1' : '';
      const liveFlag = testRef.current?.testMode === 'live_proctored' ? '&liveSubmitted=1' : '';
      router.replace(`/student/mock-test/result?testId=${resolvedTestId}${liveFlag}${autoFlag}`);
    } catch (err) {
      Alert.alert('Error', err?.message || 'Failed to submit test');
      setSubmitting(false);
      submittedRef.current = false;
    }
  }, [submitting, startTime, testId, token, router]);

  const stopProctoringResources = useCallback(() => {
    if (webStreamRef.current) {
      try {
        webStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch {}
      webStreamRef.current = null;
    }
    const resolvedTestId = testId || testRef.current?.id;
    if (resolvedTestId && token) {
      apiFetch('/api/student/proctor/stop', {
        token,
        method: 'POST',
        body: { testId: resolvedTestId },
      }).catch(() => {});
    }
  }, [testId, token]);

  useEffect(() => {
    return () => {
      stopProctoringResources();
    };
  }, [stopProctoringResources]);

  const handleGrantCameraAccess = async () => {
    if (startingTest) return;
    setCameraError('');
    setStartingTest(true);
    try {
      if (Platform.OS === 'web') {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
          setCameraError('Camera access is mandatory to attend this test, and your browser does not support camera access.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } },
          audio: false,
        });
        webStreamRef.current = stream;
      } else {
        const reqFn = ExpoCamera?.requestCameraPermissionsAsync;
        if (typeof reqFn !== 'function') {
          setCameraError('Camera module is unavailable. Please enable camera support to start the test.');
          return;
        }
        const { status } = await reqFn();
        if (status !== 'granted') {
          setCameraError('Camera access is mandatory to attend this test. Please allow camera permission and try again.');
          return;
        }
      }
      setCameraGranted(true);
    } catch (err) {
      setCameraError(err?.message || 'Camera permission denied. Camera access is mandatory to attend this test.');
    } finally {
      setStartingTest(false);
    }
  };

  const handleStartTestAfterCamera = () => {
    if (!cameraGranted) return;
    setStartTime(Date.now());
    setTestStarted(true);
  };

  // Mount visible live camera preview on Web when cameraGranted && !testStarted
  useEffect(() => {
    if (Platform.OS !== 'web' || !cameraGranted || testStarted || typeof document === 'undefined') return;
    const container = webPreviewMountRef.current;
    if (!container || !webStreamRef.current) return;

    const video = document.createElement('video');
    video.setAttribute('playsinline', 'true');
    video.muted = true;
    video.autoplay = true;
    video.style.width = '100%';
    video.style.height = '220px';
    video.style.objectFit = 'cover';
    video.style.borderRadius = '14px';
    video.style.backgroundColor = '#0f172a';
    video.style.transform = 'scaleX(-1)';
    video.srcObject = webStreamRef.current;
    video.play().catch(() => {});
    container.innerHTML = '';
    container.appendChild(video);

    return () => {
      if (container) container.innerHTML = '';
    };
  }, [cameraGranted, testStarted]);

  // Silent 1-second clock tick for Live Proctored Assessments (auto-start when window opens, auto-submit when endTime reached)
  const isLiveProctored = test?.testMode === 'live_proctored';
  const startTimeMs = test?.startTime ? new Date(test.startTime).getTime() : 0;
  const endTimeMs = test?.endTime ? new Date(test.endTime).getTime() : 0;
  const isEarly = isLiveProctored && startTimeMs > 0 && liveNowMs < startTimeMs;
  const isWindowEnded = isLiveProctored && endTimeMs > 0 && liveNowMs >= endTimeMs;

  useEffect(() => {
    if (!isLiveProctored || submittedRef.current) return;
    const t = setInterval(() => {
      setLiveNowMs(Date.now() + serverOffsetRef.current);
    }, 1000);
    return () => clearInterval(t);
  }, [isLiveProctored]);

  // Auto-start Live Proctored test as soon as startTime arrives (if camera granted)
  useEffect(() => {
    if (isLiveProctored && !testStarted && cameraGranted && !isEarly && !isWindowEnded) {
      const totalDurationSec = (test?.questionCount || 0) * (test?.perQuestionSeconds || 0);
      if (endTimeMs > 0) {
        const rem = Math.max(0, Math.floor((endTimeMs - liveNowMs) / 1000));
        setSecondsLeft(totalDurationSec > 0 ? Math.min(totalDurationSec, rem) : rem);
      }
      setStartTime(Date.now());
      setTestStarted(true);
    }
  }, [isLiveProctored, testStarted, cameraGranted, isEarly, isWindowEnded, endTimeMs, liveNowMs, test]);

  // Auto-submit Live Proctored test immediately when endTime arrives
  useEffect(() => {
    if (isLiveProctored && testStarted && isWindowEnded && !submittedRef.current && !submitting) {
      handleSubmit(false);
    }
  }, [isLiveProctored, testStarted, isWindowEnded, submitting, handleSubmit]);

  // Real-time WebSocket live camera relay + top-right PIP mount (ONLY for Live Proctored Assessments)
  useEffect(() => {
    if (!isLiveProctored || !testStarted || !cameraGranted || loading || !test || loadError) return;

    let active = true;
    const resolvedTestId = testId || test?.id;

    // 1. Open WebSocket stream to server
    const wsBase = String(apiBaseUrl || '').replace(/^http/i, 'ws').replace(/\/$/, '');
    let ws = null;
    const connectWs = () => {
      if (!active) return;
      try {
        ws = new WebSocket(`${wsBase}/ws/proctor?token=${encodeURIComponent(token || '')}&mode=student`);
        wsRef.current = ws;
        ws.onclose = () => {
          if (active && !submittedRef.current) {
            setTimeout(connectWs, 1500);
          }
        };
      } catch {}
    };
    connectWs();

    // 2. Mount live camera video element inside the top-right PIP container on Web
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const video = document.createElement('video');
      video.setAttribute('playsinline', 'true');
      video.muted = true;
      video.autoplay = true;
      video.style.width = '100%';
      video.style.height = '100%';
      video.style.objectFit = 'cover';
      video.style.transform = 'scaleX(-1)';
      video.style.backgroundColor = '#0f172a';
      if (webStreamRef.current) {
        video.srcObject = webStreamRef.current;
        video.play().catch(() => {});
      }
      if (webTestPipMountRef.current) {
        webTestPipMountRef.current.innerHTML = '';
        webTestPipMountRef.current.appendChild(video);
      } else {
        video.style.position = 'fixed';
        video.style.width = '16px';
        video.style.height = '16px';
        video.style.opacity = '0.01';
        video.style.bottom = '0px';
        video.style.right = '0px';
        video.style.zIndex = '-1';
        document.body.appendChild(video);
      }
      webVideoRef.current = video;

      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 180;
      webCanvasRef.current = canvas;
    }

    const pushFrameData = async (frameDataUri) => {
      if (!frameDataUri || !active || submittedRef.current) return;
      const sock = wsRef.current;
      if (sock && sock.readyState === 1) {
        try {
          sock.send(
            JSON.stringify({
              type: 'frame',
              testId: resolvedTestId,
              testTitle: test?.title || 'Mock Test',
              exam: test?.exam || '',
              frameDataUri,
              tabSwitchCount: tabSwitchCountRef.current,
            })
          );
          return;
        } catch {}
      }
      await apiFetch('/api/student/proctor/frame', {
        token,
        method: 'POST',
        body: {
          testId: resolvedTestId,
          testTitle: test?.title || 'Mock Test',
          exam: test?.exam || '',
          frameDataUri,
          tabSwitchCount: tabSwitchCountRef.current,
        },
      }).catch(() => {});
    };

    let timerId = null;
    const captureLoop = async () => {
      if (!active || submittedRef.current) return;
      try {
        let frameDataUri = '';
        if (Platform.OS === 'web') {
          const v = webVideoRef.current;
          const c = webCanvasRef.current;
          if (v && c && v.readyState >= 2) {
            const ctx = c.getContext('2d');
            if (ctx) {
              ctx.drawImage(v, 0, 0, c.width, c.height);
              frameDataUri = c.toDataURL('image/jpeg', 0.38);
            }
          }
        } else if (
          cameraReadyRef.current &&
          cameraRef.current &&
          typeof cameraRef.current.takePictureAsync === 'function'
        ) {
          const photo = await cameraRef.current.takePictureAsync({
            quality: 0.12,
            base64: true,
            skipProcessing: true,
            shutterSound: false,
            animateShutter: false,
          });
          if (photo?.base64) {
            frameDataUri = `data:image/jpeg;base64,${photo.base64}`;
          }
        }

        if (frameDataUri) {
          await pushFrameData(frameDataUri);
        }
      } catch {}

      if (active && !submittedRef.current) {
        timerId = setTimeout(captureLoop, Platform.OS === 'web' ? 120 : 900);
      }
    };

    timerId = setTimeout(captureLoop, 300);

    return () => {
      active = false;
      if (timerId) clearTimeout(timerId);
      try {
        if (wsRef.current && wsRef.current.readyState === 1) {
          wsRef.current.send(JSON.stringify({ type: 'stop', testId: resolvedTestId }));
        }
        wsRef.current?.close();
      } catch {}
      wsRef.current = null;
      if (Platform.OS === 'web') {
        if (webTestPipMountRef.current) webTestPipMountRef.current.innerHTML = '';
        if (webVideoRef.current && webVideoRef.current.parentNode) {
          webVideoRef.current.parentNode.removeChild(webVideoRef.current);
        }
        webVideoRef.current = null;
      }
    };
  }, [testStarted, cameraGranted, loading, test, loadError, testId, token]);

  // Tab / App switching detection (3 strikes -> auto-submit to maintain test integrity)
  useEffect(() => {
    if (!testStarted || loading || !test || loadError) return;

    const handleTabSwitchDetected = () => {
      if (submittedRef.current || submitting) return;
      const now = Date.now();
      if (now - lastSwitchTsRef.current < 1200) return;
      lastSwitchTsRef.current = now;

      const nextCount = tabSwitchCountRef.current + 1;
      tabSwitchCountRef.current = nextCount;
      setTabSwitchCount(nextCount);

      if (nextCount >= 3) {
        handleSubmit(true);
      } else {
        const remaining = 3 - nextCount;
        const warnTitle = `Tab Switch Warning (${nextCount}/3)`;
        const warnMsg = `Switching tabs or windows is not permitted during the test. After ${remaining} more ${remaining === 1 ? 'switch' : 'switches'}, your test will be automatically submitted to maintain the integrity of the test.`;
        setSwitchModal({ visible: true, title: warnTitle, message: warnMsg });
        if (Platform.OS !== 'web') {
          Alert.alert(warnTitle, warnMsg);
        }
      }
    };

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;
      if (prev === 'active' && (nextState === 'background' || nextState === 'inactive')) {
        handleTabSwitchDetected();
      }
    });

    let cleanupWeb = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof window !== 'undefined') {
      let blurTimer = null;
      const onVisibilityChange = () => {
        if (document.visibilityState === 'hidden' || document.hidden) {
          handleTabSwitchDetected();
        }
      };
      const onWindowBlur = () => {
        if (blurTimer) clearTimeout(blurTimer);
        blurTimer = setTimeout(() => {
          if (!document.hasFocus() || document.hidden) {
            handleTabSwitchDetected();
          }
        }, 120);
      };
      const onPageHide = () => {
        handleTabSwitchDetected();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('pagehide', onPageHide);
      cleanupWeb = () => {
        if (blurTimer) clearTimeout(blurTimer);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('pagehide', onPageHide);
      };
    }

    return () => {
      appStateSub.remove();
      if (cleanupWeb) cleanupWeb();
    };
  }, [loading, test, loadError, submitting, handleSubmit]);

  const formatTime = (s) => {
    if (s === null) return '--:--';
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerContainer}>
          <ActivityIndicator size="large" color="#2563eb" />
          <Text style={styles.loadingText}>Loading test...</Text>
        </View>
      </SafeAreaView>
    );
  }

  if (loadError) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerContainer}>
          <View style={styles.errorCard}>
            <Text style={styles.errorTitle}>Unable to load test</Text>
            <Text style={styles.errorTextMsg}>{loadError}</Text>
            <View style={styles.errorActions}>
              <TouchableOpacity style={styles.btnPrimary} onPress={() => router.replace(`/student/mock-test/${testId}`)}>
                <Text style={styles.btnPrimaryText}>Retry</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnGhost} onPress={() => router.replace('/student/dashboard')}>
                <Text style={styles.btnGhostText}>Back</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  if (!test || !current) {
    return (
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.centerContainer}>
          <Text style={styles.loadingText}>Test not found</Text>
        </View>
      </SafeAreaView>
    );
  }

  const formatCountdown = (ms) => {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  };

  const imageUrl =
    current.imageUrl?.startsWith('http') || current.imageUrl?.startsWith('data:')
      ? current.imageUrl
      : `${apiBaseUrl}${current.imageUrl?.startsWith('/') ? '' : '/'}${current.imageUrl || ''}`;
  const isTextMcq =
    (test?.exam && ['puc', 'kcet', 'neet'].includes(String(test.exam).toLowerCase())) ||
    (!current.imageUrl && !!current.questionText);

  return (
    <SafeAreaView style={[styles.safeArea, { paddingTop: Platform.OS === 'android' ? Math.max(StatusBar.currentHeight || 0, 14) : 0 }]} edges={['top', 'bottom']}>
      {/* Top Bar */}
      {testStarted ? (
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>{test.title}</Text>
          <View style={styles.headerRight}>
            <Text style={styles.headerCounter}>Q {currentIndex + 1}/{questions.length}</Text>
            <Text style={[styles.headerTimer, secondsLeft <= 30 && styles.headerTimerUrgent]}>
              {formatTime(secondsLeft)}
            </Text>
          </View>
        </View>
      ) : (
        <View style={styles.header}>
          <Text style={styles.headerTitle} numberOfLines={1}>📋 Test Instructions</Text>
          <TouchableOpacity
            onPress={() => router.back()}
            style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: '#f1f5f9' }}
          >
            <Text style={{ fontSize: 12, fontWeight: '700', color: '#334155' }}>← Back</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* 1. Instructions ScrollView (shown FIRST above Camera Preview before test starts) */}
      {!testStarted && (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.container, { paddingBottom: 16 }]}>
          <View style={styles.card}>
            <View style={[styles.cardBody, { gap: 14 }]}>
              <Text style={{ fontSize: 20, fontWeight: '900', color: '#0f172a' }}>{test.title}</Text>

              <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                <View style={{ flex: 1, minWidth: 95, backgroundColor: '#eff6ff', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#bfdbfe' }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#1e40af' }}>Questions</Text>
                  <Text style={{ fontSize: 18, fontWeight: '900', color: '#0f172a', marginTop: 2 }}>{questions.length}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 95, backgroundColor: '#ecfdf5', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#a7f3d0' }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#047857' }}>Marks / Q</Text>
                  <Text style={{ fontSize: 18, fontWeight: '900', color: '#0f172a', marginTop: 2 }}>+{test?.marksCorrect || 4}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 95, backgroundColor: '#fef3c7', borderRadius: 12, padding: 12, borderWidth: 1, borderColor: '#fde68a' }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#92400e' }}>Duration</Text>
                  <Text style={{ fontSize: 18, fontWeight: '900', color: '#0f172a', marginTop: 2 }}>{formatTime(secondsLeft)}</Text>
                </View>
              </View>

              <View style={{ gap: 10, backgroundColor: '#f8fafc', borderRadius: 14, padding: 14, borderWidth: 1, borderColor: '#e2e8f0' }}>
                <Text style={{ fontSize: 14, fontWeight: '800', color: '#0f172a' }}>Important Exam Rules</Text>
                <Text style={{ fontSize: 13, color: '#334155', lineHeight: 19 }}>
                  • <Text style={{ fontWeight: '700' }}>Answered Indication:</Text> Selected options are highlighted clearly in blue/green. Unanswered questions remain unmarked until you tap an option.
                </Text>
                {isLiveProctored && (
                  <Text style={{ fontSize: 13, color: '#334155', lineHeight: 19 }}>
                    • <Text style={{ fontWeight: '700' }}>Mandatory Camera Access:</Text> Front camera access is required for this Live Proctored Assessment. Live monitoring is <Text style={{ fontWeight: '700' }}>not stored</Text> in any database — it is only visible live to the administrator during the test. Only 1 attempt is permitted.
                  </Text>
                )}
                <Text style={{ fontSize: 13, color: '#334155', lineHeight: 19 }}>
                  • <Text style={{ fontWeight: '700' }}>Tab-Switching Policy:</Text> Switching tabs or leaving the app <Text style={{ fontWeight: '700', color: '#b91c1c' }}>3 times (3/3)</Text> will automatically submit your test to maintain exam integrity.
                </Text>
                <Text style={{ fontSize: 13, color: '#334155', lineHeight: 19 }}>
                  • <Text style={{ fontWeight: '700' }}>No Screenshots:</Text> Screen capture is disabled during the test.
                </Text>
              </View>

              {isLiveProctored && isEarly && (
                <View style={{ backgroundColor: '#fffbeb', borderWidth: 1, borderColor: '#fde68a', borderRadius: 14, padding: 14, gap: 4 }}>
                  <Text style={{ fontSize: 14, fontWeight: '900', color: '#92400e' }}>
                    ⏳ You are early! Waiting for test to start...
                  </Text>
                  <Text style={{ fontSize: 13, color: '#78350f', fontWeight: '600' }}>
                    Starts in: <Text style={{ fontWeight: '900', fontSize: 15 }}>{formatCountdown(startTimeMs - liveNowMs)}</Text>
                  </Text>
                  <Text style={{ fontSize: 11.5, color: '#92400e' }}>
                    Grant camera access below — the test will start automatically when the countdown reaches 00:00.
                  </Text>
                </View>
              )}

              {!!cameraError && (
                <View style={{ backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 12, padding: 12 }}>
                  <Text style={{ color: '#b91c1c', fontSize: 13, fontWeight: '700' }}>📷 {cameraError}</Text>
                </View>
              )}

              {!isLiveProctored ? (
                <TouchableOpacity
                  onPress={() => {
                    setStartTime(Date.now());
                    setTestStarted(true);
                  }}
                  style={{ backgroundColor: '#059669', paddingVertical: 15, borderRadius: 14, alignItems: 'center', marginTop: 4 }}
                  activeOpacity={0.85}
                >
                  <Text style={{ color: '#fff', fontSize: 15, fontWeight: '900' }}>
                    🚀 Start Practice Test
                  </Text>
                </TouchableOpacity>
              ) : !cameraGranted ? (
                <TouchableOpacity
                  onPress={handleGrantCameraAccess}
                  disabled={startingTest}
                  style={{ backgroundColor: '#059669', paddingVertical: 15, borderRadius: 14, alignItems: 'center', marginTop: 4 }}
                  activeOpacity={0.85}
                >
                  <Text style={{ color: '#fff', fontSize: 15, fontWeight: '900' }}>
                    {startingTest ? 'Requesting Camera Access...' : isEarly ? '📷 Grant Camera Access & Wait' : '📷 Grant Camera Access & Preview'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </ScrollView>
      )}

      {/* 2. Single Persistent Camera Container (ONLY for Live Proctored Assessments) */}
      {isLiveProctored && cameraGranted && (
        <View
          style={
            testStarted
              ? {
                  backgroundColor: tabSwitchCount > 0 ? '#fef2f2' : '#f8fafc',
                  borderBottomWidth: 1,
                  borderBottomColor: tabSwitchCount > 0 ? '#fecaca' : '#e2e8f0',
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                }
              : {
                  backgroundColor: '#ffffff',
                  borderTopWidth: 1,
                  borderTopColor: '#e2e8f0',
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                  gap: 10,
                }
          }
        >
          {testStarted ? (
            <View style={{ flex: 1, gap: 4 }}>
              {tabSwitchCount > 0 && (
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: tabSwitchCount >= 2 ? '#b91c1c' : '#92400e' }}>
                  ⚠️ Tab Switch Warning ({tabSwitchCount}/3): 3 switches will auto-submit your test.
                </Text>
              )}
              {endTimeMs > 0 && (
                <Text style={{ fontSize: 11.5, fontWeight: '700', color: '#475569' }}>
                  ⏱️ Window closes in {formatCountdown(endTimeMs - liveNowMs)}
                </Text>
              )}
            </View>
          ) : (
            <View style={{ backgroundColor: '#ecfdf5', borderWidth: 1, borderColor: '#a7f3d0', borderRadius: 10, padding: 8 }}>
              <Text style={{ color: '#047857', fontSize: 12, fontWeight: '800' }}>
                {isEarly
                  ? `✓ Camera Ready — Test will start automatically in ${formatCountdown(startTimeMs - liveNowMs)}`
                  : '✓ Camera Preview — Ensure your face is visible below, then tap Start Test Now.'}
              </Text>
            </View>
          )}

          <View
            style={
              testStarted
                ? {
                    width: 68,
                    height: 86,
                    borderRadius: 10,
                    borderWidth: 2,
                    borderColor: '#10b981',
                    backgroundColor: '#0f172a',
                    overflow: 'hidden',
                  }
                : {
                    width: '100%',
                    height: 175,
                    borderRadius: 14,
                    borderWidth: 2,
                    borderColor: '#10b981',
                    backgroundColor: '#0f172a',
                    overflow: 'hidden',
                  }
            }
          >
            {Platform.OS === 'web' ? (
              <View
                ref={testStarted ? webTestPipMountRef : webPreviewMountRef}
                style={{ flex: 1, width: '100%', height: '100%' }}
              />
            ) : ExpoCameraView ? (
              <ExpoCameraView
                ref={cameraRef}
                facing="front"
                animateShutter={false}
                onCameraReady={() => {
                  cameraReadyRef.current = true;
                }}
                style={{ flex: 1 }}
              />
            ) : null}
            <View
              style={{
                position: 'absolute',
                bottom: 4,
                left: 4,
                backgroundColor: 'rgba(15,23,42,0.78)',
                paddingHorizontal: 5,
                paddingVertical: 1,
                borderRadius: 6,
              }}
            >
              <Text style={{ color: '#4ade80', fontSize: 8.5, fontWeight: '900' }}>● LIVE</Text>
            </View>
          </View>

          {!testStarted && (
            <TouchableOpacity
              onPress={handleStartTestAfterCamera}
              disabled={isEarly}
              style={{
                backgroundColor: isEarly ? '#94a3b8' : '#2563eb',
                paddingVertical: 14,
                borderRadius: 14,
                alignItems: 'center',
              }}
              activeOpacity={0.85}
            >
              <Text style={{ color: '#fff', fontSize: 15, fontWeight: '900' }}>
                {isEarly ? `⏳ Starts in ${formatCountdown(startTimeMs - liveNowMs)}` : '🚀 Start Test Now'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Tab-Switch Warning Bar for Practice Tests */}
      {!isLiveProctored && testStarted && tabSwitchCount > 0 && (
        <View
          style={{
            backgroundColor: tabSwitchCount >= 2 ? '#fef2f2' : '#fffbeb',
            borderBottomWidth: 1,
            borderBottomColor: tabSwitchCount >= 2 ? '#fecaca' : '#fde68a',
            paddingHorizontal: 14,
            paddingVertical: 8,
          }}
        >
          <Text style={{ fontSize: 12, fontWeight: '800', color: tabSwitchCount >= 2 ? '#b91c1c' : '#92400e' }}>
            ⚠️ Tab Switch Warning ({tabSwitchCount}/3): Switching tabs 3 times will automatically submit your test.
          </Text>
        </View>
      )}

      {/* 3. Active Test Questions ScrollView */}
      {testStarted && (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.container}>
        <View style={styles.card}>
          <View style={styles.cardBody}>
            {/* Question / Specimen Image */}
            {!!current.imageUrl && (
              <View style={styles.imageContainer}>
                <Image
                  source={{ uri: imageUrl }}
                  style={styles.specimenImage}
                  resizeMode="contain"
                />
              </View>
            )}

            {/* Question Text Box */}
            {!!current.questionText && (
              <View style={[styles.questionTextBox, isTextMcq && styles.mcqQuestionBox]}>
                {isTextMcq && (
                  <View style={styles.mcqQuestionMetaRow}>
                    <View style={styles.mcqPill}>
                      <Text style={styles.mcqPillText}>Question {currentIndex + 1}</Text>
                    </View>
                    <Text style={styles.mcqMarksText}>+{test?.marksCorrect || 4} Marks</Text>
                  </View>
                )}
                <MathText style={[styles.questionText, isTextMcq && styles.mcqQuestionText]}>
                  {current.questionText}
                </MathText>
              </View>
            )}

            {/* If Text MCQ (PUC, KCET, NEET): Render 1 option per row (full-width stacked list) */}
            {isTextMcq ? (
              <View style={styles.mcqOptionsList}>
                {current.options.map((opt, idx) => {
                  const isSelected = responses[current.id] === idx;
                  return (
                    <TouchableOpacity
                      key={idx}
                      onPress={() => handleSelect(idx)}
                      disabled={submitting}
                      activeOpacity={0.7}
                      style={[
                        styles.mcqOptionRow,
                        isSelected ? styles.mcqOptionRowSelected : styles.mcqOptionRowNormal,
                        submitting && styles.opacity60
                      ]}
                    >
                      <View style={[styles.mcqBadge, isSelected ? styles.mcqBadgeSelected : styles.mcqBadgeNormal]}>
                        <Text style={[styles.mcqBadgeLetter, isSelected && styles.mcqBadgeLetterSelected]}>
                          {String.fromCharCode(65 + idx)}
                        </Text>
                      </View>
                      <MathText style={[styles.mcqOptionText, isSelected && styles.mcqOptionTextSelected]}>
                        {opt}
                      </MathText>
                      {isSelected && (
                        <View style={styles.mcqCheckPill}>
                          <Text style={styles.mcqCheckPillText}>✓</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : (
              /* Agri Practical Specimen: 2x2 grid */
              <View style={styles.optionsGrid}>
                {current.options.map((opt, idx) => {
                  const isSelected = responses[current.id] === idx;
                  return (
                    <TouchableOpacity
                      key={idx}
                      onPress={() => handleSelect(idx)}
                      disabled={submitting}
                      style={[
                        styles.optionBtn,
                        isSelected ? styles.optionBtnSelected : styles.optionBtnNormal,
                        submitting && styles.opacity60
                      ]}
                    >
                      <Text style={[styles.optionLetter, isSelected && styles.optionLetterSelected]}>
                        {String.fromCharCode(65 + idx)}
                      </Text>
                      <MathText style={[styles.optionText, isSelected && styles.optionTextSelected]}>
                        {opt}
                      </MathText>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            <View style={styles.navRow}>
              <Text style={styles.navHint}>Auto-submit when time ends</Text>
              <TouchableOpacity
                onPress={handleNext}
                disabled={submitting}
                style={[styles.btnNext, submitting && styles.opacity60]}
              >
                <Text style={styles.btnNextText}>
                  {currentIndex < questions.length - 1 ? 'Next' : 'Submit'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        <View style={styles.card}>
          <View style={styles.cardBody}>
            <Text style={styles.quickNavTitle}>Quick Navigation</Text>
            <View style={styles.quickNavGrid}>
              {questions.map((q, idx) => {
                const answered = responses[q.id] !== undefined;
                const isCurrent = idx === currentIndex;
                return (
                  <TouchableOpacity
                    key={q.id}
                    onPress={() => setCurrentIndex(idx)}
                    disabled={submitting}
                    style={[
                      styles.quickNavBtn,
                      answered ? styles.quickNavBtnAnswered : styles.quickNavBtnUnanswered,
                      isCurrent && styles.quickNavBtnCurrent,
                      submitting && styles.opacity60
                    ]}
                  >
                    <Text style={[
                      styles.quickNavText,
                      answered ? styles.quickNavTextAnswered : styles.quickNavTextUnanswered,
                      isCurrent && styles.quickNavTextCurrent
                    ]}>
                      {idx + 1}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </View>
      </ScrollView>
      )}
      <Modal
        visible={switchModal.visible}
        transparent
        animationType="fade"
        onRequestClose={() => setSwitchModal({ visible: false, title: '', message: '' })}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(15,23,42,0.65)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ width: '100%', maxWidth: 380, backgroundColor: '#fff', borderRadius: 20, padding: 20, borderWidth: 1, borderColor: '#fecaca' }}>
            <Text style={{ fontSize: 17, fontWeight: '900', color: '#b91c1c', marginBottom: 8 }}>
              ⚠️ {switchModal.title}
            </Text>
            <Text style={{ fontSize: 13.5, color: '#334155', lineHeight: 20, marginBottom: 16 }}>
              {switchModal.message}
            </Text>
            <TouchableOpacity
              onPress={() => setSwitchModal({ visible: false, title: '', message: '' })}
              style={{ backgroundColor: '#dc2626', paddingVertical: 11, borderRadius: 12, alignItems: 'center' }}
              activeOpacity={0.85}
            >
              <Text style={{ color: '#fff', fontWeight: '800', fontSize: 14 }}>I Understand, Resume Test</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f8fafc' },
  centerContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  loadingText: { marginTop: 16, fontSize: 16, color: '#475569' },
  errorCard: { backgroundColor: '#fff', padding: 24, borderRadius: 16, width: '100%', maxWidth: 400, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 10, elevation: 5 },
  errorTitle: { fontSize: 18, fontWeight: 'bold', color: '#0f172a', marginBottom: 8 },
  errorTextMsg: { fontSize: 14, color: '#475569', marginBottom: 20 },
  errorActions: { flexDirection: 'row', gap: 12 },
  btnPrimary: { backgroundColor: '#2563eb', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, flex: 1, alignItems: 'center' },
  btnPrimaryText: { color: '#fff', fontSize: 14, fontWeight: 'bold' },
  btnGhost: { backgroundColor: '#f1f5f9', paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, flex: 1, alignItems: 'center' },
  btnGhostText: { color: '#334155', fontSize: 14, fontWeight: 'bold' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#fff', paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#e2e8f0', shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 3, elevation: 2 },
  headerTitle: { flex: 1, fontSize: 14, fontWeight: '600', color: '#0f172a' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  headerCounter: { fontSize: 14, color: '#64748b' },
  headerTimer: { fontSize: 16, fontWeight: 'bold', color: '#0f172a' },
  headerTimerUrgent: { color: '#dc2626' },
  container: { padding: 16, gap: 16, paddingBottom: 32 },
  card: { backgroundColor: '#fff', borderRadius: 16, shadowColor: '#000', shadowOpacity: 0.05, shadowRadius: 5, elevation: 1, borderWidth: 1, borderColor: '#e2e8f0' },
  cardBody: { padding: 16 },
  imageContainer: { alignItems: 'center', marginBottom: 24, backgroundColor: '#f8fafc', borderRadius: 12, padding: 8, borderWidth: 1, borderColor: '#e2e8f0' },
  specimenImage: { width: '100%', height: 250 },
  questionTextBox: { backgroundColor: '#f8fafc', borderRadius: 14, padding: 18, marginBottom: 20, borderWidth: 1, borderColor: '#cbd5e1' },
  questionText: { fontSize: 16, fontWeight: '700', color: '#0f172a', lineHeight: 24 },
  optionsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  optionBtn: { flex: 1, minWidth: '45%', borderWidth: 2, borderRadius: 12, padding: 16, alignItems: 'center' },
  optionBtnNormal: { borderColor: '#e2e8f0', backgroundColor: '#fff' },
  optionBtnSelected: { borderColor: '#2563eb', backgroundColor: '#eff6ff' },
  optionLetter: { fontSize: 20, fontWeight: 'bold', color: '#0f172a' },
  optionLetterSelected: { color: '#1d4ed8' },
  optionText: { fontSize: 14, color: '#475569', marginTop: 4, textAlign: 'center' },
  optionTextSelected: { color: '#1e40af', fontWeight: '500' },
  opacity60: { opacity: 0.6 },
  navRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 24, borderTopWidth: 1, borderTopColor: '#f1f5f9', paddingTop: 16 },
  navHint: { fontSize: 12, color: '#94a3b8' },
  btnNext: { backgroundColor: '#2563eb', paddingVertical: 12, paddingHorizontal: 24, borderRadius: 8 },
  btnNextText: { color: '#fff', fontSize: 16, fontWeight: 'bold' },
  quickNavTitle: { fontSize: 14, fontWeight: 'bold', color: '#0f172a', marginBottom: 12 },
  quickNavGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickNavBtn: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  quickNavBtnUnanswered: { backgroundColor: '#f1f5f9' },
  quickNavBtnAnswered: { backgroundColor: '#2563eb' },
  quickNavBtnCurrent: { borderWidth: 2, borderColor: '#f59e0b' },
  quickNavText: { fontSize: 14, fontWeight: '600' },
  quickNavTextUnanswered: { color: '#475569' },
  quickNavTextAnswered: { color: '#fff' },
  quickNavTextCurrent: { color: '#fff' },

  // MCQ 1-Option-per-row styles for PUC, KCET, NEET
  mcqQuestionBox: {
    backgroundColor: '#f8fafc',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1.5,
    borderColor: '#e2e8f0',
    marginBottom: 16,
  },
  mcqQuestionMetaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  mcqPill: {
    backgroundColor: '#eff6ff',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#bfdbfe',
  },
  mcqPillText: { fontSize: 12, fontWeight: '700', color: '#1d4ed8' },
  mcqMarksText: { fontSize: 12, fontWeight: '700', color: '#16a34a' },
  mcqQuestionText: { fontSize: 16, fontWeight: '700', color: '#0f172a', lineHeight: 24 },
  mcqOptionsList: { flexDirection: 'column', gap: 10, width: '100%' },
  mcqOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1.5,
    gap: 14,
  },
  mcqOptionRowNormal: { borderColor: '#e2e8f0', backgroundColor: '#ffffff' },
  mcqOptionRowSelected: { borderColor: '#2563eb', backgroundColor: '#eff6ff' },
  mcqBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mcqBadgeNormal: { backgroundColor: '#f1f5f9' },
  mcqBadgeSelected: { backgroundColor: '#2563eb' },
  mcqBadgeLetter: { fontSize: 15, fontWeight: 'bold', color: '#334155' },
  mcqBadgeLetterSelected: { color: '#ffffff' },
  mcqOptionText: { flex: 1, fontSize: 15, color: '#334155', lineHeight: 22 },
  mcqOptionTextSelected: { color: '#1e3a8a', fontWeight: '600' },
  mcqCheckPill: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#2563eb',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mcqCheckPillText: { color: '#ffffff', fontSize: 13, fontWeight: 'bold' },
});

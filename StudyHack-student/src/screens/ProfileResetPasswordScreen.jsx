import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { apiFetch } from '../api/client.js';
import { useAuth } from '../contexts/AuthContext.jsx';

function showAlert(title, message) {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(`${title}\n\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

export default function ProfileResetPasswordScreen() {
  const router = useRouter();
  const { user, token } = useAuth();

  const [email, setEmail] = useState(user?.email || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [showConfirmPwd, setShowConfirmPwd] = useState(false);

  const [step, setStep] = useState('form'); // 'form' | 'otp' | 'done'
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  useEffect(() => {
    if (user?.email && !email) {
      setEmail(user.email);
    }
  }, [user?.email]);

  const handleRequestOtp = async () => {
    setErrorMsg('');
    setInfoMsg('');
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg('Registered email address is required.');
      return;
    }
    if (!newPassword || newPassword.length < 6) {
      setErrorMsg('New password must be at least 6 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('New password and confirm password do not match.');
      return;
    }

    try {
      setBusy(true);
      await apiFetch('/api/student/password-reset/request', {
        method: 'POST',
        token,
        body: { email: cleanEmail },
      });
      setStep('otp');
      setInfoMsg(`A 6-digit password reset OTP has been sent to ${cleanEmail}.`);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to send password reset OTP.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAndReset = async () => {
    setErrorMsg('');
    setInfoMsg('');
    if (!otp.trim() || otp.trim().length < 4) {
      setErrorMsg('Please enter the OTP sent to your email.');
      return;
    }

    try {
      setBusy(true);
      const res = await apiFetch('/api/student/password-reset/reset', {
        method: 'POST',
        token,
        body: {
          email: email.trim(),
          otp: otp.trim(),
          newPassword,
        },
      });
      if (res?.reset || res?.success || res?.ok) {
        setStep('done');
        showAlert('Success', 'Your password has been reset successfully.');
      } else {
        setErrorMsg(res?.message || 'Invalid OTP. Please try again.');
      }
    } catch (err) {
      setErrorMsg(err?.message || 'OTP verification failed. Please check the code and try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleBack = () => {
    if (router.canGoBack && router.canGoBack()) {
      router.back();
    } else {
      router.replace('/student/profile');
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <TouchableOpacity onPress={handleBack} style={styles.backBtn} activeOpacity={0.75}>
            <Text style={styles.backBtnText}>← Back to Profile</Text>
          </TouchableOpacity>

          <LinearGradient colors={['#0f172a', '#1e293b']} style={styles.heroCard}>
            <Text style={styles.heroBadge}>ACCOUNT SECURITY</Text>
            <Text style={styles.heroTitle}>Reset Password</Text>
            <Text style={styles.heroSub}>
              {step === 'form'
                ? 'Enter your new password below. We will send a verification OTP to your registered email.'
                : step === 'otp'
                  ? 'Enter the password reset OTP sent to your email to confirm the change.'
                  : 'Your account password has been updated securely.'}
            </Text>
          </LinearGradient>

          <View style={styles.card}>
            {!!errorMsg && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>⚠️ {errorMsg}</Text>
              </View>
            )}
            {!!infoMsg && (
              <View style={styles.infoBox}>
                <Text style={styles.infoText}>📩 {infoMsg}</Text>
              </View>
            )}

            {step === 'form' && (
              <View style={styles.formGap}>
                <View>
                  <Text style={styles.label}>Registered Email</Text>
                  <TextInput
                    style={[styles.input, styles.inputReadonly]}
                    value={email}
                    onChangeText={setEmail}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    placeholder="Enter registered email"
                    placeholderTextColor="#94a3b8"
                  />
                </View>

                <View>
                  <Text style={styles.label}>New Password</Text>
                  <View style={styles.pwdRow}>
                    <TextInput
                      style={styles.pwdInput}
                      value={newPassword}
                      onChangeText={setNewPassword}
                      secureTextEntry={!showNewPwd}
                      placeholder="Enter new password (min 6 chars)"
                      placeholderTextColor="#94a3b8"
                    />
                    <TouchableOpacity onPress={() => setShowNewPwd((p) => !p)} style={styles.eyeBtn}>
                      <Text style={styles.eyeText}>{showNewPwd ? '🙈' : '👁️'}</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <View>
                  <Text style={styles.label}>Confirm New Password</Text>
                  <View style={styles.pwdRow}>
                    <TextInput
                      style={styles.pwdInput}
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                      secureTextEntry={!showConfirmPwd}
                      placeholder="Re-enter new password"
                      placeholderTextColor="#94a3b8"
                    />
                    <TouchableOpacity onPress={() => setShowConfirmPwd((p) => !p)} style={styles.eyeBtn}>
                      <Text style={styles.eyeText}>{showConfirmPwd ? '🙈' : '👁️'}</Text>
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.primaryBtn, busy && styles.disabledBtn]}
                  onPress={handleRequestOtp}
                  disabled={busy}
                  activeOpacity={0.85}
                >
                  {busy ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Change Password &amp; Send OTP</Text>
                  )}
                </TouchableOpacity>
              </View>
            )}

            {step === 'otp' && (
              <View style={styles.formGap}>
                <View style={styles.emailChip}>
                  <Text style={styles.emailChipLabel}>OTP sent to:</Text>
                  <Text style={styles.emailChipVal}>{email}</Text>
                </View>

                <View>
                  <Text style={styles.label}>Enter Password Reset OTP</Text>
                  <TextInput
                    style={[styles.input, styles.otpInput]}
                    value={otp}
                    onChangeText={setOtp}
                    keyboardType="number-pad"
                    maxLength={8}
                    placeholder="Enter 6-digit OTP"
                    placeholderTextColor="#94a3b8"
                  />
                </View>

                <TouchableOpacity
                  style={[styles.primaryBtn, { backgroundColor: '#059669' }, busy && styles.disabledBtn]}
                  onPress={handleVerifyAndReset}
                  disabled={busy}
                  activeOpacity={0.85}
                >
                  {busy ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text style={styles.primaryBtnText}>Verify OTP &amp; Reset Password</Text>
                  )}
                </TouchableOpacity>

                <View style={styles.secondaryRow}>
                  <TouchableOpacity onPress={handleRequestOtp} disabled={busy} style={styles.linkBtn}>
                    <Text style={styles.linkBtnText}>Resend OTP</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => setStep('form')} disabled={busy} style={styles.linkBtn}>
                    <Text style={[styles.linkBtnText, { color: '#64748b' }]}>Edit Password</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {step === 'done' && (
              <View style={styles.doneBox}>
                <Text style={styles.doneIcon}>✅</Text>
                <Text style={styles.doneTitle}>Password Updated!</Text>
                <Text style={styles.doneSub}>
                  Your password for {email} has been reset successfully.
                </Text>
                <TouchableOpacity style={styles.primaryBtn} onPress={handleBack} activeOpacity={0.85}>
                  <Text style={styles.primaryBtnText}>Back to Profile</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f1f5f9' },
  container: { padding: 16, gap: 16, paddingBottom: 40 },
  backBtn: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#ffffff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  backBtnText: { fontSize: 13, fontWeight: '800', color: '#334155' },
  heroCard: { borderRadius: 20, padding: 20 },
  heroBadge: { fontSize: 10.5, fontWeight: '900', color: '#38bdf8', letterSpacing: 1, marginBottom: 4 },
  heroTitle: { fontSize: 22, fontWeight: '900', color: '#ffffff' },
  heroSub: { fontSize: 13, color: '#cbd5e1', marginTop: 4, lineHeight: 19 },
  card: {
    backgroundColor: '#ffffff',
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 14,
  },
  formGap: { gap: 14 },
  label: {
    fontSize: 11.5,
    fontWeight: '800',
    color: '#334155',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14.5,
    color: '#0f172a',
    backgroundColor: '#f8fafc',
  },
  inputReadonly: { backgroundColor: '#f1f5f9', fontWeight: '700', color: '#1e293b' },
  pwdRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 12,
    backgroundColor: '#f8fafc',
  },
  pwdInput: { flex: 1, paddingHorizontal: 14, paddingVertical: 12, fontSize: 14.5, color: '#0f172a' },
  eyeBtn: { paddingHorizontal: 12, paddingVertical: 10 },
  eyeText: { fontSize: 16 },
  otpInput: { textAlign: 'center', fontSize: 20, fontWeight: '900', letterSpacing: 6 },
  emailChip: {
    backgroundColor: '#eff6ff',
    borderWidth: 1,
    borderColor: '#bfdbfe',
    borderRadius: 12,
    padding: 12,
  },
  emailChipLabel: { fontSize: 11, fontWeight: '700', color: '#3b82f6', textTransform: 'uppercase' },
  emailChipVal: { fontSize: 14, fontWeight: '800', color: '#1e40af', marginTop: 2 },
  primaryBtn: {
    backgroundColor: '#4f46e5',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  disabledBtn: { opacity: 0.6 },
  primaryBtnText: { color: '#ffffff', fontSize: 14.5, fontWeight: '800' },
  secondaryRow: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 4 },
  linkBtn: { paddingVertical: 6, paddingHorizontal: 4 },
  linkBtnText: { fontSize: 13, fontWeight: '800', color: '#4f46e5' },
  errorBox: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 10,
    padding: 12,
  },
  errorText: { color: '#b91c1c', fontSize: 13, fontWeight: '700' },
  infoBox: {
    backgroundColor: '#ecfdf5',
    borderWidth: 1,
    borderColor: '#a7f3d0',
    borderRadius: 10,
    padding: 12,
  },
  infoText: { color: '#047857', fontSize: 13, fontWeight: '700' },
  doneBox: { alignItems: 'center', gap: 10, paddingVertical: 10 },
  doneIcon: { fontSize: 42 },
  doneTitle: { fontSize: 20, fontWeight: '900', color: '#0f172a' },
  doneSub: { fontSize: 13.5, color: '#475569', textAlign: 'center', marginBottom: 6 },
});

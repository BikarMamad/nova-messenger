import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Globe, Moon, Sun, ArrowRight, ArrowLeft } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';
import { apiFetch, setAuthToken } from '../lib/api.ts';
import { getDict } from '../i18n.ts';
import type { Language, ThemeMode, UserSummary } from '../types.ts';

interface AuthViewProps {
  language: Language;
  theme: ThemeMode;
  onToggleLanguage: () => void;
  onToggleTheme: () => void;
  onAuthenticated: (token: string, user: UserSummary) => void;
}

type AuthMode = 'login' | 'register' | 'verify_otp' | 'recover';

const AUTH_BACKDROP = '/src/assets/images/nova_auth_backdrop_1798661167322.jpg';

export function AuthView({
  language,
  theme,
  onToggleLanguage,
  onToggleTheme,
  onAuthenticated,
}: AuthViewProps) {
  const t = getDict(language);
  const [mode, setMode] = useState<AuthMode>('login');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Register fields
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  // OTP / Recovery fields
  const [otpTarget, setOtpTarget] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpPreview, setOtpPreview] = useState<string | null>(null);
  const [otpStep, setOtpStep] = useState<'request' | 'verify'>('request');
  const [newPassword, setNewPassword] = useState('');
  const [pendingSession, setPendingSession] = useState<{ token: string; user: UserSummary } | null>(null);

  async function handleGoogleLogin() {
    setError('');
    setLoading(true);
    try {
      const cred = await signInWithGoogle();
      const idToken = await cred.user.getIdToken();
      const res = await fetch('/api/auth/firebase-sync', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { token?: string; user?: UserSummary; error?: string };
      if (!res.ok || !data.token || !data.user) {
        throw new Error(data.error || 'Google sign-in failed.');
      }
      setAuthToken(data.token);
      onAuthenticated(data.token, data.user);
    } catch (err) {
      const code = (err as { code?: string })?.code ?? '';
      if (code === 'auth/popup-blocked') {
        setError(
          language === 'fa'
            ? 'مرورگر پنجره ورود گوگل را مسدود کرد. لطفاً اجازه باز شدن پنجره را بدهید یا با ایمیل وارد شوید.'
            : 'Your browser blocked the Google sign-in popup. Allow popups or sign in with email and password.',
        );
      } else if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError(language === 'fa' ? 'ورود با گوگل لغو شد.' : 'Google sign-in was cancelled.');
      } else {
        setError(err instanceof Error ? err.message : 'Google sign-in was cancelled or failed.');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{ token: string; user: UserSummary }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      setAuthToken(data.token);
      onAuthenticated(data.token, data.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{
        token: string;
        user: UserSummary;
        otpRequired?: boolean;
        otpPreview?: string;
        deliveryConfigured?: boolean;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          displayName: displayName.trim(),
          username: username.trim(),
          email: email.trim(),
          phone: phone.trim() || undefined,
          password,
          language,
        }),
      });
      setAuthToken(data.token);
      setPendingSession({ token: data.token, user: data.user });
      setOtpTarget(email.trim().toLowerCase());
      setOtpPreview(data.otpPreview ?? null);
      if (data.otpRequired) {
        setMode('verify_otp');
        setNotice(
          data.deliveryConfigured
            ? 'We sent a 6-digit verification code to your email.'
            : 'Account created! Enter the verification code below (configure SMTP/SMS env vars for real external delivery).',
        );
      } else {
        onAuthenticated(data.token, data.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyEmailOtp(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await apiFetch('/api/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ target: otpTarget, purpose: 'verify_email', code: otpCode.trim() }),
      });
      if (pendingSession) {
        onAuthenticated(pendingSession.token, { ...pendingSession.user, emailVerified: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid code.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRequestRecoveryOtp(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch<{ otpPreview?: string; message: string }>('/api/auth/request-otp', {
        method: 'POST',
        body: JSON.stringify({ target: otpTarget.trim(), purpose: 'recovery' }),
      });
      setOtpPreview(data.otpPreview ?? null);
      setNotice(data.message);
      setOtpStep('verify');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send code.');
    } finally {
      setLoading(false);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await apiFetch('/api/auth/recover-password', {
        method: 'POST',
        body: JSON.stringify({
          target: otpTarget.trim(),
          code: otpCode.trim(),
          newPassword,
        }),
      });
      setNotice('Password updated. You can now sign in.');
      setMode('login');
      setOtpStep('request');
      setOtpCode('');
      setNewPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery failed.');
    } finally {
      setLoading(false);
    }
  }

  const ForwardIcon = language === 'fa' ? ArrowLeft : ArrowRight;

  return (
    <div className="min-h-dvh grid lg:grid-cols-2 bg-white dark:bg-[#0B1117] text-slate-900 dark:text-slate-100">
      {/* Visual architectural split panel */}
      <div className="hidden lg:flex relative overflow-hidden bg-slate-900 items-stretch">
        <img
          src={AUTH_BACKDROP}
          alt="Nova Messenger frosted architectural glass"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950/85 via-slate-900/35 to-slate-950/20 flex flex-col justify-between p-12 text-white">
          <div className="flex items-center gap-3">
            <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect width="32" height="32" rx="9" fill="rgba(255,255,255,0.16)" />
              <path d="M9 22V10L23 22V10" stroke="white" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="text-xl font-semibold tracking-tight">{t.appName}</span>
          </div>

          <div className="max-w-md space-y-4">
            <h1 className="text-4xl font-semibold tracking-tight leading-[1.15] [text-wrap:balance]">
              {language === 'fa'
                ? 'پیام‌رسانی مستقیم، شفاف و بدون وقفه.'
                : 'Clear, instant messaging built for real conversations.'}
            </h1>
            <p className="text-slate-200/90 text-[15px] leading-relaxed">
              {language === 'fa'
                ? 'گفتگوهای خصوصی رمزگذاری‌شده، گروه‌های تیمی، کانال‌های عمومی، استوری‌های ۲۴ ساعته و تماس صوتی و تصویری.'
                : 'Private chats with optional end-to-end encryption, moderated groups, broadcast channels, 24-hour stories, and direct audio & video calling.'}
            </p>
            <div className="pt-2 flex items-center gap-3 text-xs text-slate-300">
              <span>{language === 'fa' ? 'پشتیبانی کامل از فارسی' : 'English & Persian RTL'}</span>
              <span aria-hidden="true">·</span>
              <span>{language === 'fa' ? 'تماس WebRTC' : 'WebRTC Calling'}</span>
              <span aria-hidden="true">·</span>
              <span>{language === 'fa' ? 'PostgreSQL واقعی' : 'Real-Time Sync'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Form side */}
      <div className="flex flex-col min-h-dvh min-w-0">
        <header className="flex items-center justify-between gap-3 px-4 sm:px-10 pt-[max(1rem,env(safe-area-inset-top))] pb-4 border-b border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-2.5 lg:invisible">
            <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <rect width="32" height="32" rx="8" fill="var(--nova-accent)" />
              <path d="M9 22V10L23 22V10" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="font-semibold tracking-tight">{t.appName}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleLanguage}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Globe className="w-3.5 h-3.5" />
              {language === 'en' ? 'فارسی' : 'English'}
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 sm:px-10 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <div className="w-full max-w-sm space-y-6">
            <div className="space-y-1.5">
              <h2 className="text-2xl font-semibold tracking-tight">
                {mode === 'login' && t.signIn}
                {mode === 'register' && t.register}
                {mode === 'verify_otp' && t.verifyCode}
                {mode === 'recover' && t.recover}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">{t.tagline}</p>
            </div>

            {error && (
              <div className="px-3.5 py-2.5 text-sm rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300">
                {error}
              </div>
            )}

            {notice && (
              <div className="px-3.5 py-2.5 text-sm rounded-lg border border-sky-200 dark:border-sky-900/60 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-200">
                {notice}
              </div>
            )}

            {otpPreview && (mode === 'verify_otp' || (mode === 'recover' && otpStep === 'verify')) && (
              <div className="px-3.5 py-2.5 text-xs rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                <span>{language === 'fa' ? 'کد پیش‌نمایش توسعه:' : 'Dev preview code:'}</span>
                <span className="font-mono-num font-semibold text-sm tracking-widest">{otpPreview}</span>
              </div>
            )}

            {(mode === 'login' || mode === 'register') && (
              <>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleGoogleLogin}
                  className="w-full h-11 px-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#131B24] hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium flex items-center justify-center gap-2.5 transition-colors disabled:opacity-60"
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z"
                    />
                  </svg>
                  <span>{t.continueGoogle}</span>
                </button>

                <div className="flex items-center gap-3 text-xs text-slate-400">
                  <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
                  <span>{language === 'fa' ? 'یا' : 'or'}</span>
                  <div className="flex-1 h-px bg-slate-200 dark:bg-slate-800" />
                </div>
              </>
            )}

            {mode === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t.emailOrUsername}
                  </label>
                  <input
                    type="text"
                    required
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full h-11 px-3.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40 focus:border-[var(--nova-accent)]"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.password}</label>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        setNotice('');
                        setOtpStep('request');
                        setMode('recover');
                      }}
                      className="text-xs font-medium text-[var(--nova-accent)] hover:underline"
                    >
                      {t.forgotPassword}
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full h-11 ps-3.5 pe-10 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40 focus:border-[var(--nova-accent)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((s) => !s)}
                      className="absolute inset-y-0 end-0 px-3 text-slate-400 hover:text-slate-600"
                      aria-label="Toggle password visibility"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-11 px-4 rounded-lg text-sm font-medium text-white bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <span>{loading ? '...' : t.signIn}</span>
                  <ForwardIcon className="w-4 h-4" />
                </button>

                <p className="text-center text-sm text-slate-500 dark:text-slate-400">
                  {t.noAccount}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setNotice('');
                      setMode('register');
                    }}
                    className="font-medium text-[var(--nova-accent)] hover:underline"
                  >
                    {t.register}
                  </button>
                </p>
              </form>
            )}

            {mode === 'register' && (
              <form onSubmit={handleRegister} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.displayName}</label>
                    <input
                      type="text"
                      required
                      autoComplete="name"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className="w-full h-11 sm:h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.username}</label>
                    <input
                      type="text"
                      required
                      pattern="[a-zA-Z0-9_]{3,32}"
                      autoComplete="username"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="sara_k"
                      className="w-full h-11 sm:h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.email}</label>
                  <input
                    type="email"
                    required
                    autoComplete="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full h-11 sm:h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.phoneOptional}</label>
                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+1 555 0100"
                    className="w-full h-11 sm:h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.password}</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="8+ characters"
                    className="w-full h-11 sm:h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-11 px-4 rounded-lg text-sm font-medium text-white bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] transition-colors disabled:opacity-60"
                >
                  {loading ? '...' : t.register}
                </button>

                <p className="text-center text-sm text-slate-500 dark:text-slate-400">
                  {t.haveAccount}{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setNotice('');
                      setMode('login');
                    }}
                    className="font-medium text-[var(--nova-accent)] hover:underline"
                  >
                    {t.signIn}
                  </button>
                </p>
              </form>
            )}

            {mode === 'verify_otp' && (
              <form onSubmit={handleVerifyEmailOtp} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.otpCode}</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                    className="w-full h-12 px-4 text-center font-mono-num text-lg tracking-[0.4em] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] focus:outline-none focus:ring-2 focus:ring-[var(--nova-accent)]/40"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-11 rounded-lg text-sm font-medium text-white bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] transition-colors"
                >
                  {t.verifyCode}
                </button>
                <button
                  type="button"
                  onClick={() => pendingSession && onAuthenticated(pendingSession.token, pendingSession.user)}
                  className="w-full text-xs text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
                >
                  {language === 'fa' ? 'فعلاً رد شو و وارد برنامه شو' : 'Skip for now and continue'}
                </button>
              </form>
            )}

            {mode === 'recover' && (
              <form
                onSubmit={otpStep === 'request' ? handleRequestRecoveryOtp : handleResetPassword}
                className="space-y-4"
              >
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t.email} / {t.phoneOptional}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={otpStep === 'verify'}
                    value={otpTarget}
                    onChange={(e) => setOtpTarget(e.target.value)}
                    className="w-full h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24] disabled:opacity-60"
                  />
                </div>

                {otpStep === 'verify' && (
                  <>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.otpCode}</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        required
                        maxLength={6}
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ''))}
                        className="w-full h-11 px-3 text-center font-mono-num tracking-[0.35em] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.newPassword}</label>
                      <input
                        type="password"
                        autoComplete="new-password"
                        required
                        minLength={8}
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="w-full h-11 sm:h-10 px-3 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B24]"
                      />
                    </div>
                  </>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full h-11 rounded-lg text-sm font-medium text-white bg-[var(--nova-accent)] hover:bg-[var(--nova-accent-hover)] transition-colors"
                >
                  {otpStep === 'request' ? t.sendCode : t.resetPassword}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setNotice('');
                    setMode('login');
                  }}
                  className="w-full text-xs text-slate-500 hover:underline"
                >
                  {t.backToSignIn}
                </button>
              </form>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}

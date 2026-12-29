import { useState, useEffect } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { Header } from '../components/Header';
import { Footer } from '../components/Footer';
import { UsernameField } from '../components/UsernameField';
import { LocationField } from '../components/LocationField';
import { PasswordChangeForm } from '../components/PasswordChangeForm';
import { TwoFactorSection } from '../components/TwoFactorSection';
import { PasskeysSection } from '../components/PasskeysSection';
import { DeleteAccountSection } from '../components/DeleteAccountSection';
import { EmailChangeForm } from '../components/EmailChangeForm';
import { refreshSessionAfterEmailChange } from '../services/auth';
import { SharingControls } from '../components/SharingControls';
import { NewsletterPrompt } from '../components/NewsletterPrompt';
import { NotificationPreferences } from '../components/NotificationPreferences';
import { BandcampConnect } from '../components/BandcampConnect';
import { YourTips } from '../components/YourTips';
import { PageSkeleton } from '../components/PageSkeleton';
import { FormSkeleton } from '../components/LoadingSkeletons';
import { RATE_LIMIT_MESSAGE, isRateLimited } from '../utils/rateLimit';
import { ApiError, apiRequest } from '../services/api';

interface Settings {
  username: string | null;
  location: string | null;
  email: string;
  hasPassword: boolean;
  pendingEmailChange?: string | null;
}

export function SettingsPage() {
  const { session, isLoading: authLoading, signOut } = useAuth();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Bumped by Retry. A failed load leaves `settings` null, and the sections built from it are
  // replaced by a retry rather than rendered from defaults: an empty username field, no email,
  // and "Set password" for someone who has one all read as facts about the account.
  const [attempt, setAttempt] = useState(0);
  // Set when a new pending change starts or one is cancelled, so the banner tracks the
  // server without a refetch; the first load seeds it from the settings payload.
  const [pendingEmailChange, setPendingEmailChange] = useState<string | null>(null);
  // ?confirm_email=<token> arrives from the link in the confirmation email. The confirm
  // POST runs during load; the outcome renders as the banner below. The initial banner state
  // derives from this param, so any visit that arrives without the param starts with no
  // banner — and the param is cleared from the router once this load has handled it.
  const [searchParams, setSearchParams] = useSearchParams();
  const confirmToken = searchParams.get('confirm_email');
  const [confirmStatus, setConfirmStatus] = useState<'working' | 'success' | 'error' | null>(
    confirmToken ? 'working' : null,
  );
  const [confirmMessage, setConfirmMessage] = useState<string | null>(null);
  // ?delete_account=<token> arrives from the link in the deletion email. It only shows the last
  // step in DeleteAccountSection; nothing is sent until its button is pressed.
  const deletionParam = searchParams.get('delete_account');
  const [deletionToken, setDeletionToken] = useState(deletionParam);
  const [accountDeleted, setAccountDeleted] = useState(false);

  // Keyed on the user, not the session object: Supabase hands over a new session on every token
  // refresh (hourly, and on tab focus), and re-running this load drops the page back to its
  // skeleton — unmounting the email and password forms and whatever the fan was typing.
  const userId = session?.user?.id;

  useEffect(() => {
    if (authLoading) return;
    if (!session) return;

    async function loadSettings() {
      setLoading(true);
      setError(null);
      try {
        const data = await apiRequest<Settings>(session!.access_token, '/api/me/settings', {
          failureMessage: 'Failed to load settings',
        });
        setSettings(data);
        setPendingEmailChange(data.pendingEmailChange ?? null);
      } catch (e) {
        if (isRateLimited(e)) {
          setError(RATE_LIMIT_MESSAGE);
        } else {
          Sentry.captureException(e, { extra: { context: 'settings.loadSettings' } });
          setError('Failed to load settings. Please try again.');
        }
      }
      setLoading(false);
    }
    loadSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see userId above
  }, [userId, authLoading, attempt]);

  // Applying a confirmation link: POST the token, then drop it from the URL so a reload
  // or a shared link can't replay a used token — the banner below shows the outcome.
  useEffect(() => {
    if (authLoading || !session || !confirmToken) return;

    async function confirmChange() {
      try {
        const data = await apiRequest<{ email?: unknown }>(session!.access_token, '/api/me/email/confirm', {
          method: 'POST',
          body: { token: confirmToken },
          failureMessage: 'We could not confirm that email change. Start a new one below.',
        });
        const newEmail = typeof data.email === 'string' ? data.email : '';

        setConfirmStatus('success');
        setConfirmMessage(`Your email is now ${newEmail || 'updated'}. Sign-in and notification emails go to the new address.`);
        setPendingEmailChange(null);
        // Seed the new address straight away: the settings GET fired on mount may have
        // returned the pre-change address, and both "Signed in as" and the form's
        // duplicate check read settings.email. The session refresh below re-runs the
        // settings load, which keeps this honest (fix list item 4 on UNS-212).
        if (newEmail) {
          setSettings((prev) => (prev ? { ...prev, email: newEmail } : prev));
        }
        // Pick up a re-issued session so the JWT's email claim matches immediately. Best
        // effort: the held token stays valid until it expires, and AuthContext refreshes
        // it on the next authenticated call regardless.
        refreshSessionAfterEmailChange().then(refreshError => {
          if (refreshError && refreshError.error && refreshError.error !== 'Auth not configured') {
            Sentry.captureMessage(`Email-change session refresh failed: ${refreshError.error}`, {
              level: 'warning',
              tags: { context: 'settings.confirmEmailChange' },
            });
          }
        });
      } catch (e) {
        setConfirmStatus('error');
        if (isRateLimited(e)) {
          setConfirmMessage(RATE_LIMIT_MESSAGE);
        } else if (e instanceof ApiError) {
          setConfirmMessage(e.message);
        } else {
          Sentry.captureException(e, { extra: { context: 'settings.confirmEmailChange' } });
          setConfirmMessage('Network error while confirming. Try the link again.');
        }
      }
      // Drop the token from the URL — through the router, not history.replaceState, so the
      // router's location forgets it too. Otherwise a remount that still carries the used
      // token re-runs this POST and re-shows a stale (and now failing) banner (fix list
      // item 5 on UNS-212). With no token left the effect above returns early, so the burned
      // token is never posted twice; the outcome banner already holds this render's result.
      setSearchParams({}, { replace: true });
    }
    confirmChange();
  }, [session, authLoading, confirmToken, setSearchParams]);

  // Kept in state, not the address bar, where a shared link or a reload would carry it on. Only once
  // signed in: someone signed out takes the link through /login below.
  useEffect(() => {
    if (userId && deletionParam) setSearchParams({}, { replace: true });
  }, [userId, deletionParam, setSearchParams]);

  // Before the signed-out check: signing out is part of it, and would otherwise land on /login.
  if (accountDeleted) {
    return <Navigate to="/account-deleted" replace />;
  }

  if (!authLoading && !session) {
    const next = deletionParam && `/settings?delete_account=${encodeURIComponent(deletionParam)}`;
    return <Navigate to={next ? `/login?next=${encodeURIComponent(next)}` : '/login'} replace />;
  }

  if (authLoading || loading) {
    return (
      <PageSkeleton label="Loading your settings">
        <FormSkeleton sections={3} />
      </PageSkeleton>
    );
  }

  return (
    <div className="min-h-screen bg-bg-primary text-text-primary flex flex-col">
      <Header />

      <main className="flex-1 p-6">
        <div className="max-w-2xl mx-auto space-y-8">
          <h1 className="text-2xl font-bold">Settings</h1>

          {error && (
            <div className="notice notice-error p-4">
              {error}
            </div>
          )}

          {/* Email-change confirmation outcome. Shown for the visit the link opened; the
              Email section below is where the pending/new state lives afterwards. */}
          {confirmStatus !== null && (
            <div
              role="status"
              className={
                confirmStatus === 'success'
                  ? 'p-4 rounded-lg bg-green-500/10 border border-green-500/20 text-success text-sm'
                  : confirmStatus === 'error'
                    ? 'p-4 rounded-lg bg-red-500/10 border border-red-500/20 text-error text-sm'
                    : 'p-4 rounded-lg bg-bg-secondary border border-border text-text-muted text-sm'
              }
            >
              {confirmStatus === 'working' ? 'Confirming your email change…' : confirmMessage}
            </div>
          )}

          {!settings && (
            <section className="p-6 rounded-lg bg-bg-secondary border border-border space-y-3">
              <h2 className="text-lg font-semibold">Profile, email and password</h2>
              <p className="text-sm text-text-muted">
                These couldn't be loaded, so they're hidden rather than shown blank.
              </p>
              <button
                type="button"
                onClick={() => setAttempt(n => n + 1)}
                className="text-sm font-medium text-text-primary underline hover:no-underline"
              >
                Try again
              </button>
            </section>
          )}

          {/* Profile section */}
          {settings && (
          <section className="panel space-y-4">
            <h2 className="text-lg font-semibold">Profile</h2>
            <UsernameField
              currentUsername={settings.username}
              accessToken={session!.access_token}
              onSaved={(username) => setSettings(prev => prev ? { ...prev, username } : prev)}
            />
            <LocationField
              currentLocation={settings.location}
              accessToken={session!.access_token}
              onSaved={(location) => setSettings(prev => prev ? { ...prev, location } : prev)}
            />
          </section>
          )}

          {/* Public profile section */}
          <section className="panel space-y-4">
            <h2 className="text-lg font-semibold">Public profile</h2>
            <SharingControls />
          </section>

          {/* Bandcamp collection section. Labelled Beta (Brandon, 2026-11-06): it rides on
              Bandcamp's own Subsonic beta, which fails some collections outright. */}
          <section className="panel space-y-4">
            <h2 className="text-lg font-semibold">
              Bandcamp collection
              <span className="ml-2 align-middle inline-block rounded-full bg-fill-primary text-accent-foreground text-[0.7rem] font-bold uppercase tracking-wide px-2 py-0.5">
                Beta
              </span>
            </h2>
            <BandcampConnect />
          </section>

          {/* Tips this fan has left (`#tips`, the /tip/thanks deep link). Draws its own card, and
              renders nothing at all until there's a tip to show — which is nearly every account. */}
          <YourTips />

          {/* The one-time Lightbulbs On invitation, which used to sit on the signed-in home. It
              lands directly above Notifications because both are "which emails do I get" — and
              because a dismissible banner at the top of this page would compete with the
              email-change confirmation banner above. Renders nothing once dismissed or signed up,
              and keeps the `unstream` source tag so the Buttondown cohort stays continuous. */}
          <NewsletterPrompt email={session?.user?.email} source="unstream" />

          {/* Notifications section. The id is the anchor every notification email's opt-out
              footer links to (see subscriptionFooter in api/functions/notifications.ts). */}
          <section id="notifications" className="panel scroll-mt-24 space-y-4">
            <h2 className="text-lg font-semibold">Notifications</h2>
            <p className="text-sm text-text-muted">
              Emails about the artists you've saved.
            </p>
            <NotificationPreferences />
          </section>

          {/* Email section (UNS-212). Sits directly above the password fields, per the
              issue. Pending-change display lives inside the form so it refreshes in place. */}
          {settings && (
          <section id="email-change" className="panel scroll-mt-24 space-y-4">
            <h2 className="text-lg font-semibold">Email</h2>
            <EmailChangeForm
              accessToken={session!.access_token}
              currentEmail={settings.email}
              pendingEmail={pendingEmailChange}
              onPendingChange={setPendingEmailChange}
            />
          </section>
          )}

          {/* Password section */}
          {settings && (
          <section className="panel space-y-4">
            <h2 className="text-lg font-semibold">Password</h2>
            <PasswordChangeForm
              accessToken={session!.access_token}
              hasPassword={settings.hasPassword}
            />
          </section>
          )}

          {/* Passkeys: a way to sign in instead of a password, not a second step
              (docs/specs/passkey-sign-in-spec.md). */}
          <section id="passkeys" className="panel scroll-mt-24 space-y-4">
            <h2 className="text-lg font-semibold">Passkeys</h2>
            <PasskeysSection />
          </section>

          {/* Two-step verification. The id anchors the security nudge banner on
              /my-collection, which links here to encourage setup (see
              docs/specs/two-factor-auth-spec.md). */}
          <section id="two-step" className="panel scroll-mt-24 space-y-4">
            <h2 className="text-lg font-semibold">Two-step verification</h2>
            <TwoFactorSection />
          </section>

          <DeleteAccountSection
            accessToken={session!.access_token}
            email={session!.user?.email ?? ''}
            token={deletionToken}
            onTokenDone={() => setDeletionToken(null)}
            onDeleted={() => {
              setAccountDeleted(true);
              void signOut();
            }}
          />
        </div>
      </main>

      <Footer />
    </div>
  );
}

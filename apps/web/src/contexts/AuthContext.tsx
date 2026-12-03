import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import * as Sentry from '@sentry/react';
import { getSupabaseClient, handleSignInLink, type SignInLinkOutcome } from '../services/auth';
import { needsSecondFactor } from '../utils/mfa';
import { MfaChallengeGate } from '../components/MfaChallengeGate';
import { RATE_LIMIT_MESSAGE } from '../utils/rateLimit';
import { readPendingSave, clearPendingSave, type PendingSave } from '../services/pendingSave';

const ADMIN_EMAIL = 'info@kidlightbulbs.com';

export interface SavedArtist {
  artistId: string;
  name: string;
  slug: string;
  imageUrl?: string;
  notes?: string;
  addedAt: string;
  claimed?: boolean;
  /** Whether the fan has marked this artist as one they've actually supported. */
  supported?: boolean;
  supportedAt?: string;
}

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  isAdmin: boolean;
  isLoading: boolean;
  /**
   * What became of a sign-in link that opened this page: 'failed' when one arrived and nobody
   * is signed in (the page says why), 'extension' when it was the extension's to finish.
   */
  signInLink: SignInLinkOutcome;
  hasPassword: boolean;
  signOut: () => Promise<void>;
  signInWithMagicLink: (email: string) => Promise<void>;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  savedArtists: SavedArtist[];
  savedArtistIds: Set<string>;
  isArtistSaved: (artistId: string) => boolean;
  /** Resolves false when the server refused and the save was rolled back. */
  saveArtist: (artistId: string, notes?: string, artistName?: string, artistImageUrl?: string) => Promise<boolean>;
  /** Resolves false when the server refused and the removal was rolled back. */
  removeSavedArtist: (artistId: string) => Promise<boolean>;
  /** Mark a saved artist as supported, or take the mark off. Throws if the server refuses. */
  setArtistSupported: (artistId: string, supported: boolean) => Promise<void>;
  loadSavedArtists: (signal?: AbortSignal) => Promise<void>;
  artistsLoaded: boolean;
  /**
   * Set when the saved-artists load failed. `artistsLoaded` deliberately stays false in that
   * case — an empty list must never be presented as "you have saved nobody" when we simply
   * don't know — so consumers need this to tell a load in progress from one that gave up.
   */
  savedArtistsError: string | null;
  /**
   * A save requested before sign-in that failed once the session arrived. Kept (in storage too)
   * until it succeeds or the fan dismisses it; PendingSaveNotice offers the retry.
   */
  failedPendingSave: PendingSave | null;
  retryPendingSave: () => Promise<void>;
  dismissPendingSave: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * The server's own explanation of a rejected save/remove, for the Sentry report.
 *
 * Without it these reports said only "failed", which is what made a save that answered
 * 400 "Invalid artist slug format" on every single attempt look indistinguishable from a
 * flaky network. The status code goes on a tag so the issue page separates a client bug
 * (400) from an expired session (401) from a database outage (500) at a glance.
 */
async function describeFailure(response: Response): Promise<{ statusCode: number; serverError: string }> {
  let serverError = '(no body)';
  try {
    const body = await response.json();
    if (typeof body?.error === 'string') serverError = body.error;
  } catch {
    // A non-JSON body is itself worth seeing, but not worth failing the report over.
  }
  return { statusCode: response.status, serverError };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [signInLink, setSignInLink] = useState<SignInLinkOutcome>('none');
  const [savedArtists, setSavedArtists] = useState<SavedArtist[]>([]);
  const [savedArtistIds, setSavedArtistIds] = useState<Set<string>>(new Set());
  const [artistsLoaded, setArtistsLoaded] = useState(false);
  const [savedArtistsError, setSavedArtistsError] = useState<string | null>(null);

  // The auth listener below is installed once, so it cannot read `session` state:
  // that closure is pinned to the initial null forever, which is why the
  // "session ended unexpectedly" report has never fired a single time. A ref
  // holds the live value instead.
  const sessionRef = useRef<Session | null>(null);
  // Set while our own signOut() runs, so a deliberate sign-out isn't reported as
  // a session dropping out from under the user.
  const signingOutRef = useRef(false);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    // Supabase hands back a fresh Session object on every emission — tab focus,
    // cross-tab sync, token refresh — and its INITIAL_SESSION event lands right
    // after init() has already set an identical one. Setting state unconditionally
    // changed `session`'s *identity* each time, which re-fired every `[session]`
    // effect in the app: /settings refetched all six of its panels twice on a
    // single load, and repeat emissions spent the shared per-IP rate-limit budget
    // until the page 429'd on itself (Sentry UNSTREAM-WEB-12). Only a different
    // access token is a change worth propagating.
    function applySession(newSession: Session | null) {
      const tokenUnchanged = newSession?.access_token === sessionRef.current?.access_token;
      sessionRef.current = newSession;

      // The *user* propagates whether or not the token changed. Supabase fires
      // USER_UPDATED with fresh metadata on the same token — that's the event
      // updatePassword() produces when it sets has_password — so guarding this on the
      // token would leave `hasPassword` (line ~348) stale and the /settings password form
      // showing "Set password" to someone who had just set one. Safe to do unguarded because
      // nothing keys an *effect* on `user`: Header renders it, PasswordChangeForm reads a
      // derived boolean. It costs a render, not a refetch. `session` is the identity
      // that six /settings panels fetch on, and that's the one the guard below protects.
      setUser(newSession?.user ?? null);

      if (tokenUnchanged) return;

      setSession(newSession);
      // Clear saved artists on sign out. This has to stay inside the guard —
      // `new Set()` is a new identity every call, so running it on a no-op
      // emission would recreate exactly the churn above.
      if (!newSession) {
        setSavedArtists([]);
        setSavedArtistIds(new Set());
        setArtistsLoaded(false);
        setSavedArtistsError(null);
      }
    }

    async function init() {
      // A sign-in link is finished before anything reads the session, so a page never decides
      // "signed out" while its code is still being exchanged.
      const outcome = await handleSignInLink();
      // An existing session is untouched by a link that didn't work: opening a stale link must
      // not sign someone out.
      const { data } = await supabase!.auth.getSession();
      if (cancelled) return;
      if (data.session) applySession(data.session);
      setSignInLink(outcome === 'failed' && data.session ? 'none' : outcome);
      setIsLoading(false);
    }

    init();

    // Listen for auth state changes (sign in, sign out, token refresh)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, newSession) => {
      if (!cancelled) {
        const previous = sessionRef.current;
        if (newSession === null && previous !== null && !signingOutRef.current) {
          Sentry.captureMessage('Auth session ended unexpectedly', {
            level: 'warning',
            extra: {
              previousUserId: previous.user?.id,
              previousExpiry: previous.expires_at,
              // Whether the token was already past its expiry when it dropped
              // separates an ordinary expiry from a session vanishing early.
              expiredBeforeDrop: previous.expires_at
                ? previous.expires_at * 1000 < Date.now()
                : null,
            },
            tags: { context: 'auth.session', auth_event: event },
          });
        }
        applySession(newSession);
      }
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  const handleSignOut = useCallback(async () => {
    const supabase = getSupabaseClient();
    signingOutRef.current = true;
    try {
      if (supabase) {
        await supabase.auth.signOut();
      }
    } finally {
      signingOutRef.current = false;
    }
    setSavedArtists([]);
    setSavedArtistIds(new Set());
    // onAuthStateChange listener will clear session/user
  }, []);

  const handleSignInWithMagicLink = useCallback(async (email: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Auth not available');
    // This is the sign-up path for most fans (the save-artist prompt), so where the link lands
    // is their first impression. With no `emailRedirectTo` Supabase falls back to the Site URL,
    // which dropped new accounts on the home page with no sign they'd signed up. /login is the
    // redirect LoginPage already uses, and it forwards a session straight to /my-collection, where
    // WelcomeBanner greets them. The pending save survives the hop: it's applied from
    // localStorage on whichever page the session arrives.
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/login` },
    });
    if (error) {
      Sentry.captureMessage('Magic link sign-in failed', {
        level: 'warning',
        extra: { errorMessage: error.message, errorCode: error.status },
        tags: { context: 'auth.magicLink' },
      });
      throw error;
    }
  }, []);

  const handleSignInWithPassword = useCallback(async (email: string, password: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error('Auth not available');
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }, []);

  const isArtistSaved = useCallback((artistId: string) => savedArtistIds.has(artistId), [savedArtistIds]);

  const saveArtist = useCallback(async (artistId: string, notes?: string, artistName?: string, artistImageUrl?: string) => {
    if (!session) return false;

    // Skip if already saved (dedup). Reported as success: the artist is saved, which is what
    // the caller asked for.
    if (savedArtistIds.has(artistId)) return true;

    // Optimistic update
    setSavedArtistIds(prev => new Set(prev).add(artistId));

    try {
      const response = await fetch('/api/saved-artists', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ artistId, notes, name: artistName, imageUrl: artistImageUrl }),
      });

      if (response.ok) {
        const data = await response.json();
        setSavedArtists(prev => [...prev, data.savedArtist]);
        return true;
      } else {
        const { statusCode, serverError } = await describeFailure(response);
        Sentry.captureMessage('Save artist failed (rolled back)', {
          level: 'warning',
          extra: { artistId, artistName, hasSession: !!session, serverError },
          tags: { context: 'auth.saveArtist', status_code: String(statusCode) },
        });
        // Rollback on error: remove from both Set and array
        setSavedArtistIds(prev => {
          const next = new Set(prev);
          next.delete(artistId);
          return next;
        });
        setSavedArtists(prev => prev.filter(a => a.artistId !== artistId));
        return false;
      }
    } catch (e) {
      Sentry.captureException(e, { extra: { context: 'auth.saveArtist' } });
      Sentry.captureMessage('Save artist failed (rolled back)', {
        level: 'warning',
        extra: { artistId, artistName, hasSession: !!session },
        tags: { context: 'auth.saveArtist' },
      });
      // Rollback on network error
      setSavedArtistIds(prev => {
        const next = new Set(prev);
        next.delete(artistId);
        return next;
      });
      setSavedArtists(prev => prev.filter(a => a.artistId !== artistId));
      return false;
    }
  }, [session, savedArtistIds]);

  const removeSavedArtist = useCallback(async (artistId: string) => {
    if (!session) return false;

    // Snapshot for rollback
    const removedFromList = savedArtists.find(a => a.artistId === artistId);

    // Optimistic update: remove from both Set and array
    setSavedArtistIds(prev => {
      const next = new Set(prev);
      next.delete(artistId);
      return next;
    });
    setSavedArtists(prev => prev.filter(a => a.artistId !== artistId));

    try {
      const response = await fetch('/api/saved-artists', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ action: 'remove', artistId }),
      });

      if (!response.ok) {
        const { statusCode, serverError } = await describeFailure(response);
        Sentry.captureMessage('Remove artist failed (rolled back)', {
          level: 'warning',
          extra: { artistId, artistName: removedFromList?.name, hasSession: !!session, serverError },
          tags: { context: 'auth.removeSavedArtist', status_code: String(statusCode) },
        });
        // Rollback on error: restore both Set and array
        setSavedArtistIds(prev => new Set(prev).add(artistId));
        if (removedFromList) {
          setSavedArtists(prev => [...prev, removedFromList]);
        }
        return false;
      }
      return true;
    } catch (e) {
      Sentry.captureException(e, { extra: { context: 'auth.removeSavedArtist' } });
      Sentry.captureMessage('Remove artist failed (rolled back)', {
        level: 'warning',
        extra: { artistId, artistName: removedFromList?.name, hasSession: !!session },
        tags: { context: 'auth.removeSavedArtist' },
      });
      // Rollback on network error
      setSavedArtistIds(prev => new Set(prev).add(artistId));
      if (removedFromList) {
        setSavedArtists(prev => [...prev, removedFromList]);
      }
      return false;
    }
  }, [session, savedArtists]);

  /**
   * Mark a saved artist as supported, or take the mark off again.
   *
   * Lives here rather than on the dashboard because it mutates the list this context owns.
   * The dashboard used to keep its own copy of the saved artists and its own remove and
   * support handlers, which is how removing an artist there left `savedArtistIds` stale and
   * the save button on search results still showing saved for the rest of the session.
   *
   * Optimistic, and rolled back the same way save and remove are: the button records
   * something the fan already did, so it shouldn't sit spinning. It throws on failure so the
   * caller can say so — the two callers of save/remove above ignore failure by design, but a
   * support toggle that silently flips back needs to explain itself.
   */
  const setArtistSupported = useCallback(async (artistId: string, supported: boolean) => {
    if (!session) return;

    const previous = savedArtists.find(a => a.artistId === artistId);
    setSavedArtists(prev => prev.map(a =>
      a.artistId === artistId
        ? { ...a, supported, supportedAt: supported ? new Date().toISOString() : undefined }
        : a
    ));

    try {
      const response = await fetch('/api/saved-artists', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ action: supported ? 'support' : 'unsupport', artistId }),
      });

      if (!response.ok) {
        const { statusCode, serverError } = await describeFailure(response);
        Sentry.captureMessage('Set supported failed (rolled back)', {
          level: 'warning',
          extra: { artistId, supported, serverError },
          tags: { context: 'auth.setArtistSupported', status_code: String(statusCode) },
        });
        throw new Error(serverError);
      }

      const data = await response.json();
      setSavedArtists(prev => prev.map(a =>
        a.artistId === artistId
          ? { ...a, supported: data.savedArtist.supported, supportedAt: data.savedArtist.supportedAt }
          : a
      ));
    } catch (e) {
      setSavedArtists(prev => prev.map(a =>
        a.artistId === artistId
          ? { ...a, supported: previous?.supported, supportedAt: previous?.supportedAt }
          : a
      ));
      throw e;
    }
  }, [session, savedArtists]);

  // A save asked for while signed out (LoginInterstitial), resumed once a session exists. The
  // request is cleared only on a confirmed save; a failure stays stored and surfaces as
  // `failedPendingSave` with a retry. Attempted automatically once per signed-in user — the ref,
  // not clearing storage, is what stops a failing save from retrying on every render (a rollback
  // changes `saveArtist`'s identity, which would re-run this effect).
  const [failedPendingSave, setFailedPendingSave] = useState<PendingSave | null>(null);
  const pendingSaveAttemptedFor = useRef<string | null>(null);

  const retryPendingSave = useCallback(async () => {
    const pending = readPendingSave();
    if (!pending) {
      setFailedPendingSave(null);
      return;
    }
    const saved = await saveArtist(pending.artistId, pending.notes, pending.artistName, pending.artistImageUrl);
    if (saved) {
      clearPendingSave();
      setFailedPendingSave(null);
    } else {
      setFailedPendingSave(pending);
    }
  }, [saveArtist]);

  const dismissPendingSave = useCallback(() => {
    clearPendingSave();
    setFailedPendingSave(null);
  }, []);

  useEffect(() => {
    if (!session) {
      pendingSaveAttemptedFor.current = null;
      setFailedPendingSave(null);
      return;
    }
    if (pendingSaveAttemptedFor.current === session.user.id) return;
    pendingSaveAttemptedFor.current = session.user.id;
    retryPendingSave();
  }, [session, retryPendingSave]);

  const loadSavedArtists = useCallback(async (signal?: AbortSignal) => {
    if (!session) return;
    if (artistsLoaded) return;
    setSavedArtistsError(null);
    try {
      const response = await fetch('/api/saved-artists', {
        headers: { 'Authorization': `Bearer ${session.access_token}` },
        signal,
      });
      if (response.ok) {
        const data = await response.json();
        setSavedArtists(data.savedArtists || []);
        setSavedArtistIds(new Set((data.savedArtists || []).map((a: SavedArtist) => a.artistId)));
        setArtistsLoaded(true);
      } else {
        const { statusCode, serverError } = await describeFailure(response);
        Sentry.captureMessage('Dashboard saved-artists load failed', {
          level: 'warning',
          extra: { statusCode, hasSession: !!session, serverError },
          tags: { context: 'auth.loadSavedArtists', status_code: String(statusCode) },
        });
        setSavedArtistsError(
          statusCode === 429
            ? RATE_LIMIT_MESSAGE
            : "Couldn't load your saved artists."
        );
      }
    } catch (e) {
      if (signal?.aborted) return;
      Sentry.captureException(e, { extra: { context: 'auth.loadSavedArtists' } });
      console.error('Failed to load saved artists');
      setSavedArtistsError("Couldn't load your saved artists.");
    }
  }, [session, artistsLoaded]);

  const isAdmin = !!user?.email && user.email.toLowerCase() === ADMIN_EMAIL;
  const hasPassword = !!user?.user_metadata?.has_password;

  // Two-step verification: a session whose account has a verified factor but
  // that hasn't completed it (aal1) sees only the challenge screen, in place of
  // the whole app. That covers every way an aal1 session appears — password
  // sign-in, a magic-link click-through, a session issued before this shipped —
  // and nothing behind the gate is reachable until it lifts. Verifying reissues
  // the session at aal2 via onAuthStateChange, which re-runs this check. See
  // docs/specs/two-factor-auth-spec.md for the aal model.
  const secondFactorRequired = needsSecondFactor(session);

  return (
    <AuthContext.Provider value={{ session, user, isAdmin, isLoading, signInLink, hasPassword, signOut: handleSignOut, signInWithMagicLink: handleSignInWithMagicLink, signInWithPassword: handleSignInWithPassword, savedArtists, savedArtistIds, isArtistSaved, saveArtist, removeSavedArtist, setArtistSupported, loadSavedArtists, artistsLoaded, savedArtistsError, failedPendingSave, retryPendingSave, dismissPendingSave }}>
      {secondFactorRequired && session ? (
        <MfaChallengeGate session={session} onSignOut={handleSignOut} />
      ) : (
        children
      )}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue { // eslint-disable-line react-refresh/only-export-components -- the hook lives with its provider (94 files import it from here); the cost is a full reload, not a hot update, when this file is edited in dev
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

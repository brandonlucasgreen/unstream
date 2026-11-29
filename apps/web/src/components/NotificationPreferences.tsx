import { useState, useEffect, useCallback } from 'react';
import * as Sentry from '@sentry/react';
import { useAuth } from '../contexts/AuthContext';
import { RATE_LIMIT_MESSAGE, isRateLimited } from '../utils/rateLimit';
import { apiRequest } from '../services/api';
import { getArtistNav } from '../services/artistNav';

interface Preferences {
  newRelease: boolean;
  newPlatformLink: boolean;
  weeklyAnalyticsRecap: boolean;
  featuresAndTips: boolean;
}

const TOGGLES: { key: keyof Preferences; label: string; description: string }[] = [
  {
    key: 'newRelease',
    label: 'New releases',
    description: 'When an artist you saved puts out a new release.',
  },
  {
    key: 'newPlatformLink',
    label: 'New places to support',
    description: 'When an artist you saved adds a link to a new platform.',
  },
  {
    key: 'featuresAndTips',
    label: 'New Unstream features and tips',
    description: 'Occasional emails about what’s new in Unstream and how to get more out of it.',
  },
];

/**
 * The analytics recap (api/functions/analytics-recap.ts) goes only to verified artists, so its
 * switch shows only to an account the artist menu lists artists for: a fan would be offered a
 * switch for an email they can never get. The preference is still named weeklyAnalyticsRecap
 * from when it was weekly; renaming it would mean a migration for a word.
 */
const RECAP_TOGGLE: { key: keyof Preferences; label: string; description: string } = {
  key: 'weeklyAnalyticsRecap',
  label: 'Analytics recap',
  description: "Every four weeks, how your artist page did: views, link clicks and searches. Skipped when there's nothing to report.",
};

export function NotificationPreferences() {
  const { session, user } = useAuth();
  const [preferences, setPreferences] = useState<Preferences | null>(null);
  const [isArtist, setIsArtist] = useState(false);
  const [loading, setLoading] = useState(true);
  const [togglingKey, setTogglingKey] = useState<keyof Preferences | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchPreferences = useCallback(async () => {
    if (!session) return;
    try {
      const data = await apiRequest<Preferences>(session.access_token, '/api/me/notification-preferences', {
        failureMessage: 'Failed to fetch notification preferences',
      });
      setPreferences(data);
    } catch (e) {
      if (isRateLimited(e)) {
        setError(RATE_LIMIT_MESSAGE);
        return;
      }
      Sentry.captureException(e, { extra: { context: 'NotificationPreferences.fetchPreferences' } });
      setError('Failed to load notification preferences.');
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    fetchPreferences();
  }, [fetchPreferences]);

  // The artist menu's answer, asked once per session and shared with the header.
  const userId = user?.id;
  const accessToken = session?.access_token;
  useEffect(() => {
    if (!userId || !accessToken) return;
    let cancelled = false;
    getArtistNav(userId, accessToken).then(nav => {
      if (!cancelled) setIsArtist((nav?.artists.length ?? 0) > 0);
    });
    return () => { cancelled = true; };
  }, [userId, accessToken]);

  const toggles = isArtist ? [...TOGGLES, RECAP_TOGGLE] : TOGGLES;

  const handleToggle = async (key: keyof Preferences) => {
    if (!session || !preferences) return;
    const next = !preferences[key];
    setTogglingKey(key);
    setError(null);
    try {
      const data = await apiRequest<Preferences>(session.access_token, '/api/me/notification-preferences', {
        method: 'POST',
        body: { [key]: next },
        failureMessage: 'Failed to update notification preferences',
      });
      setPreferences(data);
    } catch (e) {
      Sentry.captureException(e, { extra: { context: 'NotificationPreferences.toggle', key } });
      setError(e instanceof Error ? e.message : 'Failed to update notification preferences.');
    } finally {
      setTogglingKey(null);
    }
  };

  if (loading) {
    return <p className="text-sm text-text-muted">Loading notification preferences…</p>;
  }

  if (!preferences) {
    return error ? <p className="text-sm text-error">{error}</p> : null;
  }

  return (
    <div className="space-y-3">
      {error && <p className="text-sm text-error">{error}</p>}
      {toggles.map(({ key, label, description }) => {
        const enabled = preferences[key];
        const busy = togglingKey === key;
        return (
          <div key={key} className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm text-text-primary">{label}</p>
              <p className="text-xs text-text-muted">{description}</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label={label}
              disabled={busy}
              onClick={() => handleToggle(key)}
              className={`shrink-0 mt-0.5 relative w-10 h-6 rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                enabled ? 'bg-accent-secondary' : 'bg-border'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                  enabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        );
      })}
    </div>
  );
}

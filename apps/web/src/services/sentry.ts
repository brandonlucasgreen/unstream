/**
 * Sentry configuration and initialization
 * 
 * DSN should be set via environment variable: VITE_SENTRY_DSN
 * Environment should be set via: VITE_SENTRY_ENV
 * App version should be set via: VITE_APP_VERSION
 */

import * as Sentry from '@sentry/react'

export { Sentry }

/**
 * True when an error is a page asking for a JS chunk its deploy no longer has.
 *
 * This is what a deploy does to an already-open tab. Pages are lazy-loaded
 * (`lazy(() => import('./pages/LoginPage.tsx'))` and friends in main.tsx), so the
 * chunk filename carries a content hash. A tab still running build N clicks a link,
 * requests `/assets/LoginPage-<oldHash>.js`, and build N+1 doesn't have that file, so
 * the import promise rejects — which React surfaces through the error boundary as
 * "Unstream hit an unexpected error".
 *
 * Each engine words it differently, hence the list. Two shapes of failure are in there
 * because the missing chunk has been served two ways. Today production returns a real
 * 404 for an unknown `/assets/*` path (verified 2026-08-23), and the browser reports
 * that as a failed fetch — Safari's "Importing a module script failed" and the Chrome
 * and Firefox wordings above it. The MIME clauses date from when Netlify's SPA
 * catch-all answered `200 text/html` in place of the chunk; they're kept because a
 * redirect change could bring that back, and because a tab caught by an older deploy
 * still reports the old wording.
 */
export function isStaleBuildAssetError(message: string): boolean {
  return (
    // Chrome / Edge
    message.includes('Failed to fetch dynamically imported module') ||
    // Firefox
    message.includes('error loading dynamically imported module') ||
    // Safari, when the fetch itself failed
    message.includes('Importing a module script failed') ||
    // Chromium, when the SPA catch-all serves index.html in place of the chunk
    message.includes('Expected a JavaScript module script') ||
    // WebKit's wording for the same MIME rejection: "'text/html' is not a valid
    // JavaScript MIME type." Different enough from the Chromium sentence above
    // that it needs its own clause — missing it meant every iOS visitor caught by
    // a deploy got the error screen instead of the reload.
    message.includes('is not a valid JavaScript MIME type') ||
    // Vite's preload helper, when a stylesheet for a route chunk is missing
    message.includes('Unable to preload CSS for')
  )
}

/**
 * True when an error came from a WebKit-to-native bridge script that something
 * outside our page injected into it.
 *
 * Sentry attributes these to us because the stack points at
 * `https://unstream.stream/:1` — but our document has no inline JavaScript
 * (`apps/web/index.html` loads the bundle and GoatCounter as external files, and
 * the og-metadata edge function adds no scripts), so line 1 of the document is
 * never our code. It's an in-app browser: iOS apps that open links in a WKWebView
 * inject their own script, which reports home over `window.webkit.messageHandlers`
 * and throws when that bridge isn't there — usually from a `pagehide` listener
 * firing after the webview has already torn it down. The frame names in those
 * traces (`sendDataToNative`, `sendPageHideMessage`) exist nowhere in this repo.
 *
 * Android in-app browsers do the same over a Java object bound with
 * `addJavascriptInterface`. Instagram's injects
 * `iabjs://navigation_performance_logger_android`, whose `beforeunload` listener
 * posts to that object; when the webview has already released it, Android WebView
 * throws "Error invoking postMessage: Java object is gone" (UNSTREAM-WEB-2S). Only
 * that bridge produces the phrase, so matching it can't swallow an error of ours.
 *
 * Nothing we ship causes it and nothing we ship can fix it, so it's noise. If
 * Unstream ever loads itself in a webview of its own (the Apple app is native
 * SwiftUI today, with no webview anywhere, and there is no Android app), delete
 * this filter — at that point it would be hiding a real bug.
 */
export function isInjectedNativeBridgeError(message: string): boolean {
  return message.includes('webkit.messageHandlers') || message.includes('Java object is gone')
}

/**
 * True when Supabase's auth lock error couldn't be built because something replaced
 * the page's global `Error`.
 *
 * Supabase auth refreshes the session on a timer, inside a cross-tab lock it asks for
 * with no wait. When another tab holds it, auth-js throws
 * `NavigatorLockAcquireTimeoutError` and catches it again by its `isAcquireTimeout`
 * flag — routine. Its constructor sets that flag on what `super()` returns, and a
 * real `Error` always accepts a new property. This message means the `Error` our
 * bundle extended wasn't the browser's: a script injected before ours (automation
 * tooling or an anti-fingerprinting extension) wrapped it to hand back non-extensible
 * objects. The constructor itself then throws, the TypeError has no
 * `isAcquireTimeout`, and it escapes the timer as an unhandled rejection.
 * Reproduced against auth-js 2.99.1 by wrapping `Error` that way; untouched, it
 * constructs fine. The first report (2026-10-02) had no breadcrumbs past Sentry's
 * init and an `Etc/Unknown` timezone, which is what headless browsers report.
 *
 * Both parts are required so an `isAcquireTimeout` failure for any other reason, or
 * a non-extensible object of our own, still reports.
 */
export function isTamperedErrorConstructorError(message: string): boolean {
  return message.includes('isAcquireTimeout') && message.toLowerCase().includes('not extensible')
}

/**
 * The exact wording each engine uses when a `fetch()` never produced a response.
 *
 * These are whole messages, not fragments — see `isDroppedRequestError` for why
 * that matters.
 */
const DROPPED_REQUEST_MESSAGES = [
  // Safari / WebKit — the wording behind the signed-in-page reports
  'Load failed',
  // Chrome / Edge
  'Failed to fetch',
  // Firefox
  'NetworkError when attempting to fetch resource.',
]

/**
 * True when an error is a request that never reached the server, or whose answer
 * never got back.
 *
 * The user went through a tunnel, closed the tab mid-request, or (on iOS Safari,
 * which is where most of these come from) backgrounded the page while a fetch was
 * still open and WebKit tore the connection down. Every caller already handles it:
 * ClaimedArtistsSection, for one, catches it and shows "Couldn't load your artist
 * profiles. Try refreshing." So the browser is telling us about someone's wifi, and
 * there is no code change that would make it stop.
 *
 * Matched with `endsWith` rather than `includes`, because the browser's phrasing
 * is a substring of messages we throw ourselves for a response that *did* arrive
 * with an error status — `Failed to fetch (500)`, `Failed to fetch embed`,
 * `Failed to fetch sharing status`. Those mean our API is broken and have to keep
 * reporting; only the bare browser message is dropped.
 *
 * A real outage — the API unreachable for everyone — is not what this hides: that
 * shows up in uptime and Netlify monitoring, where it isn't buried under one event
 * per flaky connection.
 */
export function isDroppedRequestError(message: string): boolean {
  const trimmed = message.trim()
  return (
    DROPPED_REQUEST_MESSAGES.some(wording => trimmed.endsWith(wording)) ||
    // A request we cancelled ourselves, and axios-era wording kept from the
    // filter this replaced. Neither phrase appears in an error we throw.
    trimmed.includes('AbortError') ||
    trimmed.includes('Network Error')
  )
}

/**
 * The text every filter below is matched against.
 *
 * Both sources are read because either one alone can be empty. Errors captured by
 * the global handler often arrive with no `originalException` — the injected-script
 * TypeError above is one of them — and then the message survives only on the event.
 * Reading one source would drop an error from a filter purely because of how it
 * happened to be captured, which is invisible and very annoying to debug.
 */
export function sentryErrorMessage(event: Sentry.ErrorEvent, hint?: Sentry.EventHint): string {
  return [
    hint?.originalException?.toString() || '',
    event.exception?.values?.[0]?.value || '',
  ].join(' ')
}

/** An address without its query string or fragment: the route, and nothing a person typed or was sent. */
export function stripQueryAndFragment(url: string): string {
  return url.split(/[?#]/)[0]
}

export function initSentry(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  const environment = import.meta.env.VITE_SENTRY_ENV || import.meta.env.MODE
  const version = import.meta.env.VITE_APP_VERSION || 'unknown'

  // Don't initialize Sentry if DSN is not set (e.g., local dev)
  if (!dsn) {
    console.warn('Sentry DSN not configured. Error reporting disabled.')
    return
  }

  // Validate DSN format
  if (!dsn.startsWith('https://')) {
    console.warn('Sentry DSN format invalid. Expected to start with https://')
  }

  Sentry.init({
    dsn,
    environment,
    release: version,

    // Basic React Router integration for context
    integrations: [],

    // Sample rate for error events (100% - capture all errors)
    tracesSampleRate: 0.0, // No performance monitoring by default
    profileSessionSampleRate: 0.0,

    // Don't send request data, cookies, or headers by default. Sentry v11 replaced
    // sendDefaultPii with dataCollection; this pins Sentry's documented v10-restrictive
    // baseline so the v11 "collect more by default" behavior change doesn't apply.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: {
        request: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
        response: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
      },
      httpBodies: [],
      urlQueryParams: { deny: ["forwarded", "-ip", "remote-", "via", "-user"] },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      graphQL: { document: false, variables: false },
    },

    // Breadcrumbs record each navigation and request by address. Sign-in tokens arrive in the
    // address's fragment (see beforeSend), so query strings and fragments are cut here too.
    beforeBreadcrumb(breadcrumb) {
      const data = breadcrumb.data
      if (data) {
        for (const key of ['from', 'to', 'url']) {
          if (typeof data[key] === 'string') data[key] = stripQueryAndFragment(data[key])
        }
      }
      return breadcrumb
    },

    // Keep the browser's own wording on a failed fetch. By default the SDK appends the host to
    // the error itself ("Failed to fetch (unstream.stream)"), and since v11 it does so for
    // relative addresses too, which is every call to our own /api. The code that tells a dropped
    // connection from a real failure matches the browser's exact message: isDroppedRequestError
    // above, and ArtistPage's load handler (UNSTREAM-WEB-33). Not 'report-only' either: that
    // still puts the host on the event isDroppedRequestError reads.
    enhanceFetchErrorMessages: false,

    // Filter out known non-critical errors
    beforeSend(event, hint) {
      // Don't send errors in development (let console handles it)
      if (import.meta.env.DEV) {
        return null
      }

      // A search puts the artist name in the URL (/?q=artist), and Sentry attaches the page URL
      // to every event. Strip the query string: the route is what makes an error diagnosable,
      // and zero-result searches already report themselves server-side with a deduplicated
      // `search_query` tag, which is a better signal than a stray URL on an unrelated crash.
      // The fragment goes too: a magic-link or password-recovery sign-in lands on
      // /login#access_token=…&refresh_token=…, and an error captured on that page would
      // otherwise send both tokens to Sentry.
      if (event.request?.url) {
        event.request.url = stripQueryAndFragment(event.request.url)
      }

      const errorMessage = sentryErrorMessage(event, hint)

      // Classified BEFORE the dropped-request filter so a stale-build failure can
      // never be mistaken for a transient network blip and dropped.
      if (isStaleBuildAssetError(errorMessage)) {
        event.tags = {
          ...event.tags,
          error_type: 'stale-build-asset',
          // Which route the user was trying to reach — the reason this shows up
          // as a login bug is that /login is one of the lazy-loaded routes.
          route: window.location.pathname,
        }
        event.extra = {
          ...event.extra,
          runningRelease: version,
          hasServiceWorker: !!navigator.serviceWorker?.controller,
        }
        // One issue for all of them, titled for what it actually is. Left to
        // group itself, every browser's wording becomes a separate issue and
        // none of the titles mention a deploy.
        event.fingerprint = ['stale-build-asset']
        return event
      }

      // Somebody else's script failing inside our page. Not our bug to fix.
      if (isInjectedNativeBridgeError(errorMessage)) {
        return null
      }

      // Somebody else's script replaced Error before ours loaded. Same story.
      if (isTamperedErrorConstructorError(errorMessage)) {
        return null
      }

      // Somebody's connection dropped mid-request. Handled in the UI already.
      if (isDroppedRequestError(errorMessage)) {
        return null
      }

      return event
    },
  })

  console.log('Sentry initialized (env: ' + environment + ')')
}

/**
 * Capture a test error for verification
 * Only works in development to avoid sending test errors to Sentry
 */
export function captureTestError(): void {
  if (!import.meta.env.DEV) {
    return
  }

  try {
    throw new Error(`[Sentry Test] This is a test error from ${import.meta.env.VITE_SENTRY_ENV || import.meta.env.MODE}. If you see this in Sentry, the setup worked!`)
  } catch (error) {
    Sentry.captureException(error)
  }
}

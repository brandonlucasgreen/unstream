// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { Sentry, initSentry } from '../../src/services/sentry';

/**
 * UNSTREAM-WEB-33. Sentry's SDK wraps `fetch`, and by default it rewrites the error of a
 * request that never got an answer: "Failed to fetch" becomes "Failed to fetch
 * (unstream.stream)". The checks that recognise a dropped connection compare against the
 * browser's own message, so the default switched them off without failing any test. These run
 * the real SDK with our real config, so the next change to its wording fails here instead.
 */

// Relative, as the app calls it. SDK v10 only rewrote absolute addresses; v11 does these too.
const ARTIST_PAGE_API = '/api/artist-page?slug=someone';

let browserMessage = '';

/** What a caller's `.catch` receives once the SDK has wrapped `fetch`. */
const failedFetch = (): Promise<Error> =>
  fetch(ARTIST_PAGE_API).then(
    () => { throw new Error('the stubbed fetch should have rejected'); },
    (error: Error) => error,
  );

/**
 * Whether the SDK would send this error, as `beforeSend` itself decides.
 *
 * The event is not hand-built: a one-off scope processor snapshots what a real
 * `captureException` produces — the finished event, exactly what `beforeSend` will
 * receive — and returns `null`, which drops the probe before any filtering or
 * transport runs. A change to `beforeSend` that starts reading a field a minimal
 * fixture happened to leave out now sees what the SDK actually builds, so it can't
 * silently pass the checks below.
 */
const sentToSentry = async (error: Error) => {
  let preparedEvent: Sentry.Event | undefined;
  Sentry.withScope(scope => {
    scope.addEventProcessor(event => {
      preparedEvent = event;
      return null;
    });
    Sentry.captureException(error);
  });
  // Processing resolves synchronously; the microtask keeps the snapshot honest if a
  // processor under us ever goes async. The expect is also the guard against a probe
  // that produced no event at all.
  await Promise.resolve();
  expect(preparedEvent?.exception?.values?.[0]?.value).toBe(error.message);
  return Sentry.getClient()!.getOptions().beforeSend!(
    preparedEvent as Sentry.ErrorEvent,
    { originalException: error },
  );
};

beforeAll(() => {
  // Before initSentry, so this is the function the SDK wraps and the one its own transport uses:
  // nothing here reaches the network.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError(browserMessage); }));
  vi.stubEnv('VITE_SENTRY_DSN', 'https://public@sentry.invalid/1');
  // beforeSend drops everything in development, which would make every case below pass.
  vi.stubEnv('DEV', false);
  initSentry();
});

afterEach(() => {
  Sentry.getClient()!.getOptions().enhanceFetchErrorMessages = false;
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a dropped connection, with the SDK running', () => {
  it.each([
    ['Chrome and Edge', 'Failed to fetch'],
    ['Safari', 'Load failed'],
    ['Firefox', 'NetworkError when attempting to fetch resource.'],
  ])('keeps the wording of %s, and is not reported', async (_browser, message) => {
    browserMessage = message;
    const error = await failedFetch();
    expect(error.message).toBe(message);
    expect(await sentToSentry(error)).toBeNull();
  });

  it("would be reported under the SDK's default, which is what these cases guard against", async () => {
    // Also proves the SDK did wrap the stub; if it hadn't, the cases above would pass for nothing.
    Sentry.getClient()!.getOptions().enhanceFetchErrorMessages = 'always';
    browserMessage = 'Failed to fetch';
    const error = await failedFetch();
    expect(error.message).toBe(`Failed to fetch (${window.location.host})`);
    expect(await sentToSentry(error)).not.toBeNull();
  });

  it('still reports an API response that came back with an error status', async () => {
    expect(await sentToSentry(new Error('Failed to fetch (500)'))).not.toBeNull();
  });
});

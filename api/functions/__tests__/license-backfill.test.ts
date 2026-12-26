// The license backfill: what it marks as done, what it leaves in the queue, and when it stops.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSourcesWithoutLicenseCheck: vi.fn(),
  countSourcesWithoutLicenseCheck: vi.fn(),
  persistSourceLicense: vi.fn(),
  safeFetch: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock('../db', () => ({
  getSourcesWithoutLicenseCheck: mocks.getSourcesWithoutLicenseCheck,
  countSourcesWithoutLicenseCheck: mocks.countSourcesWithoutLicenseCheck,
  persistSourceLicense: mocks.persistSourceLicense,
}));
vi.mock('../safe-fetch', () => ({ safeFetch: mocks.safeFetch, safeHostname: (url: string) => url }));
vi.mock('../../lib/sentry', () => ({
  withSentry: (handler: unknown) => handler,
  Sentry: { captureMessage: mocks.captureMessage, captureException: vi.fn() },
  initSentry: vi.fn(),
  isSentryInitialized: () => false,
}));

process.env.INTERNAL_FUNCTION_SECRET = 'secret';
process.env.URL = 'https://unstream.stream';
const { handler: background, licenseSourceUrl } = await import('../license-backfill-background');
const { handler: start } = await import('../license-backfill');

type Handler = (event: unknown, context: unknown) => Promise<{ statusCode: number; body?: string }>;
const call = (handler: unknown, secret = 'secret') => (handler as Handler)(
  { httpMethod: 'POST', headers: { authorization: `Bearer ${secret}` }, body: null, queryStringParameters: {}, path: '/', rawUrl: 'https://x/' }, {});

const page = (license: string) => `<script type="application/ld+json">${JSON.stringify({ datePublished: '06 Oct 2023', albumRelease: [], copyrightNotice: license })}</script>`;
const answer = (body: string, status = 200) => new Response(body, { status });
const source = (id: string, url = `https://a.bandcamp.com/album/${id}`, platform = 'bandcamp') => ({ id, platform, url });

async function run() {
  const result = call(background);
  await vi.runAllTimersAsync();
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.persistSourceLicense.mockResolvedValue(true);
  process.env.RELEASE_CATALOG_ENABLED = 'true';
});

describe('one batch', () => {
  it('stores what each page says, and marks a deleted page as read', async () => {
    mocks.getSourcesWithoutLicenseCheck.mockResolvedValue([source('one'), source('two')]);
    mocks.safeFetch.mockResolvedValueOnce(answer(page('Attribution'))).mockResolvedValueOnce(answer('', 404));
    await run();
    expect(mocks.persistSourceLicense.mock.calls).toEqual([['one', 'cc-by-4.0'], ['two', null]]);
    expect(mocks.captureMessage).not.toHaveBeenCalled();
  });

  it('leaves a page that did not answer in the queue', async () => {
    mocks.getSourcesWithoutLicenseCheck.mockResolvedValue([source('down'), source('slow'), source('ok')]);
    mocks.safeFetch.mockResolvedValueOnce(answer('', 503)).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(answer(page('Attribution')));
    await run();
    expect(mocks.persistSourceLicense.mock.calls).toEqual([['ok', 'cc-by-4.0']]);
  });

  it('stops at once when Bandcamp challenges us', async () => {
    mocks.getSourcesWithoutLicenseCheck.mockResolvedValue([source('one'), source('two')]);
    mocks.safeFetch.mockResolvedValue(answer('<script src="/_fs-ch-abc/x.js"></script>'));
    await run();
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
    expect(mocks.persistSourceLicense).not.toHaveBeenCalled();
    expect(mocks.captureMessage).toHaveBeenCalled();
  });

  it('marks a stray unreadable page as read, so the queue can reach zero', async () => {
    mocks.getSourcesWithoutLicenseCheck.mockResolvedValue([source('odd'), source('gone')]);
    mocks.safeFetch.mockResolvedValueOnce(answer('<html></html>')).mockResolvedValueOnce(answer('', 404));
    await run();
    expect(mocks.persistSourceLicense.mock.calls).toEqual([['gone', null], ['odd', null]]);
  });

  it('marks nothing as read when the markup looks changed', async () => {
    mocks.getSourcesWithoutLicenseCheck.mockResolvedValue(['1', '2', '3', '4', '5', '6'].map(id => source(id)));
    mocks.safeFetch.mockImplementation(async () => answer('<html></html>'));
    await run();
    expect(mocks.persistSourceLicense).not.toHaveBeenCalled();
    expect(mocks.captureMessage).toHaveBeenCalled();
  });

  it('does nothing without the secret or where cataloging is off', async () => {
    expect((await call(background, 'wrong')).statusCode).toBe(401);
    process.env.RELEASE_CATALOG_ENABLED = '';
    expect((await call(background)).statusCode).toBe(403);
    expect(mocks.getSourcesWithoutLicenseCheck).not.toHaveBeenCalled();
  });
});

describe('where it looks', () => {
  it('asks only the platform the source claims to be', () => {
    expect(licenseSourceUrl(source('x', 'https://evil.example/album/x'))).toBeNull();
    expect(licenseSourceUrl(source('x', 'https://a.bandcamp.com/album/x', 'mirlo'))).toBeNull();
    expect(licenseSourceUrl(source('x', 'https://mirlo.space/effter/release/spuria', 'mirlo')))
      .toBe('https://api.mirlo.space/v1/trackGroups/spuria?artistId=effter');
  });
});

describe('the half the workflow calls', () => {
  it('reports how many are left, and does not start a batch when there are none', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 202 }));
    mocks.countSourcesWithoutLicenseCheck.mockResolvedValueOnce(42).mockResolvedValueOnce(0);
    expect(JSON.parse((await call(start)).body!)).toEqual({ remaining: 42, started: true });
    expect(JSON.parse((await call(start)).body!)).toEqual({ remaining: 0, started: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockRestore();
  });

  it('fails when the count or the dispatch does', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 403 }));
    mocks.countSourcesWithoutLicenseCheck.mockResolvedValueOnce(null).mockResolvedValueOnce(5);
    expect((await call(start)).statusCode).toBe(503);
    expect((await call(start)).statusCode).toBe(502);
    fetchMock.mockRestore();
  });
});

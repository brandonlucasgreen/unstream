import { describe, it, expect, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getClient: vi.fn() }));
vi.mock('../db', () => ({ getClient: mocks.getClient }));

import { accountIsGone } from '../account-gone';

const answering = (getUserById: () => unknown) => mocks.getClient.mockReturnValue({ auth: { admin: { getUserById } } });

// Signing someone out over a hiccup would be worse than the failure it replaces.
describe('accountIsGone', () => {
  it('is true only when the auth server says there is no such user', async () => {
    answering(async () => ({ error: { status: 404, code: 'user_not_found' } }));
    expect(await accountIsGone('u')).toBe(true);
    answering(async () => ({ error: null }));
    expect(await accountIsGone('u')).toBe(false);
  });

  it('is false when it could not ask', async () => {
    answering(async () => ({ error: { status: 503 } }));
    expect(await accountIsGone('u')).toBe(false);
    answering(async () => { throw new Error('offline'); });
    expect(await accountIsGone('u')).toBe(false);
    mocks.getClient.mockReturnValue(null);
    expect(await accountIsGone('u')).toBe(false);
  });
});

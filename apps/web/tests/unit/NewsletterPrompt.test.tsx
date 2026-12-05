// @vitest-environment jsdom
// The one-time Lightbulbs On prompt. What matters here: an address the newsletter service turns
// down (invalid, blocked) is the visitor's to fix, so they read the reason and Sentry hears
// nothing; anything else is ours, so it is reported.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ captureException: vi.fn() }));
vi.mock('@sentry/react', () => ({ captureException: mocks.captureException }));

import { NewsletterPrompt } from 'src/components/NewsletterPrompt';

const mockFetch = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', mockFetch);
  try {
    localStorage.clear();
  } catch {
    // jsdom without storage: the prompt shows anyway.
  }
});
afterEach(() => cleanup());

function reply(status: number, body: unknown) {
  return Promise.resolve({ ok: status < 400, status, json: async () => body });
}

describe('NewsletterPrompt', () => {
  it('shows why a blocked address was turned down, without reporting it', async () => {
    mockFetch.mockReturnValue(reply(400, { error: "That address can't be signed up to the newsletter. Try a different one." }));
    render(<NewsletterPrompt email="fan@example.com" source="unstream" />);

    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));

    expect(await screen.findByText(/can't be signed up/i)).toBeTruthy();
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  it('reports a failure on our side', async () => {
    mockFetch.mockReturnValue(reply(502, { error: 'Something went wrong signing you up. Please try again.' }));
    render(<NewsletterPrompt email="fan@example.com" source="unstream" />);

    fireEvent.click(screen.getByRole('button', { name: 'Subscribe' }));

    expect(await screen.findByText(/something went wrong/i)).toBeTruthy();
    expect(mocks.captureException).toHaveBeenCalledOnce();
  });
});

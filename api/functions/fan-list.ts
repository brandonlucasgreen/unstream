// The artist plan's fan list: shared pieces (docs/specs/artist-plan-spec.md, "Fan list").
//
// A fan is on an artist's list only because they typed their address into that artist's own form
// and then confirmed it by email. Nothing fills a list from saves or any other data. Tokens travel
// only in the emails; the table keeps their SHA-256 hashes.

import { createHash, randomBytes } from 'node:crypto';
import { escapeHtml } from '../shared/html';
import { siteUrl } from './tips-http';

const EMAIL_REGEX = /^[^\s@]+@[^\s@.]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;

/** Trimmed and lower-cased, or null when it isn't an address. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_REGEX.test(email) ? email : null;
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A token as it arrives in a link: base64url, 43 characters for 32 bytes. */
export function isTokenShaped(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** How long before a pending address can be sent another confirmation email. */
export const CONFIRM_RESEND_MS = 10 * 60 * 1000;

export function confirmUrl(token: string): string {
  return `${siteUrl()}/fan-list/confirm?token=${encodeURIComponent(token)}`;
}

export function unsubscribeUrl(token: string): string {
  return `${siteUrl()}/fan-list/leave?token=${encodeURIComponent(token)}`;
}

/** The one-click unsubscribe endpoint mail clients POST to (RFC 8058). */
export function oneClickUnsubscribeUrl(token: string): string {
  return `${siteUrl()}/api/fan-list/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** The double opt-in email. From Unstream, about the artist, with nothing else in it. */
export function renderConfirmEmail(artistName: string, confirmToken: string, unsubscribeToken: string) {
  const confirm = confirmUrl(confirmToken);
  const leave = unsubscribeUrl(unsubscribeToken);
  const subject = `Confirm you want updates from ${artistName}`;
  const body = `You asked to join ${artistName}'s list on Unstream. Confirm it, and ${artistName} will see your address and can email you about their music.`;
  const ignore = "Didn't ask for this? Ignore this email and nothing happens.";
  const text =
    `${body}\n\nConfirm: ${confirm}\n\n${ignore}\n\n` +
    `—\nLeave ${artistName}'s list at any time: ${leave}`;
  const html =
    `<p>${escapeHtml(body)}</p>` +
    `<p><a href="${confirm}">Confirm and join the list</a></p>` +
    `<p>${escapeHtml(ignore)}</p>` +
    '<hr style="border:none;border-top:1px solid #e0e0e0;margin:32px 0 12px">' +
    `<p style="margin:0;font-size:12px;line-height:1.6;color:#666666">` +
    `Leave ${escapeHtml(artistName)}'s list at any time: <a href="${leave}">leave the list</a>.</p>`;
  return { subject, text, html };
}

// Who may ask the background service worker for what.
//
// Content scripts run inside pages on dozens of sites (every streaming service, and any site the
// listener adds), so a message from one is treated as that page's. They send only the messages
// below. Everything else the service worker answers (the session and its tokens, sign-out, play
// counting, release state) is for the extension's own pages. Until 2026-12-03 any content script
// could ask for the session, so a script running on a compromised site could take it.

/** The only messages a content script sends. */
const CONTENT_SCRIPT_MESSAGES = new Set(['MUSIC_DETECTED', 'MUSIC_STOPPED', 'AUTH_MAGIC_LINK_CALLBACK']);

/** Where a sign-in link lands (lib/supabase.js, SIGN_IN_REDIRECT). Only a script there hands over a code. */
const SIGN_IN_PAGE = 'https://unstream.stream/login';

/**
 * Whether the service worker may act on `message` from `sender` (a chrome.runtime.MessageSender).
 * `extensionId` and `extensionOrigin` are chrome.runtime.id and chrome.runtime.getURL('').
 */
export function isMessageAllowed(message, sender, extensionId, extensionOrigin) {
  if (!sender || sender.id !== extensionId) return false;
  const url = typeof sender.url === 'string' ? sender.url : '';

  // One of the extension's own pages: the popup.
  if (extensionOrigin && url.startsWith(extensionOrigin)) return true;

  if (!CONTENT_SCRIPT_MESSAGES.has(message?.type)) return false;
  if (message.type === 'AUTH_MAGIC_LINK_CALLBACK') {
    return url === SIGN_IN_PAGE || url.startsWith(`${SIGN_IN_PAGE}?`);
  }
  return true;
}

// Bridges a sign-in link opened on unstream.stream back into the extension.
// The extension can't receive the emailed link directly (it opens in whatever tab/app handles
// the user's email), so its sign-in links open https://unstream.stream/login?extension_sign_in=1
// with a one-time code added. This passes the page's address to the background service worker,
// which swaps the code for a session only if this extension asked for that link
// (handleMagicLinkCallback in lib/supabase.js).
// Runs at document_start so it reads the address before the web app's own sign-in handling
// removes the code from it.
const params = new URLSearchParams(window.location.search);
if (params.has('extension_sign_in') && params.has('code')) {
  try {
    if (chrome.runtime?.id) {
      chrome.runtime.sendMessage({ type: 'AUTH_MAGIC_LINK_CALLBACK', url: window.location.href });
    }
  } catch {
    // Extension context invalidated — ignore
  }
}

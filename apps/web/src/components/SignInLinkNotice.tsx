import { useAuth } from '../contexts/AuthContext';

/**
 * Says what happened to the sign-in link that opened this page, when it needs saying: nothing
 * when it worked or there was none.
 *
 * Sign-in links only work in the browser that asked for them (services/auth.ts says why), so the
 * likeliest failure is a link opened somewhere else, such as an email app's own browser.
 */
export function SignInLinkNotice() {
  const { signInLink, session } = useAuth();

  if (signInLink === 'failed' && !session) {
    return (
      <div className="notice notice-warning" role="status">
        That sign-in link didn’t work here. A link works once, within an hour, and only in the
        browser you asked for it in. Ask for a new one below, or open the link in that browser.
      </div>
    );
  }

  if (signInLink === 'extension') {
    return (
      <div className="notice notice-info" role="status">
        This link signs you in to the Unstream browser extension. Open the extension to carry on;
        you can close this tab. If the extension still asks you to sign in, open the link in the
        browser where you asked for it.
      </div>
    );
  }

  return null;
}

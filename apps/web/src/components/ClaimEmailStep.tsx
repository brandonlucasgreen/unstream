import { LegalConsent } from './LegalConsent';
import { NewsletterCheckbox } from './NewsletterCheckbox';

interface ClaimEmailStepProps {
  email: string;
  setEmail: (email: string) => void;
  loading: boolean;
  subscribe: boolean;
  setSubscribe: (subscribe: boolean) => void;
  onSubmit: (e: React.FormEvent) => void;
}

export function ClaimEmailStep({ email, setEmail, loading, subscribe, setSubscribe, onSubmit }: ClaimEmailStepProps) {
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div>
        <label htmlFor="email" className="block text-sm font-medium mb-1">
          Your email address
        </label>
        <input
          id="email"
          type="email"
          required
          value={email}
          onChange={e => setEmail(e.target.value)}
          placeholder="artist@example.com"
          className="field"
        />
      </div>
      <NewsletterCheckbox checked={subscribe} onChange={setSubscribe} />
      <button
        type="submit"
        disabled={loading}
        className="btn btn-primary w-full"
      >
        {loading ? 'Sending...' : 'Send sign-in link'}
      </button>
      <LegalConsent>
        You also confirm you're this artist, or authorized to act for them.
      </LegalConsent>
    </form>
  );
}

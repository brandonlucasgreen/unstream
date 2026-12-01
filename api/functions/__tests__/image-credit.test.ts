// Image credits (api/shared/image-credit.ts): how a credit, alt text or note the artist typed is
// tidied before it's stored.

import { describe, it, expect } from 'vitest';
import { cleanOneLine } from '../../shared/image-credit';

describe('cleanOneLine', () => {
  it('folds line breaks, clears on empty, and leaves alone on undefined', () => {
    expect(cleanOneLine(' Photo by\nJane ', 120, 'The credit')).toBe('Photo by Jane');
    expect(cleanOneLine('  ', 120, 'The credit')).toBeNull();
    expect(cleanOneLine(null, 120, 'The credit')).toBeNull();
    expect(cleanOneLine(undefined, 120, 'The credit')).toBeUndefined();
  });

  it('refuses what isn’t text or is too long', () => {
    expect(cleanOneLine(5, 120, 'The credit')).toEqual({ error: 'The credit must be text' });
    expect(cleanOneLine('x'.repeat(121), 120, 'The credit')).toEqual({ error: 'The credit must be 120 characters or fewer' });
  });
});

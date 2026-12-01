// Image credits (api/shared/image-credit.ts): which line of a release's Bandcamp credits is the
// cover's, and which credit a cover goes out with.

import { describe, it, expect } from 'vitest';
import { cleanOneLine, coverCreditFromCredits, effectiveArtworkCredit } from '../../shared/image-credit';

describe('coverCreditFromCredits', () => {
  it.each([
    ['Artwork by Jane Doe', 'Artwork by Jane Doe'],
    ['Cover art: Jane Doe', 'Cover art: Jane Doe'],
    ['Cover photo by Alex Kim / design by Sam Lee', 'Cover photo by Alex Kim / design by Sam Lee'],
    ['Illustration – Jane Doe', 'Illustration – Jane Doe'],
    ['Art by Jane Doe', 'Art by Jane Doe'],
    ['Album art by Jane Doe', 'Album art by Jane Doe'],
    ['Graphic design by Sam Lee', 'Graphic design by Sam Lee'],
    ['Cover: Jane Doe', 'Cover: Jane Doe'],
    ['• Artwork by Jane Doe', '• Artwork by Jane Doe'],
  ])('credits the cover from %j', (line, expected) => {
    expect(coverCreditFromCredits(`Written by the band\n${line}\nMastered by Sam`)).toBe(expected);
  });

  it.each([
    ['a band photo', 'Photo by Alex Kim'],
    ['a song covered', 'Track 5 is a cover of Heroes by David Bowie'],
    ['sound design', 'Sound design by Sam Lee'],
    ['a studio with "art" in its name', 'Recorded at Art Farm by Sam Lee'],
    ['a role with the name on the next line', 'Artwork by\nJane Doe'],
    ['the word "artist"', 'Artists: Jane Doe, Sam Lee'],
  ])('credits nobody for %s', (_, text) => {
    expect(coverCreditFromCredits(text)).toBeNull();
  });

  it('skips a line too long to be one credit rather than cutting it', () => {
    expect(coverCreditFromCredits(`Artwork by ${'Jane Doe, '.repeat(15)}and friends`)).toBeNull();
  });

  it('takes the first cover line, tidied', () => {
    expect(coverCreditFromCredits('Artwork by  Jane   Doe\r\nLayout by Sam Lee')).toBe('Artwork by Jane Doe');
  });

  it('is null for no credits at all', () => {
    expect(coverCreditFromCredits(null)).toBeNull();
    expect(coverCreditFromCredits('')).toBeNull();
  });
});

describe('effectiveArtworkCredit', () => {
  it('uses the artist’s own, then Bandcamp’s, and an emptied one means none', () => {
    expect(effectiveArtworkCredit('Cover by Jane', 'Artwork by Sam')).toBe('Cover by Jane');
    expect(effectiveArtworkCredit(null, 'Artwork by Sam')).toBe('Artwork by Sam');
    expect(effectiveArtworkCredit('', 'Artwork by Sam')).toBeNull();
    expect(effectiveArtworkCredit(null, null)).toBeNull();
  });
});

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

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
    ['a role whose next line is another credit', 'Artwork\nMastered by Sam Lee'],
    ['a role whose next line is a sentence', 'Artwork\nThanks so much to everyone who came out to the shows this year, you made it'],
    ['a paragraph that never credits the cover', 'Recorded by Sam Lee. Mixed by Alex Kim. Photos by Jo Park.'],
    ['the word "artist"', 'Artists: Jane Doe, Sam Lee'],
  ])('credits nobody for %s', (_, text) => {
    expect(coverCreditFromCredits(text)).toBeNull();
  });

  it.each([
    ['sentences', 'Recorded by Sam Lee at Home Studio. Mixed by Alex Kim. Artwork by Jane Doe.', 'Artwork by Jane Doe'],
    ['semicolons', 'Drums: Sam Lee; bass: Alex Kim; cover art: Jane Doe', 'cover art: Jane Doe'],
    ['bars', 'Mastered by Sam Lee | Artwork by Jane Doe | Thanks to everyone', 'Artwork by Jane Doe'],
    ['bullets', 'Mixed by Sam Lee • Layout by Jane Doe', 'Layout by Jane Doe'],
  ])('finds the cover’s credit among others on one line, split by %s', (_, text, expected) => {
    expect(coverCreditFromCredits(text)).toBe(expected);
  });

  it('keeps only the cover’s part of a line that goes on to other credits', () => {
    expect(coverCreditFromCredits('Artwork by Jane Doe. Mixed by Sam Lee.')).toBe('Artwork by Jane Doe');
    expect(coverCreditFromCredits('Recorded by Sam Lee / Artwork by Jane Doe')).toBe('Artwork by Jane Doe');
  });

  it('doesn’t split a name at its initials', () => {
    expect(coverCreditFromCredits('Artwork by J. R. Smith')).toBe('Artwork by J. R. Smith');
    expect(coverCreditFromCredits('Mixed by Sam Lee. Artwork by J. R. Smith.')).toBe('Artwork by J. R. Smith');
  });

  it.each([
    ['Artwork by\nJane Doe', 'Artwork by Jane Doe'],
    ['Artwork\nJane Doe', 'Artwork: Jane Doe'],
    ['Cover art:\nJane Doe', 'Cover art: Jane Doe'],
    ['Cover\nJane Doe', 'Cover: Jane Doe'],
  ])('reads a role with the name on the line below it: %j', (text, expected) => {
    expect(coverCreditFromCredits(`Written by the band\n${text}\nMastered by Sam Lee`)).toBe(expected);
  });

  it('keeps only the cover’s credit from a real-sized credits block', () => {
    const credits = [
      'released March 3, 2023',
      '',
      'All songs written by Kid Lightbulbs.',
      'Brandon Green: vocals, guitars, synths',
      'Sam Lee: drums on tracks 2, 4 and 7',
      'Recorded at Home Studio, Brooklyn. Mixed by Alex Kim. Mastered by Jo Park at Sterling Sound.',
      'Front cover photo by Jane Doe / layout by Sam Lee',
      'Track 5 is a cover of Heroes by David Bowie.',
      'Thank you to everyone who came to the shows.',
    ].join('\n');
    expect(coverCreditFromCredits(credits)).toBe('Front cover photo by Jane Doe / layout by Sam Lee');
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

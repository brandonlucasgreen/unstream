import { describe, it, expect } from 'vitest';
import { avatarImageUrl, filterArtists as filterPlain, groupByLetter, makeSearchable, searchKey } from 'src/components/ArtistIndexPageUtils';

const artist = (name: string) => ({ slug: name.toLowerCase().replace(/\W+/g, '-'), name, imageUrl: null });
const names = (list: { name: string }[]) => list.map(a => a.name);
const filterArtists = (list: ReturnType<typeof artist>[], query: string) => filterPlain(makeSearchable(list), query);

describe('searchKey', () => {
  it('ignores case, accents and punctuation', () => {
    expect(searchKey('Björk!')).toBe('bjork');
    expect(searchKey('  AC/DC ')).toBe('acdc');
    expect(searchKey('Kid   Lightbulbs')).toBe('kid lightbulbs');
  });

  it('keeps letters from other scripts instead of reducing them to nothing', () => {
    expect(searchKey('坂本 龍一')).toBe('坂本 龍一');
  });
});

describe('filterArtists', () => {
  const all = [artist('Björk'), artist('Kid Lightbulbs'), artist('The Beths'), artist('Zola')];

  it('finds a name typed without its accents, in any case, from anywhere in it', () => {
    expect(names(filterArtists(all, 'bjork'))).toEqual(['Björk']);
    expect(names(filterArtists(all, 'LIGHT'))).toEqual(['Kid Lightbulbs']);
    expect(names(filterArtists(all, 'kid light'))).toEqual(['Kid Lightbulbs']);
  });

  it('treats "The" as optional on either side', () => {
    expect(names(filterArtists(all, 'beths'))).toEqual(['The Beths']);
    expect(names(filterArtists(all, 'the beths'))).toEqual(['The Beths']);
    expect(names(filterArtists(all, 'the kid lightbulbs'))).toEqual(['Kid Lightbulbs']);
  });

  it('matches within words but not across the gap between them', () => {
    const list = [artist('Eth Eonel'), artist('Lenny and the D')];
    expect(names(filterArtists(list, 'the'))).toEqual(['Lenny and the D']);
  });

  it('returns everyone for an empty or punctuation-only query, and nobody for a miss', () => {
    expect(names(filterArtists(all, '  '))).toEqual(names(all));
    expect(names(filterArtists(all, '!!'))).toEqual(names(all));
    expect(filterArtists(all, 'radiohead')).toEqual([]);
  });
});

describe('groupByLetter', () => {
  it('groups A to Z, files accented initials under their letter and everything else under # last', () => {
    const groups = groupByLetter([artist('2 Chainz'), artist('Ólafur Arnalds'), artist('Beths'), artist('Alvvays')]);
    expect(groups.map(g => g.letter)).toEqual(['A', 'B', 'O', '#']);
    expect(names(groups[2].artists)).toEqual(['Ólafur Arnalds']);
  });
});

describe('avatarImageUrl', () => {
  it('asks YouTube for the size the photo is drawn at, keeping its options', () => {
    expect(avatarImageUrl('https://yt3.googleusercontent.com/abc-DEF=s900-c-k-c0x00ffffff-no-rj'))
      .toBe('https://yt3.googleusercontent.com/abc-DEF=s72-c-k-c0x00ffffff-no-rj');
    expect(avatarImageUrl('https://yt3.ggpht.com/ytc/xyz=s800')).toBe('https://yt3.ggpht.com/ytc/xyz=s72');
  });

  it("asks Bandcamp for its 100px square instead of the 300px one", () => {
    expect(avatarImageUrl('https://f4.bcbits.com/img/0020718458_23.jpg')).toBe('https://f4.bcbits.com/img/0020718458_3.jpg');
    expect(avatarImageUrl('https://f4.bcbits.com/img/0012682015_21.jpg')).toBe('https://f4.bcbits.com/img/0012682015_3.jpg');
  });

  it("asks Mirlo for its 120px version, keeping the cache-busting query", () => {
    expect(avatarImageUrl('https://cdn.mirlo.space/file/mirlo-images/73c1-x600.webp?1793730999604'))
      .toBe('https://cdn.mirlo.space/file/mirlo-images/73c1-x120.webp?1793730999604');
  });

  it('leaves every other host alone', () => {
    for (const url of [
      'https://artist-avatars.s3.us-east-005.backblazeb2.com/db85-x600.webp',
      'https://example.com/photo=s900.jpg',
    ]) {
      expect(avatarImageUrl(url)).toBe(url);
    }
  });
});

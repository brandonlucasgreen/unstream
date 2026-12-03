import { describe, it, expect } from 'vitest';
import {
  cleanDiscogsUrl,
  isMastodonInstance,
  isOnDomain,
  isPeerTubeInstance,
  parseSocialUrl,
} from '../../../../api/search/enrichment';

// The bug these guard: instance matching used substring-of-the-whole-URL, and the
// instance list contains short domains like "c.im". A Wix asset URL whose
// URL-encoded query string contained "...%2C.imageEncoding..." matched "c.im" and
// shipped as an artist's "Mastodon profile". Matching must be by hostname.

describe('isMastodonInstance', () => {
  it('matches a profile on a known instance', () => {
    expect(isMastodonInstance('https://mastodon.social/@artist')).toBe(true);
    expect(isMastodonInstance('https://c.im/@someone')).toBe(true);
  });

  it('matches subdomains of a known instance', () => {
    expect(isMastodonInstance('https://media.mastodon.social/whatever')).toBe(true);
  });

  it('rejects URLs that merely contain an instance name as a substring', () => {
    // The actual Wix asset URL bug: "%2C.imageEncodingAVIF" contains "c.im".
    expect(isMastodonInstance(
      'https://siteassets.parastorage.com/pages/thunderbolt?experiments=.dynamicslots%2c.imageencodingavif'
    )).toBe(false);
    // A domain that ends with the instance string without being a subdomain.
    expect(isMastodonInstance('https://public.im/@x')).toBe(false);
    expect(isMastodonInstance('https://notmastodon.social.example.com/@x')).toBe(false);
  });

  it('rejects unparseable URLs', () => {
    expect(isMastodonInstance('not a url')).toBe(false);
  });
});

describe('isPeerTubeInstance', () => {
  it('matches a known instance by hostname', () => {
    expect(isPeerTubeInstance('https://tilvids.com/c/channel')).toBe(true);
  });

  it('rejects substring-only matches', () => {
    expect(isPeerTubeInstance('https://example.com/?ref=tilvids.com')).toBe(false);
  });
});

describe('parseSocialUrl', () => {
  it('still classifies mainstream platforms', () => {
    expect(parseSocialUrl('https://www.instagram.com/artist')?.platform).toBe('instagram');
    expect(parseSocialUrl('https://bsky.app/profile/artist')?.platform).toBe('bluesky');
  });

  it('classifies known Mastodon instances by hostname only', () => {
    expect(parseSocialUrl('https://mastodon.art/@artist')?.platform).toBe('mastodon');
    expect(parseSocialUrl(
      'https://siteassets.parastorage.com/x?y=%2c.imageencodingavif'
    )).toBeNull();
  });
});

// Discogs' urls field is free text. These are the shapes found in artist_links on 2026-11-13,
// each stored verbatim and rendered as a broken relative link.
describe('cleanDiscogsUrl', () => {
  it.each([
    ['Facebook - https://www.facebook.com/timstaffell/', 'https://www.facebook.com/timstaffell/'],
    ['Instagram: https://www.instagram.com/FishinaBirdcage', 'https://www.instagram.com/FishinaBirdcage'],
    ['facebook page: https://www.facebook.com/Ezzy000', 'https://www.facebook.com/Ezzy000'],
    ['Twitter - https://www.instagram.com/888theband/', 'https://www.instagram.com/888theband/'],
    ['instagram.com/fumurolls', 'https://instagram.com/fumurolls'],
    ['  https://www.tiktok.com/@hotmulligan  ', 'https://www.tiktok.com/@hotmulligan'],
  ])('reads %j as %j', (raw, expected) => {
    expect(cleanDiscogsUrl(raw)).toBe(expected);
  });

  it('gives up on text with no address in it', () => {
    expect(cleanDiscogsUrl('see my website')).toBeNull();
    expect(cleanDiscogsUrl('')).toBeNull();
  });

  it('classifies the cleaned address, not the label in front of it', () => {
    expect(parseSocialUrl(cleanDiscogsUrl('Twitter - https://www.instagram.com/888theband/')!)).toEqual({
      platform: 'instagram',
      url: 'https://www.instagram.com/888theband/',
    });
  });
});

// A link is a platform's when its HOST is that platform's, not when the platform's domain
// appears somewhere in the address. The substring version put any page whose address mentioned
// "patreon.com" on an artist's card as their Patreon.
describe('parseSocialUrl reads the hostname', () => {
  it('still recognises real platform links, on a subdomain too', () => {
    expect(parseSocialUrl('https://www.patreon.com/kidlightbulbs')).toEqual({ platform: 'patreon', url: 'https://www.patreon.com/kidlightbulbs' });
    expect(parseSocialUrl('https://ko-fi.com/kidlightbulbs')?.platform).toBe('kofi');
    expect(parseSocialUrl('https://m.youtube.com/@kidlightbulbs')?.platform).toBe('youtube');
    expect(parseSocialUrl('https://youtu.be/abc')?.platform).toBe('youtube');
    expect(parseSocialUrl('https://kidlightbulbs.bsky.social')?.platform).toBe('bluesky');
  });

  it('does not take a page that only mentions a platform for that platform', () => {
    expect(parseSocialUrl('https://attacker.example/pay?x=patreon.com')).toBeNull();
    expect(parseSocialUrl('https://attacker.example/ko-fi.com/artist')).toBeNull();
    expect(parseSocialUrl('https://patreon.com.attacker.example/artist')).toBeNull();
    expect(parseSocialUrl('https://notinstagram.com/artist')).toBeNull();
    expect(parseSocialUrl('https://bluesky-fans.example/artist')).toBeNull();
  });

  it('never classifies a link that is not http(s)', () => {
    expect(parseSocialUrl('javascript://patreon.com/%0aalert(1)')).toBeNull();
    expect(isOnDomain('ftp://patreon.com/x', ['patreon.com'])).toBe(false);
    expect(isOnDomain('not a url', ['patreon.com'])).toBe(false);
  });
});

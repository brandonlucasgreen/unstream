import { describe, it, expect } from 'vitest';
import { sanitizeEmbed } from '../artist-profile';

// A rejected embed used to be saved as null and reported as a success, so a
// pasted Faircamp/unsupported embed silently vanished on reload. These pin
// down: trusted platforms still pass, an artist's own linked domain (e.g. a
// self-hosted Faircamp site) is now accepted, and everything else is still
// rejected rather than silently accepted.

describe('sanitizeEmbed', () => {
  it('accepts a Bandcamp embed', () => {
    const html = '<iframe style="border: 0; width: 350px; height: 470px;" src="https://bandcamp.com/EmbeddedPlayer/album=123/size=large/" seamless></iframe>';
    expect(sanitizeEmbed(html)).toContain('src="https://bandcamp.com/EmbeddedPlayer/album=123/size=large/"');
  });

  it('accepts a Spotify embed', () => {
    const html = '<iframe src="https://open.spotify.com/embed/track/abc123" width="100%" height="152"></iframe>';
    expect(sanitizeEmbed(html)).toContain('open.spotify.com');
  });

  it('rejects a self-hosted domain with no owned-link match', () => {
    const html = '<iframe src="https://cult.example-artist.com/embed/release/"></iframe>';
    expect(sanitizeEmbed(html)).toBeNull();
  });

  it('accepts a self-hosted domain that matches one of the artist\'s own links', () => {
    const html = '<iframe src="https://cult.example-artist.com/embed/release/"></iframe>';
    expect(sanitizeEmbed(html, ['cult.example-artist.com'])).toContain('cult.example-artist.com');
  });

  it('does not let an owned hostname bypass the https requirement', () => {
    const html = '<iframe src="http://cult.example-artist.com/embed/release/"></iframe>';
    expect(sanitizeEmbed(html, ['cult.example-artist.com'])).toBeNull();
  });

  it('rejects an unrelated domain even when the artist owns other links', () => {
    const html = '<iframe src="https://evil.example.com/x"></iframe>';
    expect(sanitizeEmbed(html, ['cult.example-artist.com'])).toBeNull();
  });

  it('returns null for empty input without throwing', () => {
    expect(sanitizeEmbed(null)).toBeNull();
    expect(sanitizeEmbed('')).toBeNull();
    expect(sanitizeEmbed('   ')).toBeNull();
  });

  it('returns null when there is no iframe tag at all', () => {
    expect(sanitizeEmbed('https://bandcamp.com/EmbeddedPlayer/album=123/')).toBeNull();
  });

  // A pasted style used to be copied through whole, so position:fixed and a z-index made the
  // embed cover the artist page with whatever the embedded site showed.
  it('keeps sizing and border from a pasted style and drops positioning', () => {
    const html = '<iframe style="position:fixed; inset:0; z-index:99999; border: 0; width: 100%; height: 120px;" src="https://bandcamp.com/EmbeddedPlayer/album=1/"></iframe>';
    const out = sanitizeEmbed(html) ?? '';
    expect(out).toContain('style="border: 0; width: 100%; height: 120px"');
    expect(out).not.toContain('position');
    expect(out).not.toContain('z-index');
    expect(out).not.toContain('inset');
  });

  it('drops a style value that carries a function', () => {
    const html = '<iframe style="width: calc(100vw); height: 120px" src="https://bandcamp.com/EmbeddedPlayer/album=1/"></iframe>';
    expect(sanitizeEmbed(html)).toContain('style="height: 120px"');
  });

  // The embed is set as HTML in the browser, so the address that matters is the one the browser
  // decodes. `&sol;` is "/" there, which turned an attacker's host into "a Bandcamp host" for a
  // check that read the attribute as text (2026-12-03 audit).
  it('rejects a host that only looks allowed until the browser decodes an entity', () => {
    for (const entity of ['&sol;', '&quest;', '&bsol;', '&num;', '&#47;', '&#x2f;']) {
      const html = `<iframe src="https://evil.example${entity}.bandcamp.com/x"></iframe>`;
      expect(sanitizeEmbed(html), entity).toBeNull();
    }
    expect(sanitizeEmbed('<iframe src="https://user:pw@bandcamp.com/x"></iframe>')).toBeNull();
  });

  it('writes the parsed address back out escaped, so entities in a path stay literal', () => {
    const html = '<iframe src="https://bandcamp.com/EmbeddedPlayer/x&sol;y?a=1&b=2"></iframe>';
    const out = sanitizeEmbed(html);
    expect(out).toContain('src="https://bandcamp.com/EmbeddedPlayer/x&amp;sol;y?a=1&amp;b=2"');
  });

  it('gives the same result when its own output is sanitized again (the read path does that)', () => {
    const html = '<iframe src="https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/1&color=%23ff5500" width="100%" height="166" allow="autoplay"></iframe>';
    const once = sanitizeEmbed(html);
    expect(once).toContain('&amp;color=%23ff5500');
    expect(sanitizeEmbed(once)).toBe(once);
  });

  it('keeps only playback features from a pasted allow list', () => {
    const html = '<iframe src="https://www.youtube.com/embed/abc" allow="accelerometer; autoplay; camera; microphone *; geolocation; display-capture; payment; encrypted-media"></iframe>';
    const out = sanitizeEmbed(html) ?? '';
    expect(out).toContain('allow="accelerometer; autoplay; encrypted-media"');
    expect(out).not.toMatch(/camera|microphone|geolocation|display-capture|payment/);
  });

  it('drops the allow attribute when nothing on it is a playback feature', () => {
    const html = '<iframe src="https://www.youtube.com/embed/abc" allow="camera; microphone"></iframe>';
    expect(sanitizeEmbed(html)).not.toContain('allow=');
  });

  it('cannot be broken out of through width or height', () => {
    const html = `<iframe src="https://www.youtube.com/embed/abc" width="1'><script>alert(1)</script>" height='2"onload="x'></iframe>`;
    const out = sanitizeEmbed(html) ?? '';
    expect(out).not.toContain('<script>');
    expect(out.match(/<iframe/g)).toHaveLength(1);
  });
});

/**
 * Release licenses: the codes we store, how two claims about one release combine, and the words
 * shown for each.
 *
 * A code is what `release_sources.license` and `releases.license` hold. The version is part of it
 * ("cc-by-4.0") because a 3.0 and a 4.0 license are different legal texts, and we link to them.
 *
 * Null always means "we don't know". It is never shown as "All rights reserved": that is a claim
 * about someone's work, and only the artist or a platform gets to make it.
 *
 * Shared by the edge functions (Deno), the functions (Node) and the SPA.
 */

export const ALL_RIGHTS_RESERVED = 'all-rights-reserved';
export const CC0 = 'cc0-1.0';
/** Tracks, or platforms, carry different licenses and none of them covers the whole release. */
export const MIXED = 'mixed';

const CC_CODE = /^cc-(by(?:-nc)?(?:-nd|-sa)?)-([1-4]\.\d)$/;

export function isLicenseCode(value: unknown): value is string {
  return typeof value === 'string'
    && (value === ALL_RIGHTS_RESERVED || value === CC0 || value === MIXED || CC_CODE.test(value));
}

/** What an artist can choose on Manage Releases: today's versions only. */
export const LICENSE_CHOICES: readonly string[] = [
  ALL_RIGHTS_RESERVED,
  'cc-by-4.0',
  'cc-by-sa-4.0',
  'cc-by-nc-4.0',
  'cc-by-nc-sa-4.0',
  'cc-by-nd-4.0',
  'cc-by-nc-nd-4.0',
  CC0,
];

/** The code for a creativecommons.org license link, or null when it isn't one we know. */
export function licenseFromUrl(url: string): string | null {
  const cc = url.match(/^https?:\/\/creativecommons\.org\/licenses\/([a-z-]+)\/(\d\.\d)(?:\/|$)/i);
  if (cc) {
    const code = `cc-${cc[1].toLowerCase()}-${cc[2]}`;
    return isLicenseCode(code) ? code : null;
  }
  return /^https?:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0(?:\/|$)/i.test(url) ? CC0 : null;
}

/** Does `a` restrict everything `b` does? No-derivatives covers share-alike: it allows less. */
function covers(a: string, b: string): boolean {
  if (a === b || a === ALL_RIGHTS_RESERVED || b === CC0) return true;
  const left = a.match(CC_CODE);
  const right = b.match(CC_CODE);
  if (!left || !right) return false;
  const terms = new Set(left[1].split('-'));
  if (terms.has('nd')) terms.add('sa');
  // The same terms in two versions are two different licenses, so neither covers the other.
  return left[1] !== right[1] && right[1].split('-').every(term => terms.has(term));
}

/**
 * One answer from several claims about the same release: the most restrictive of them.
 *
 * Strictest wins because the two mistakes aren't equal. Too strict, and someone asks permission
 * they didn't need; too open, and someone uses an artist's work in a way they never allowed.
 * When neither claim covers the other (BY-NC and BY-SA), the answer is "mixed" rather than a
 * third license nobody chose. Unknowns (null) are ignored.
 */
export function strictestLicense(claims: readonly (string | null | undefined)[]): string | null {
  const known = [...new Set(claims.filter(isLicenseCode))];
  if (known.length === 0) return null;
  return known.find(candidate => known.every(other => covers(candidate, other))) ?? MIXED;
}

/** The license to show for a release: the artist's own word if they gave one, else its sources'. */
export function releaseLicense(
  artistChoice: string | null | undefined,
  sources: readonly { license?: string | null }[]
): string | null {
  return isLicenseCode(artistChoice) ? artistChoice : strictestLicense(sources.map(s => s.license));
}

export interface LicenseInfo {
  code: string;
  /** "CC BY-NC-SA 4.0" */
  label: string;
  /** What it lets a person do, in one line. Null where the label already says it. */
  summary: string | null;
  /** The license's own page. */
  url: string | null;
}

const CC_SUMMARIES: Record<string, string> = {
  'by': 'Share and adapt with credit',
  'by-sa': 'Share and adapt with credit, under the same license',
  'by-nc': 'Share and adapt with credit, non-commercial only',
  'by-nc-sa': 'Share and adapt with credit, non-commercial only, under the same license',
  'by-nd': 'Share with credit, unchanged',
  'by-nc-nd': 'Share with credit, unchanged, non-commercial only',
};

export function licenseInfo(code: string | null | undefined): LicenseInfo | null {
  if (!isLicenseCode(code)) return null;
  if (code === ALL_RIGHTS_RESERVED) return { code, label: 'All rights reserved', summary: null, url: null };
  if (code === MIXED) return { code, label: 'License varies', summary: 'Check each track or platform', url: null };
  if (code === CC0) {
    return { code, label: 'CC0', summary: 'Free to use for anything', url: 'https://creativecommons.org/publicdomain/zero/1.0/' };
  }
  const [, terms, version] = code.match(CC_CODE)!;
  return {
    code,
    label: `CC ${terms.toUpperCase()} ${version}`,
    summary: CC_SUMMARIES[terms],
    url: `https://creativecommons.org/licenses/${terms}/${version}/`,
  };
}

/** The short tag for a release list ("CC BY-NC"), only for a license that lets people share. */
export function openLicenseTag(code: string | null | undefined): string | null {
  if (!isLicenseCode(code) || code === ALL_RIGHTS_RESERVED || code === MIXED) return null;
  return code === CC0 ? 'CC0' : `CC ${code.match(CC_CODE)![1].toUpperCase()}`;
}

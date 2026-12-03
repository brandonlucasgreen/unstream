import { describe, it, expect } from 'vitest';
import { safeNextPath } from 'src/utils/safeNextPath';

const ORIGIN = 'https://unstream.stream';

describe('safeNextPath', () => {
  it('keeps a path on this site, with its query', () => {
    expect(safeNextPath('/tip/thanks?artist=a&session_id=cs_test_x', ORIGIN)).toBe('/tip/thanks?artist=a&session_id=cs_test_x');
  });

  it.each([
    ['//evil.example/path'],
    ['/\\evil.example'],
    ['https://evil.example/'],
    ['javascript:alert(1)'],
    ['tip/thanks'],
    [''],
    [null],
  ])('refuses %s', raw => {
    expect(safeNextPath(raw, ORIGIN)).toBeNull();
  });
});

// Same origin as written, another host once normalized: `/.//evil.example` resolves to the path
// `//evil.example`.
describe('safeNextPath: paths that normalize to another host', () => {
  it('refuses them', () => {
    const origin = 'https://unstream.stream';
    for (const raw of ['/.//evil.example', '/a/..//evil.example', '/%2e//evil.example', '/./\\evil.example']) {
      expect(safeNextPath(raw, origin), raw).toBeNull();
    }
    expect(safeNextPath('/settings?x=//evil.example#y', origin)).toBe('/settings?x=//evil.example#y');
  });
});

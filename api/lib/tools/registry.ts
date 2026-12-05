// Every tool, in the order a client lists them. Adding a capability means a file in this folder
// and a line here; the MCP endpoint, its kill switches and tools-adoption.test.ts all read this
// list. See CLAUDE.md beside this file.

import type { ToolAuth, ToolDefinition } from './define';
import { searchArtists } from './search-artists';
import { lookupArtists } from './lookup-artists';
import { getArtist } from './get-artist';
import { listArtistReleases } from './list-artist-releases';
import { getRelease } from './get-release';
import { resolveLink } from './resolve-link';
import { suggestArtists } from './suggest-artists';
import { browseArtists } from './browse-artists';
import { getPublicList } from './get-public-list';
import { getTipLink } from './get-tip-link';
import { listPlatforms } from './list-platforms';

export const TOOLS: readonly ToolDefinition[] = [
  searchArtists,
  lookupArtists,
  getArtist,
  listArtistReleases,
  getRelease,
  resolveLink,
  suggestArtists,
  browseArtists,
  getPublicList,
  getTipLink,
  listPlatforms,
];

/** What each level may call: a fan everything public, an artist everything a fan can. */
const REACHES: Record<ToolAuth, ToolAuth[]> = {
  none: ['none'],
  fan: ['none', 'fan'],
  artist: ['none', 'fan', 'artist'],
};

/** The tools a caller at `level` may see and call. */
export function toolsFor(level: ToolAuth): ToolDefinition[] {
  return TOOLS.filter((tool) => REACHES[level].includes(tool.auth));
}

export function findTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.name === name);
}

/**
 * What /assistants says about the MCP server (unstream.stream/mcp), in words for listeners.
 *
 * The tools themselves are defined in api/lib/tools/, whose descriptions are written for a model.
 * This is the hand-kept copy for people, and assistants-page.test.ts fails when the two lists, or
 * the limits below, stop matching what the server does.
 */

export const MCP_URL = 'https://unstream.stream/mcp';

export interface AssistantTool {
  /** The tool's name on the server, as an assistant shows it when it asks to use one. */
  name: string;
  does: string;
  /** Asks other sites as it runs, so it draws on the smaller "live" allowance. */
  live: boolean;
}

export const ASSISTANT_TOOLS: AssistantTool[] = [
  { name: 'search_artists', does: 'Finds where one artist sells music and takes support.', live: true },
  { name: 'lookup_artists', does: 'Checks a list of artists, such as a playlist, up to 50 at a time.', live: true },
  { name: 'get_artist', does: "Opens an artist's Unstream page: their links, recent releases, and what share reaches them.", live: false },
  { name: 'list_artist_releases', does: "Lists an artist's releases, with where each one is sold.", live: false },
  { name: 'get_release', does: 'Compares where to buy one release: formats, prices, and the share that reaches the artist.', live: false },
  { name: 'resolve_link', does: 'Works out the artist behind a Spotify or Apple Music link.', live: true },
  { name: 'suggest_artists', does: "Settles a spelling when you only have part of an artist's name.", live: false },
  { name: 'browse_artists', does: 'Browses the artists in the Unstream directory.', live: false },
  { name: 'get_public_list', does: 'Reads a list of artists a fan has chosen to share publicly.', live: false },
  { name: 'get_tip_link', does: "Gets the link to an artist's tip page. You open it and pay there yourself.", live: false },
  { name: 'list_platforms', does: 'Lists the platforms Unstream covers and what each one pays artists.', live: false },
];

/** The allowances in api/functions/ratelimit.ts: 'strict' for live tools, 'standard' for the rest. */
export const ASSISTANT_LIMITS = { livePerMinute: 10, livePerDay: 500, otherPerMinute: 30 };

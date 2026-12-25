/**
 * Curate this week's Dispatch markdown from public music-industry RSS feeds + repo activity.
 *
 * Writes data/dispatch/<ISO-week>.md (the legacy Dispatch format — frontmatter title/week/
 * published/summary, markdown body), which scripts/generate-dispatch-feed.ts renders into
 * apps/web/public/dispatch.xml and Netlify serves. .github/workflows/dispatch-feed.yml runs
 * both on Fridays, commits the result to the `dispatch-feed` branch and keeps the open PR
 * updated, so Brandon reviews and merges it.
 *
 * Deliberately no LLM: relevance is plain keyword matching on each item's title + summary,
 * and the "why it's relevant" line is the article's own first sentence. Feed contents are
 * untrusted text — only titles, links and summaries are extracted, markup is stripped, and
 * links are scheme-checked before anything lands in the markdown. Distinct from the removed
 * repo-hosted digests (#671, #672): this reads public feeds and public repo state only, never
 * private notes, and it has no analysis to leak.
 *
 * Env: GITHUB_TOKEN (optional locally; provides gh in Actions), CURATE_DISPATCH_DIR
 * (default data/dispatch; test runs point it elsewhere).
 * Usage: npx tsx scripts/curate-dispatch.ts
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
const DATA_DIR = process.env.CURATE_DISPATCH_DIR ?? join(__dirname, '..', 'data', 'dispatch');
const GH_REPO = 'brandonlucasgreen/unstream';
const FEED_LIMIT = 12; // industry items per dispatch
const SNIPPET_CHARS = 200;

const SOURCES: Array<{ name: string; url: string }> = [
  { name: 'Music Business Worldwide', url: 'https://www.musicbusinessworldwide.com/feed/' },
  { name: 'Digital Music News', url: 'https://www.digitalmusicnews.com/feed/' },
  { name: 'Variety Music', url: 'https://variety.com/c/music/feed/' },
  { name: 'Music Ally', url: 'https://musically.com/feed/' },
  { name: 'Complete Music Update', url: 'https://completemusicupdate.com/feed/' },
  { name: 'Billboard Business', url: 'https://www.billboard.com/c/business/feed/' },
  { name: 'Bandcamp Daily', url: 'https://daily.bandcamp.com/feed' },
  { name: 'Pitchfork News', url: 'https://pitchfork.com/feed/feed-news/rss' },
  { name: 'Water & Music', url: 'https://waterandmusic.substack.com/feed/' },
  { name: '404 Media', url: 'https://www.404media.co/rss/' },
];

// Whole-word AI matching: plain "AI" inside words ("said", "email") must not match.
const RELEVANCE_KEYWORDS: Array<string | RegExp> = [
  'streaming', 'artist', 'bandcamp', 'direct-to-fan', 'direct to fan', 'creator',
  'monetiz', 'royalt', 'catalog', 'catalogue', 'superfan', 'independent',
  'indie artist', 'music industry', 'label', 'distributor', 'distribution',
  'publishing', 'publisher', 'copyright', 'lawsuit', 'sues', 'sued',
  'spotify', 'apple music', 'youtube music', 'tidal', 'deezer', 'soundcloud',
  'ampwall', 'mirlo', 'subvert', 'faircamp', 'patreon', 'dsp',
  'artificial intelligence', 'generative', 'ai music', 'anti-ai', 'human-made',
  /\bai\b/i, /\bd2c\b/i, /\bmusic rights\b/i,
];

function relevanceMatch(text: string): boolean {
  const lower = text.toLowerCase();
  return RELEVANCE_KEYWORDS.some((kw) =>
    typeof kw === 'string' ? lower.includes(kw) : kw.test(lower)
  );
}

/** Decode the entities feeds actually use, then strip markup: untrusted text becomes text. */
function toText(raw: string): string {
  return raw
    .replace(/&#(\d+);/g, (_, code: string) => safeChar(parseInt(code, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => safeChar(parseInt(code, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/<[^>]*>/g, ' ') // drop markup (some feeds embed HTML in the description)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '') // control chars
    .replace(/[<>]/g, "'") // no angle brackets survive into markdown
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(\s+Source)$/i, ''); // some feeds end every summary with the word "Source"
}

/** Decode a numeric entity, skipping invalid code points and lone surrogates outright:
 *  `String.fromCodePoint` doesn't throw below 0x10ffff, but an unpaired surrogate would
 *  surface as replacement garbage and could break the XML in generate-dispatch-feed.ts. */
function safeChar(code: number): string {
  if (Number.isNaN(code) || code <= 31 || code >= 0x10ffff) return ' ';
  if (code >= 0xd800 && code <= 0xdfff) return ' ';
  return String.fromCodePoint(code);
}

function snippet(text: string, chars = SNIPPET_CHARS): string {
  if (text.length <= chars) return text;
  const cut = text.slice(0, chars);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut) + '…';
}

/** Link text and URL are untrusted: no brackets in link text, http(s) URLs only. Parens
 *  and backslashes are percent-encoded so a feed-supplied URL cannot terminate or warp
 *  the markdown link (rendering-integrity guard, review on #889). */
function markdownLink(title: string, url: string): string {
  const safeTitle = title.replace(/[[\]]/g, "'").trim() || 'Untitled';
  const safeUrl = /^https?:\/\//.test(url)
    ? url.replace(/[<>\s\\]/g, '').replace(/\(/g, '%28').replace(/\)/g, '%29')
    : '';
  return safeUrl ? `[${safeTitle}](${safeUrl})` : safeTitle;
}

interface FeedItem {
  title: string;
  link: string;
  date: string; // YYYY-MM-DD if parseable, else ''
  snippet: string;
}

function firstTag(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'));
  return match ? match[1] : '';
}

function stripCdata(raw: string): string {
  const match = raw.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  return match ? match[1] : raw;
}

function isoDate(raw: string): string {
  const parsed = new Date(raw.trim());
  return isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 10);
}

function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  for (const block of xml.match(/<item[\s>][\s\S]*?<\/item>/gi) ?? []) {
    const title = toText(stripCdata(firstTag(block, 'title')));
    const link = toText(stripCdata(firstTag(block, 'link')) || firstTag(block, 'guid')).trim();
    const description = toText(stripCdata(firstTag(block, 'description')));
    if (!title || !/^https?:\/\//.test(link)) continue;
    items.push({
      title,
      link,
      date: isoDate(firstTag(block, 'pubDate')),
      snippet: snippet(description),
    });
  }
  return items;
}

async function fetchFeed(source: { name: string; url: string }): Promise<FeedItem[]> {
  const response = await fetch(source.url, {
    headers: { 'User-Agent': 'unstream-dispatch-feed (weekly curated links; contact hi@bgreen.lol)' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseFeed(await response.text());
}

/** Every URL already printed in a committed dispatch — an item appears once, ever. */
function previouslyCuratedLinks(): Set<string> {
  const seen = new Set<string>();
  if (!existsSync(DATA_DIR)) return seen;
  // README/PROMPT files live here too (same ignore list as generate-dispatch-feed.ts);
  // their links must never enter the dedupe set (review on #889).
  for (const file of readdirSync(DATA_DIR).filter((f) => f.endsWith('.md') && !/^(README|PROMPT)/.test(f))) {
    const content = readFileSync(join(DATA_DIR, file), 'utf-8');
    for (const match of content.matchAll(/\((https?:\/\/[^)]+)\)/g)) seen.add(match[1]);
  }
  return seen;
}

function sh(cmd: 'git' | 'gh', args: string[]): string {
  try {
    return execFileSync(cmd, args, { cwd: REPO_ROOT, encoding: 'utf-8' });
  } catch {
    return ''; // missing tool/auth in a sandbox: the section just comes out empty
  }
}

interface RepoUpdate {
  label: string;
  url: string | null;
  detail: string;
}

function repoActivity(): RepoUpdate[] {
  const updates: RepoUpdate[] = [];
  const logLines = sh('git', ['log', '--since=8 days ago', '--oneline', 'origin/main'])
    .split('\n')
    .filter(Boolean);
  if (logLines.length > 0) {
    updates.push({
      label: 'Main-branch commits',
      url: 'https://github.com/brandonlucasgreen/unstream/commits/main/',
      detail: `${logLines.length} commit${logLines.length === 1 ? '' : 's'} in the last 8 days — latest: ${snippet(logLines[0].replace(/^[0-9a-f]+ /, ''), 120)}`,
    });
  }
  const prs = sh('gh', [
    'pr', 'list', '--repo', GH_REPO, '--author', 'brandonlucasgreen',
    '--json', 'number,title,state,url,mergedAt', '--limit', '30',
  ]).trim();
  if (prs) {
    const parsed = JSON.parse(prs) as Array<{
      number: number;
      title: string;
      state: string;
      url: string;
      mergedAt: string | null;
    }>;
    for (const pr of parsed) {
      if (pr.state === 'CLOSED') continue; // open or merged only
      const state = pr.state === 'MERGED' ? `merged ${isoDate(pr.mergedAt ?? '')}` : 'open';
      const title = toText(pr.title).replace(/[[\]]/g, "'");
      updates.push({ label: `PR #${pr.number} — ${title} (${state})`, url: pr.url, detail: '' });
    }
  }
  return updates;
}

function isoWeek(now: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return { year: t.getUTCFullYear(), week };
}

function markdownQuote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

async function main(): Promise<void> {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const { year, week } = isoWeek(now);
  const seen = previouslyCuratedLinks();

  const matched: Array<{ item: FeedItem; source: string }> = [];
  const failed: string[] = [];
  await Promise.all(
    SOURCES.map(async (source) => {
      try {
        for (const item of await fetchFeed(source)) {
          if (seen.has(item.link) || !relevanceMatch(`${item.title} ${item.snippet}`)) continue;
          matched.push({ item, source: source.name });
        }
      } catch (err) {
        failed.push(`${source.name} (${err instanceof Error ? err.message : String(err)})`);
      }
    })
  );

  // Newest first, capped, and a link only once even if two feeds carried it.
  const unique = matched
    .sort((a, b) => (b.item.date || '').localeCompare(a.item.date || ''))
    .filter(({ item }, index, all) => all.findIndex((other) => other.item.link === item.link) === index)
    .slice(0, FEED_LIMIT);

  const updates = repoActivity();

  const lines: string[] = [];
  lines.push('## Music industry');
  lines.push('');
  if (unique.length === 0) {
    // The feed never skips a week: source gaps are stated, repo activity still ships.
    lines.push(
      '_(No new on-topic items matched this week. ' +
        (failed.length
          ? `Failed sources: ${failed.join('; ')}._)`
          : 'Nothing in the fetched feeds matched the relevance filter.)_')
    );
  } else {
    for (const { item, source } of unique) {
      const when = item.date ? `, ${item.date}` : '';
      lines.push(`- ${markdownLink(item.title, item.link)} — ${source}${when}`);
      if (item.snippet) lines.push(`  ${item.snippet}`);
    }
    if (failed.length) {
      lines.push('');
      lines.push(`_(Feeds that failed this week: ${failed.join('; ')}.)_`);
    }
  }
  lines.push('');
  lines.push('## Repo');
  lines.push('');
  if (updates.length === 0) {
    lines.push('_(Quiet week — no commits or PRs of Brandon\'s in the window.)_');
  } else {
    for (const update of updates) {
      const link = update.url ? markdownLink(update.label, update.url) : update.label;
      lines.push(`- ${link}${update.detail ? `: ${update.detail}` : ''}`);
    }
  }

  const frontmatter = [
    '---',
    `title: ${markdownQuote(
      `Week of ${new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      }).format(now)}`
    )},`,
    `week: ${year}-W${String(week).padStart(2, '0')}`,
    `published: ${today}`,
    `summary: ${markdownQuote(
      `${unique.length} music-industry ${unique.length === 1 ? 'item' : 'items'}, ${updates.length} repo ${updates.length === 1 ? 'update' : 'updates'} — curated links, no commentary.`
    )}`,
    '---',
    '',
  ].join('\n');

  mkdirSync(DATA_DIR, { recursive: true });
  const outPath = join(DATA_DIR, `${year}-W${String(week).padStart(2, '0')}.md`);
  writeFileSync(outPath, frontmatter + lines.join('\n') + '\n');
  console.log(`Wrote ${outPath}`);
  console.log(
    `Industry items: ${unique.length}${failed.length ? ` (${failed.length} feed${failed.length === 1 ? '' : 's'} failed)` : ''}; repo updates: ${updates.length}.`
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});

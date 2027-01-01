// @vitest-environment jsdom
// /assistants describes the MCP server by hand, for listeners. These keep it true: the same tools
// as the registry, the same "live" marks as the rate-limit tiers, and the same allowances.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('src/components/Header', () => ({ Header: () => null }));
vi.mock('src/components/Footer', () => ({ Footer: () => null }));

import { AssistantsPage } from 'src/pages/AssistantsPage';
import { ASSISTANT_LIMITS, ASSISTANT_TOOLS, MCP_URL } from 'src/data/assistantTools';
import { toolsFor } from '../../../../api/lib/tools/registry';
import { MAX_LOOKUP_ENTRIES } from '../../../../api/lib/tools/lookup-artists';

const ratelimit = readFileSync(resolve(__dirname, '../../../../api/functions/ratelimit.ts'), 'utf8');

/** The allowance a limiter in ratelimit.ts is built with, found by its Redis prefix. */
function allowance(prefix: string): { count: number; window: string } {
  const match = ratelimit.match(new RegExp(`slidingWindow\\((\\d+), '([^']+)'\\),\\s*prefix: '${prefix}'`));
  if (!match) throw new Error(`no limiter with prefix ${prefix} in ratelimit.ts`);
  return { count: Number(match[1]), window: match[2] };
}

describe('what /assistants says about the MCP server', () => {
  it('lists the public tools, in order, and marks the ones on the strict tier as live', () => {
    expect(ASSISTANT_TOOLS.map(({ name, live }) => ({ name, live }))).toEqual(
      toolsFor('none').map((tool) => ({ name: tool.name, live: tool.rateTier === 'strict' })),
    );
  });

  it('states the limits the server enforces', () => {
    expect(allowance('rl:strict')).toEqual({ count: ASSISTANT_LIMITS.livePerMinute, window: '1 m' });
    expect(allowance('rl:daily:strict')).toEqual({ count: ASSISTANT_LIMITS.livePerDay, window: '24 h' });
    expect(allowance('rl:standard')).toEqual({ count: ASSISTANT_LIMITS.otherPerMinute, window: '1 m' });
    expect(ASSISTANT_TOOLS.find((tool) => tool.name === 'lookup_artists')?.does).toContain(`up to ${MAX_LOOKUP_ENTRIES} `);
  });
});

describe('AssistantsPage', () => {
  const writeText = vi.fn();

  beforeEach(() => {
    writeText.mockReset();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<MemoryRouter><AssistantsPage /></MemoryRouter>);
  });
  afterEach(cleanup);

  it('copies the address and says so', async () => {
    writeText.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(MCP_URL);
    // Then offers to copy again.
    expect(await screen.findByRole('button', { name: 'Copy address' }, { timeout: 3000 })).toBeTruthy();
  });

  it('says when the browser refuses the clipboard', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(await screen.findByText(/Couldn't copy/)).toBeTruthy();
  });
});

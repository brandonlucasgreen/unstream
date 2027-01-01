import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Header } from '../components/Header';
import { Footer } from '../components/Footer';
import { ASSISTANT_LIMITS, ASSISTANT_TOOLS, MCP_URL } from '../data/assistantTools';

const EXAMPLES = [
  "I've had Big Thief on repeat. Where can I buy their music so they get paid?",
  "Here's my playlist. Which of these artists are on Bandcamp or Mirlo?",
  'Who made this, and where can I support them? (with a Spotify or Apple Music link)',
  "What's the best place to buy this artist's latest album on vinyl?",
];

const CLAUDE_CODE_COMMAND = `claude mcp add --transport http unstream ${MCP_URL}`;

/** How to use Unstream from an AI assistant, through the MCP server (api/functions/mcp.ts). */
export function AssistantsPage() {
  return (
    <div className="min-h-screen">
      <Header />

      <div className="pt-6 pb-8 px-4">
        <div className="max-w-2xl mx-auto">
          <h1 className="page-title mb-2">Use Unstream with your AI assistant</h1>
          <p className="text-text-secondary text-lg">
            Connect Unstream to Claude, ChatGPT or another assistant, then ask where to support the artists you're
            listening to. It's free, and you don't need an Unstream account.
          </p>
        </div>
      </div>

      <main className="px-4 pb-16">
        <div className="max-w-2xl mx-auto space-y-10">
          <section aria-labelledby="assistants-connect" className="space-y-4">
            <h2 id="assistants-connect" className="section-title">Connect it</h2>
            <p className="text-sm text-text-secondary">Every assistant asks for the same address:</p>
            <CopyBox text={MCP_URL} label="Copy address" />

            <Setup title="Claude (web and desktop)">
              <Steps>
                <li>
                  Open{' '}
                  <a href="https://claude.ai/customize/connectors" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
                    Claude's connectors page
                  </a>
                  .
                </li>
                <li>Choose <strong>Add</strong>, then <strong>Add custom connector</strong>.</li>
                <li>Paste the address above and choose <strong>Continue</strong>.</li>
                <li>Under sign-in method, choose <strong>No sign-in</strong>, then <strong>Add</strong>.</li>
              </Steps>
              <p className="text-xs text-text-muted">
                Works on every Claude plan. The free plan allows one custom connector. On Team and Enterprise, someone
                who manages your organization's connectors has to add it first.
              </p>
            </Setup>

            <Setup title="Claude Code">
              <p className="text-sm text-text-secondary">Run this in your terminal:</p>
              <CopyBox text={CLAUDE_CODE_COMMAND} label="Copy command" />
            </Setup>

            <Setup title="ChatGPT (web)">
              <Steps>
                <li>
                  Open{' '}
                  <a href="https://chatgpt.com/plugins" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
                    ChatGPT's plugins page
                  </a>
                  .
                </li>
                <li>Choose the plus button, then <strong>Add custom MCP server</strong>.</li>
                <li>Name it Unstream, paste the address above, and choose <strong>No authentication</strong>.</li>
                <li>Create the plugin and install it. In a new chat, type <strong>@</strong> and pick Unstream.</li>
              </Steps>
              <p className="text-xs text-text-muted">
                OpenAI offers custom servers on the Business, Enterprise and Edu plans, and an admin may need to add it.
              </p>
            </Setup>

            <Setup title="Another assistant">
              <p className="text-sm text-text-secondary">
                Any app that supports remote MCP servers over HTTP can connect. Give it the address above, with no
                sign-in or API key.
              </p>
            </Setup>
          </section>

          <section aria-labelledby="assistants-ask" className="space-y-4">
            <h2 id="assistants-ask" className="section-title">What to ask</h2>
            <ul className="space-y-3">
              {EXAMPLES.map((example) => (
                <li key={example} className="panel p-4 text-sm text-text-primary">{example}</li>
              ))}
            </ul>
            <p className="text-sm text-text-secondary">
              If your assistant answers from memory, add "use Unstream" to your question. Assistants can make mistakes,
              so check that a link belongs to the right artist before you buy.
            </p>
          </section>

          <section aria-labelledby="assistants-tools" className="space-y-4">
            <h2 id="assistants-tools" className="section-title">What it can do</h2>
            <p className="text-sm text-text-secondary">
              Your assistant picks from these tools, and may ask before using one. None of them can spend money, post
              anything, or see your Unstream account.
            </p>
            <dl className="divide-y divide-border">
              {ASSISTANT_TOOLS.map((tool) => (
                <div key={tool.name} className="py-3">
                  <dt className="text-sm font-medium text-text-primary">
                    <code>{tool.name}</code>
                    {tool.live && <span className="ml-2 text-xs font-normal text-text-muted">live</span>}
                  </dt>
                  <dd className="text-sm text-text-secondary">{tool.does}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section aria-labelledby="assistants-limits" className="space-y-4">
            <h2 id="assistants-limits" className="section-title">Limits</h2>
            <p className="text-sm text-text-secondary">
              Tools marked live check other sites as they run, so they're limited to {ASSISTANT_LIMITS.livePerMinute} uses
              a minute and {ASSISTANT_LIMITS.livePerDay} a day. The rest allow {ASSISTANT_LIMITS.otherPerMinute} a minute.
              Searches on the Unstream website count toward the same limits.
            </p>
            <p className="text-sm text-text-secondary">
              Limits are counted by internet address. Claude on the web, desktop and mobile connects from Anthropic's
              servers, so it has a larger limit that you share with other people using it. If you hit a limit, your
              assistant will tell you when to try again.
            </p>
          </section>

          <section aria-labelledby="assistants-privacy" className="space-y-4">
            <h2 id="assistants-privacy" className="section-title">AI and your privacy</h2>
            <p className="text-sm text-text-secondary">
              Unstream doesn't use AI to find or recommend artists. Your assistant sends us what it wants to look up,
              such as an artist's name, and we send back the same information the website shows. What the assistant's
              maker does with your conversation is covered by their privacy policy; ours is{' '}
              <Link to="/privacy-policy" className="text-link hover:underline">here</Link>.
            </p>
            <p className="text-sm text-text-secondary">
              Something not working? <Link to="/contact" className="text-link hover:underline">Get in touch</Link>.
            </p>
          </section>
        </div>
      </main>

      <Footer />
    </div>
  );
}

function Setup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="panel space-y-3">
      <h3 className="card-title">{title}</h3>
      {children}
    </div>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal pl-5 space-y-1 text-sm text-text-secondary">{children}</ol>;
}

function CopyBox({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (status !== 'copied') return;
    const timer = setTimeout(() => setStatus('idle'), 2000);
    return () => clearTimeout(timer);
  }, [status]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      // The browser refused the clipboard. The text is on screen to select, so say so.
      setStatus('failed');
    }
  };

  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-lg border border-border bg-bg-card p-3">
        <code className="flex-1 min-w-0 break-words text-sm text-text-primary">{text}</code>
        <button type="button" onClick={copy} className="btn btn-secondary min-h-11 shrink-0">
          {status === 'copied' ? 'Copied' : label}
        </button>
      </div>
      <p role="status" className="text-xs text-text-muted">
        {status === 'failed' && "Couldn't copy. Select the text and copy it yourself."}
      </p>
    </div>
  );
}

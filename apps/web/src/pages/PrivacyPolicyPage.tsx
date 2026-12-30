
import { Link } from 'react-router-dom';

import { Header } from '../components/Header';
import { Footer } from '../components/Footer';

/**
 * Privacy Policy for the hosted service and the clients that sign into it.
 *
 * Every claim on this page was checked against the code and the migrations, because the previous
 * version had drifted: it still said saved artists lived only on your device, which stopped
 * being true when sync shipped, and it predated public sharing, the newsletter, the release
 * feeds and the public API.
 *
 * The rule for editing: if a feature changes what is collected, where it goes, or how long it's
 * kept, this page changes in the same PR. A privacy policy that describes last year's product
 * is a liability, not a protection. `docs/specs/data-collection-audit.md` is the working
 * inventory this page is written from — update it alongside.
 */
export function PrivacyPolicyPage() {
  return (
    <div className="min-h-screen">

      <Header />

      <main className="pt-8 px-4 pb-16">
        <div className="max-w-3xl mx-auto">
          <article className="prose prose-lg dark:prose-invert max-w-none prose-a:text-link text-text-primary">
            <h1 className="font-display text-3xl font-semibold text-text-primary mb-6">Privacy Policy</h1>
            <p className="text-text-muted text-sm mb-8">Last updated: December 29, 2026</p>

            <div className="mb-10 p-5 rounded-lg bg-bg-secondary border border-border not-prose">
              <h3 className="font-display text-xl font-semibold text-text-primary mb-3">The short version</h3>
              <ul className="list-disc ml-5 text-text-primary/90 space-y-2 text-base">
                <li>
                  You can use Unstream without an account, and we'd rather you didn't have to make one.
                </li>
                <li>
                  We don't sell your data, we don't run ad trackers, and we don't follow you around
                  the web.
                </li>
                <li>
                  <strong>We don't record who searched for what.</strong> We do keep the search
                  terms themselves — cached so the next person's search is fast — with nothing
                  attached that says it was you.
                </li>
                <li>
                  Your saved artists are stored on our servers, tied to your account, so they can
                  sync between your devices. They're private unless you deliberately publish them.
                </li>
                <li>
                  Fan email lists belong to the artist who collected them: you join by typing and
                  confirming your own address, the artist can export or delete it, and we never
                  sell, share or market to it. One click leaves any email.
                </li>
                <li>
                  Your username, your location, and public sharing are all optional and all off
                  until you turn them on.
                </li>
                <li>
                  You can delete your account yourself in{' '}
                  <Link to="/settings" className="text-link hover:text-accent-secondary transition-colors underline">
                    your settings
                  </Link>
                  . Ask us for a copy of your data, or for help deleting it, at{' '}
                  <a href="mailto:support@unstream.stream" className="text-link hover:text-accent-secondary transition-colors underline">
                    support@unstream.stream
                  </a>
                  , and we'll do it.
                </li>
              </ul>
            </div>

            <Section title="How much we know about you, honestly">
              <P>
                "Anonymous" is a word that gets used loosely, so here's the real breakdown. Three
                categories, and we've been strict about which is which.
              </P>

              <h4 className="font-semibold text-text-primary mt-5 mb-2">Genuinely anonymous</h4>
              <P>
                Nothing identifies you, not even indirectly, and there's no way for us to work
                backwards to a person.
              </P>
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li>
                  <strong>Artist performance stats.</strong> The numbers an artist sees for their own profile
                  are daily totals per artist: how many searches they appeared in, how many times
                  their page was viewed, how many times each platform link was clicked. A counter
                  goes up by one. No user ID, no session, no IP address, nothing about who did it
                  or what else they did.
                </li>
              </ul>

              <h4 className="font-semibold text-text-primary mt-5 mb-2">Pseudonymous — not linked to you, but not nothing</h4>
              <P>
                No name or email is attached, but there's some kind of identifier involved. We call
                this out rather than filing it under "anonymous", because that would be a stretch.
              </P>
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li>
                  <strong>Product usage events.</strong> Things like "a search happened and
                  returned 12 results" or "somebody clicked a Bandcamp link", so we can tell
                  whether a feature works. Each carries a session token that is a one-way keyed
                  hash of your IP address, your browser's user agent, and today's date. It changes
                  every day, we can't reverse it into an IP, and it can't follow you from one day
                  to the next. We never store the raw IP.
                </li>
                <li>
                  <strong>Rate-limiting records.</strong> To stop abuse we count requests per IP
                  address in a temporary store. This one is a raw IP address, held for at most 24
                  hours, and used for nothing else.
                </li>
                <li>
                  <strong>Website analytics.</strong> GoatCounter, which is privacy-focused and
                  cookie-free, records page views using its own daily-rotating visitor hash. It's
                  configured to receive the page you visited and not the query string, so a search
                  reaches it as a visit to the home page rather than as an artist name.
                </li>
              </ul>

              <h4 className="font-semibold text-text-primary mt-5 mb-2">Linked to your account</h4>
              <P>Once you create an account, this is tied to you and we can look it up:</P>
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li>Your email address, and a securely hashed password if you set one.</li>
                <li>
                  The artists you've saved, any notes you attached, which ones you've marked as
                  supported, and when.
                </li>
                <li>
                  A device identifier for each device you sync from — a random ID generated on
                  install, used to work out which device made which change. It isn't a hardware
                  identifier and it tells us nothing about your device.
                </li>
                <li>Your username and location, if you set them.</li>
                <li>The secret token behind your personal release feed, if you've created one.</li>
                <li>
                  For artists: your claimed profile — bio, photo, links, featured release — and
                  anything you wrote in a manual verification request.
                </li>
                <li>
                  For artists who connect Buffer: the access it gives us, encrypted, and which
                  organization and channels you chose. If you remove Unstream in Buffer, that
                  access stops working and we delete it the next time we try to use it. If you
                  disconnect Buffer on Unstream, we delete that access straight away and keep your
                  posting choices in case you reconnect.
                </li>
                <li>For API users: your email, a label for each key, and a hash of the key itself.</li>
              </ul>
            </Section>

            <Section title="About your searches">
              <P>
                People assume searches are the sensitive part, so this gets its own section rather
                than a footnote.
              </P>
              <P>
                <strong>We do not record who searched for what.</strong> No search is ever written
                against your account, and signing in doesn't change that — your search history
                isn't something we hold, because we never build one.
              </P>
              <P>
                <strong>We do store the search terms themselves</strong>, detached from any person,
                in three places:
              </P>
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li>
                  A results cache, so a popular artist doesn't cost every visitor a fresh round of
                  requests to a dozen platforms. Entries are keyed by the artist name and normally
                  expire within 30 minutes.
                </li>
                <li>
                  A permanent record of which artist names we've already checked on Bandcamp, and
                  what we found. This is what stops us hammering Bandcamp with the same lookups
                  forever. It stores the normalized artist name and the result — nothing about who
                  asked.
                </li>
              </ul>
              <P>
                Those two exist so that looking up a popular artist doesn't cost a dozen platforms
                a fresh round of requests every time somebody asks. A cache has to be keyed by the
                thing it's caching for, so the search term is the key — but nothing is stored
                beside it that could connect it to a person.
              </P>
              <P>
                Everywhere the search term <em>isn't</em> needed, we've taken it out. It's kept out
                of our server logs, which record which platform answered and how, not what was
                asked for. A search puts the artist name in the page address
                (<code>unstream.stream/?q=artist+name</code>), and our website analytics is
                configured to drop the query string, so it records a visit to the home page and
                never the term. Error reports have the query stripped from the page address too.
              </P>
              <P>
                The one deliberate exception: when a search comes back with nothing at all, we
                record the term on its own so we can see which artists people are looking for and
                failing to find. It's what tells us where our coverage is missing, it's recorded
                once per term per day however many people search it, and it carries nothing about
                who searched.
              </P>
            </Section>

            <Section title="What's public, and only if you choose">
              <P>
                Everything in your account is private by default. There are exactly two ways
                something becomes publicly visible, and both are things you have to switch on.
              </P>
              <P>
                <strong>Sharing your saved artists.</strong> Setting a username doesn't publish
                anything on its own. Turning on sharing publishes a page at{' '}
                <code>unstream.stream/u/your-username</code> showing your username, the artists
                you've saved, which ones you've marked as supported, and your location if you've
                set one. Anyone can open it without an account, and search engines can index it.
                Your email address is never published, and neither are your notes.
              </P>
              <P>
                You can turn sharing off, change your username, or clear your location at any time
                in your settings. The page goes down, but copies already made by caches, archives
                or other people are beyond our reach. There's more on this in section 6 of the{' '}
                <Link to="/terms#section-6" className="text-link hover:text-accent-secondary transition-colors underline">
                  Terms of Use
                </Link>
                .
              </P>
              <P>
                <strong>Claiming an artist profile.</strong> Once verified, your bio, photo, links,
                location and featured release are shown publicly on your artist page. That's the
                point of claiming it. The email address you claimed with is not shown.
              </P>
              <P>
                <strong>Taking tips as an artist.</strong> If you connect Stripe to take tips, we
                keep your Stripe account ID, the country you chose, whether Stripe has enabled
                charges on the account, when you accepted the artist terms for tips and which
                version of them you accepted, the share you've chosen for Unstream, and any goals
                you set. To check that the account belongs to you before tips go live, an admin
                looks at the Stripe account's business name, country and email address next to
                the email you claimed your profile with; those Stripe details are read from Stripe
                at the time and not stored. We email you when your tips are approved.
              </P>
            </Section>

            <Section title="The fan list">
              <P>
                When an artist uses the fan list, fans add their own email and confirm it. We store
                it for that artist only, show the artist confirmed addresses only, and never sell,
                share or market to it. The artist can export or delete any address at any time;
                fans can leave from any email we send.
              </P>
              <P>
                A couple of details worth spelling out, because they're the ones people ask about
                first. The artist's list starts with the fan: there is no way for an artist to add
                your address, and a fan who <em>saved</em> an artist is never added to or revealed
                in that artist's list — joining means typing your own address into that artist's
                sign-up form and confirming it.
              </P>
              <P>
                The confirmation and the one-click unsubscribe email come from us
                (notifications@unstream.stream), not the artist. That's deliberate: nobody can put
                you on a list without your confirmation, the confirmed address is all the artist
                ever sees, and leaving takes one click on any email. Only that artist — and, to
                deliver those emails, us — knows the address is on the list.
              </P>
              <P>
                If the artist's subscription ends, their form goes away, but they can still export
                the list of fans who joined, and you can still leave it at any time. Fan list
                addresses are kept until you unsubscribe or the artist removes you.
              </P>
            </Section>

            <Section title="Where your data goes">
              <P>
                We use a small number of providers to run the Service. They process data on our
                behalf, and none of them get your data to use for their own purposes.
              </P>
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li><strong>Netlify</strong> — hosting and serverless functions.</li>
                <li><strong>Supabase</strong> — the database and authentication.</li>
                <li><strong>Upstash</strong> — the temporary cache and rate-limiting store.</li>
                <li><strong>Cloudflare</strong> — stores our encrypted backups and shared images, and serves artist pages that use the artist's own web address.</li>
                <li><strong>Resend</strong> — sends the emails that come from us, such as release alerts and account confirmations. It receives your email address and the content of each email.</li>
                <li><strong>GoatCounter</strong> — cookie-free website analytics.</li>
                <li><strong>Sentry</strong> — error reports, configured not to send IP addresses, cookies or request headers, and with the query string stripped from the page address.</li>
                <li><strong>Buttondown</strong> — Brandon's newsletter, [lightbulbs on], which carries Unstream's updates. Only if you subscribe, through a signup form, the checkbox when you claim a profile, or the one-time invitation in your account settings.</li>
                <li><strong>Buffer</strong> — posts to an artist's social channels. Only if you're an artist and connect your Buffer account. We send it the posts you set up, and read your list of channels and the status of posts on the ones you chose.</li>
                <li><strong>Ko-fi</strong> and <strong>Apple</strong> — support and in-app purchases. We never see your payment details.</li>
                <li><strong>Stripe</strong> — tips to artists. You pay the artist through their own Stripe account; Stripe handles your card details and we never see them. We keep a record that a tip happened, its amount and, if you were signed in or saved the tip to your account afterwards, your account. Stripe asks for your email address at checkout; we pass it back to Stripe so the artist's receipt reaches you, and we don't keep it.</li>
              </ul>
              <P>
                Separately, we read from public music and metadata sources — MusicBrainz, Wikidata,
                Wikipedia, Discogs, Bandcamp, Mirlo and the other platforms we list. We send them
                an artist name to search for. We never send them anything about you.
              </P>
              <P>
                These providers are based in the United States, and that's where your data is
                stored and processed. If you're in the UK or EEA, that means your data is
                transferred outside your home region.
              </P>
            </Section>

            <Section title="The apps and the extension">
              <P>
                <strong>Browser extension.</strong> It reads the artist and track showing on the
                streaming sites it supports, so it can look them up. That reading happens in your
                browser; the artist name is sent to our search API the same way a search on the
                website is. It never reads your credentials, your listening history, your playlists,
                or anything on other sites. Saved artists live in your browser's local storage, and
                sync to your account only if you sign in.
              </P>
              <P>
                <strong>macOS and iOS apps.</strong> They read now-playing information from your
                device for the same purpose. Saved artists are stored on your device, and sync to
                your account only if you sign in. Optional extras stay on your device: if you
                connect ListenBrainz, your listening data goes from your device to ListenBrainz
                under their privacy policy and never through us, and if you connect Plex, your
                token and server address stay in your device's keychain and talk only to your own
                server.
              </P>
              <P>
                <strong>Play counts.</strong> The extension and the macOS app count how many times
                you play each artist, and how often you open an artist's links, per month. That's
                all they keep: an artist's name and two numbers, with no song titles, sites, players
                or times, for up to 24 months. The count stays on your device: in the extension's
                local storage, or in a file in the macOS app's own storage. It isn't synced, and it
                isn't sent to us or anyone else. It's on by default so that a future year-end recap
                has something to show; you can turn it off in the extension's or the app's
                settings, which deletes what was counted, or clear it at any time.
              </P>
            </Section>

            <Section title="What we don't collect">
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li>A history of your searches, tied to you.</li>
                <li>Credentials for any streaming service.</li>
                <li>Your listening history or playlists. The play counts above stay on your device, and if you connect ListenBrainz your listens go straight to them; we see neither.</li>
                <li>Advertising or cross-site tracking cookies. We don't run ads.</li>
                <li>Your payment details.</li>
                <li>Anything from web pages other than the streaming player pages the extension supports.</li>
                <li>Precise or device-derived location. The only location we hold is one you typed in yourself.</li>
                <li>Special-category data — health, politics, religion, biometrics. We have no use for it and don't ask.</li>
              </ul>
              <P>We also don't sell personal data, and we don't share it for advertising. There's no version of this where that changes without us telling you first.</P>
            </Section>

            <Section title="Why we're allowed to hold it">
              <P>
                If you're in the UK or EEA, the legal bases we rely on are: <strong>contract</strong>{' '}
                for the things your account needs in order to work (your email, your saved artists,
                sync); <strong>consent</strong> for anything optional you switched on (the
                newsletter, public sharing, a location); and <strong>legitimate interests</strong>{' '}
                for keeping the Service running, secure, and not overwhelmed by abuse — the
                rate-limiting records, the error reports, and the anonymous and pseudonymous usage
                counts. Where we rely on consent, you can withdraw it at any time without affecting
                what came before.
              </P>
            </Section>

            <Section title="How long we keep it">
              <ul className="list-disc ml-5 text-text-primary/90 mb-3 space-y-1">
                <li><strong>Account data</strong> — until you delete your account, which you can do in your settings. It goes right away, not after a waiting period.</li>
                <li><strong>Records of tips</strong> — kept after you delete your account, for the artist's records, but no longer linked to you.</li>
                <li><strong>Payments for a paid artist plan (Deluxe)</strong> — Stripe keeps its own billing records, under its own privacy policy.</li>
                <li><strong>Removed saved artists</strong> — a deletion marker is kept for 30 days so your other devices learn about the removal, then permanently erased.</li>
                <li><strong>Search results cache</strong> — usually 30 minutes.</li>
                <li><strong>Rate-limiting records</strong> — at most 24 hours.</li>
                <li><strong>The record of which artist names we've checked on Bandcamp</strong> — kept indefinitely. It contains no personal data.</li>
                <li><strong>Artist performance stats</strong> — kept indefinitely as historical trends. Anonymous from the moment they're recorded.</li>
                <li><strong>Product usage events</strong> — the session token is erased after 90 days, leaving a count with nothing identifying attached. The counts themselves are kept as historical trends.</li>
                <li><strong>Newsletter subscription</strong> — until you unsubscribe.</li>
                <li><strong>Fan list addresses</strong> — until you unsubscribe or the artist removes your address.</li>
                <li><strong>Emails we've sent you</strong> — Resend keeps a copy of each one, with your email address, for 30 days after it's sent, even if you delete your account in the meantime.</li>
                <li><strong>Error reports</strong> — erased from Sentry after 30 days.</li>
                <li><strong>Backups</strong> — anything you delete is erased from our backups within 30 days. Until then we only use a backup to recover the Service after a failure, and if we do, we delete your account from it again. To make that possible we keep the ID number of each deleted account for 35 days, with no name or email address.</li>
              </ul>
            </Section>

            <Section title="Your rights">
              <P>
                Depending on where you live you may have the right to access your data, correct it,
                delete it, take a copy elsewhere, object to or restrict how we use it, and withdraw
                consent. We extend all of these to everyone, wherever you are, because running two
                standards would be worse for everybody.
              </P>
              <P>
                Some you can exercise yourself, right now: your saved artists, username, location
                and sharing setting are all editable, and your account and its data can be deleted, in{' '}
                <Link to="/settings" className="text-link hover:text-accent-secondary transition-colors underline">
                  your settings
                </Link>
                , your newsletter subscription has an unsubscribe link on every issue, and your
                release feed token can be rotated or revoked.
              </P>
              <P>
                For anything else — a copy of everything we hold on you, or if you'd rather we
                deleted your account for you — email{' '}
                <a href="mailto:support@unstream.stream" className="text-link hover:text-accent-secondary transition-colors underline">
                  support@unstream.stream
                </a>
                . We'll respond within 30 days and we won't make you justify the request. If you're
                in the UK or EEA you also have the right to complain to your data protection
                authority.
              </P>
              <P>
                You can clear local data without involving us at all: clear play counts from the
                extension's or the app's settings, remove the browser extension or clear its
                storage, or delete the app from your device.
              </P>
            </Section>

            <Section title="Security">
              <P>
                Your account data — your saved artists, your username and location, your feed
                token — is protected by database policies that scope every row to its owner. API
                keys are stored as hashes, never in plaintext. Passwords are handled by Supabase
                Auth and we never see them. Traffic is encrypted in transit.
              </P>
              <P>
                No system is perfectly secure, and we won't pretend otherwise. If you find a
                vulnerability, please tell us at support@unstream.stream — we'll take it seriously
                and we won't come after you for reporting it in good faith. If a breach affects
                your personal data, we'll tell you and the relevant regulator as the law requires.
              </P>
            </Section>

            <Section title="Children">
              <P>
                Unstream isn't directed at children under 13, and we don't knowingly collect their
                data. You must be at least 13 to create an account, or older where your country
                requires it. If you believe a child under 13 has an account, tell us and we'll
                remove it.
              </P>
            </Section>

            <Section title="Changes to this policy">
              <P>
                We'll update this page as the Service changes, and update the "Last updated" date
                when we do. For changes that materially affect how we handle your data, we'll give
                notice on the site and, if you have an account, by email — before the change takes
                effect where we reasonably can.
              </P>
            </Section>

            <Section title="Contact">
              <P>
                Questions, requests, or corrections:{' '}
                <a href="mailto:support@unstream.stream" className="text-link hover:text-accent-secondary transition-colors underline">
                  support@unstream.stream
                </a>
                . The{' '}
                <Link to="/terms" className="text-link hover:text-accent-secondary transition-colors underline">
                  Terms of Use
                </Link>{' '}
                cover the rest of the relationship.
              </P>
            </Section>
          </article>
        </div>
      </main>

      <Footer />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h3 className="font-display text-xl font-semibold text-text-primary mb-3">{title}</h3>
      {children}
    </section>
  );
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="text-text-primary/90 leading-relaxed mb-3">{children}</p>;
}

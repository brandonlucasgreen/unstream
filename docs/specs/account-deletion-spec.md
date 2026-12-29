# Account deletion: spec (2026-12-29)

## Why
There's no way to delete an account in the app. Privacy and Terms both say to email support@. The only delete today is "Remove this artist" on Edit Page, which removes one claim.

Deleting the auth user alone is not enough. Most tables cascade from auth.users, but these have a user id or email with no foreign key: artist_profiles, artist_plan_subscriptions, artist_custom_domains, artist_rename_requests, api_keys (owner_email), email_log (recipient_email). A claimed artist would stay claimed by nobody, frozen and unclaimable, and a paid plan would keep billing.

## What the user sees
A "Delete account" danger zone at the bottom of /settings, styled like the one in ArtistEditPage.tsx.

1. It says what goes: saved artists, collection, username and public page, settings and connections. If they have claimed artists it names each one and says its page goes back to unclaimed, keeping its platform links. If a paid plan is active, it says the plan is cancelled now with no automatic refund.
2. It says what stays: records of tips (no longer linked to the account), an artist's own Stripe account, posts already sent to Buffer, their newsletter subscription, any artist fan list they joined themselves (both have their own unsubscribe link), and backups until they age out.
3. They type their email address to confirm. We email a single-use link, valid for 1 hour, to the account's current address. This works the same with a password, magic link or passkey, and a stolen session alone can't delete the account.
4. The link opens /settings with a final step: type "delete", then "Delete my account". Opening the link must not delete anything by itself, since mail scanners open links.
5. Deletion is immediate, with no grace period. They're signed out, land on a plain "Your account is deleted" page, and get one last email saying so.

A pending request can be cancelled from Settings. The section also shows if Settings failed to load.

## Server
- New endpoints under /api/me/account: request (POST), cancel (DELETE), and confirm (POST with the token). Use the endpoint() wrapper, auth 'bearer' (fresh check, refuses a session owing its second step), strict rate limit, a daily cap like me-email.ts, and an mcp exclude as account security. Add the netlify.toml redirects.
- New table account_deletion_requests: user_id primary key referencing auth.users with cascade, token hash, expiry. RLS on, service role only. Follow the email_change_requests pattern.
- Confirm checks that the token belongs to the signed-in user. The ADMIN_EMAIL account is refused.

## Order of work on confirm
Outside services first, the auth user last. Every step must be safe to repeat, and the token stays usable until the end, so a failed run can be retried. If a step fails, stop, keep the account, report to Sentry and say what to do.

1. Stripe: cancel each active artist-plan subscription at once, in the mode it belongs to. "Already cancelled" counts as done.
2. Cloudflare: delete each custom hostname and purge its cache tag.
3. R2: delete uploaded promote assets through the existing helper, which refuses shared covers. The promote_assets rows cascade with the user, so the deferred clean-up in removeAsset would lose track of files still used by a queued post. Handle that case explicitly.
4. Release every claimed artist, verified or not: delete the profile, set the artist row back to unverified/auto, and purge caches, as handleRemoveClaim does today. Also delete that artist's plan row, domain row, rename requests, fan list, tracked links, page style, and autopost and campaign settings, so a later claimant inherits none of it. Never delete the artists row: tip_payments and support_entries restrict it, and it's public data.
5. Delete api_keys and email_log rows for the account's email, and purge the public saved-artists page.
6. auth.admin.deleteUser. The remaining tables cascade; tip_payments.fan_user_id and support_entries.user_id become null.
7. Send the goodbye email without writing the address back to email_log.

Put step 4, with the Stripe and Cloudflare work for one artist, in one shared helper and use it for "Remove this artist" too. That button has the same gap today: it leaves the plan billing and the domain connected. Update its copy to match.

## Edge cases to test
- No artists; several artists; an unverified claim; an active plan; a custom domain; a tips account; tips left as a fan.
- Stripe's subscription.deleted webhook arriving after the plan row is gone must not error or recreate it.
- Endpoints on the fast token check accept an old token for up to an hour. Requests from a deleted user must fail cleanly and never recreate data.
- The Mac app and extension end up signed out rather than stuck.
- The username is free to reuse, and the same email can sign up again as a new account.
- Expired, reused and someone else's token; a retry after a failure halfway through.
- A test that lists every public table with a user_id or email column and fails if one is neither cascading nor handled here, so new tables can't be forgotten.

## Copy to update
Privacy ("How long we keep it", "Your rights" and the summary near the top) and Terms (the account section and section 17): deletion is in Settings, with email still offered. Add a changelog entry if the repo's convention calls for one.

## Out of scope
A data export, a delete button inside the Mac or iOS app, and any admin tool for deleting someone else.

## Decided in review (Brandon, 2026-12-29)
- A stolen session must not be able to delete an account. It could move the account to its own mailbox first, so a deletion is refused for 7 days after the email address changes, however it was changed (`account_email_changes`, written by a trigger on `auth.users`). Support can do it sooner.
- The last step takes the word "delete", checked by the server too.
- Backups: Settings, Privacy and Terms say copies are erased within 30 days (the R2 rule deletes at 28). The nightly R2 backup stays, because deleting the Supabase project deletes Supabase's own backups with it. After a restore, accounts deleted since are deleted again.
- Not announced: no changelog entry and no social post.

## Defaults Brandon can change
Emailed link as the confirmation; immediate with no grace period; no automatic refund for unused plan time.

## Done when
Every case above passes, npm run verify passes, and the PR has screenshots of the section, the confirm step and the deleted page at 375px and desktop in both themes. Don't test by deleting a real account: npm run dev uses production data.
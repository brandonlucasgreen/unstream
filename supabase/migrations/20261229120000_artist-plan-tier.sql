-- Which plan an artist-plan subscription is (docs/specs/artist-plan-spec.md, "Build now: the $2
-- plan"; Brandon, 2026-12-29). 'basic' is the $2 plan, the only one sold today. 'fans' is the $5
-- plan, a later milestone, and the only tier that opens the fan list.
--
-- The webhook writes it from the subscription's price. Production has no rows as of 2026-12-29, so
-- the default is only a safety net, and it is the tier that gives less.
--
-- No policy or grant changes: artist_plan_subscriptions is server-only (RLS on, no policies, since
-- 20261205120000_artist-plan.sql), and a new column inherits that.
ALTER TABLE public.artist_plan_subscriptions
  ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'basic' CHECK (tier IN ('basic', 'fans'));

COMMENT ON COLUMN public.artist_plan_subscriptions.tier IS
  'The plan paid for, from the subscription''s price: basic ($2 a month) or fans (the later $5 plan, the only one with the fan list). Means nothing unless status is active, trialing or past_due.';

-- Usage attribution, optional user dimension.
--
-- Once people have hub identities, "which user spent this" becomes
-- answerable for built-in models. Nullable on purpose: every row written
-- before identities existed stays NULL, and a product that has not adopted
-- user login keeps reporting exactly as it does today. BYOK usage is never
-- reported here at all — that stays product-side by decision.
--
-- Not part of the org isolation invariant: org_id is required (backfilled in
-- 023), user_id is not. A row without a user is still correctly attributed to
-- its project and org.
ALTER TABLE usage_events ADD COLUMN user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_usage_user_ts
  ON usage_events (user_id, ts);

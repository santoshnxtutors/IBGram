-- Phase 15, lane a3-console: indexes behind the ⌘K people search (gap 154,
-- adminplan §9 "< 150ms to first result — indexed prefix search").
--
-- src/app/admin/api/search/route.ts matches `lower(col) LIKE 'q%'` and, for
-- numbers, the last ten digits of the phone column. Before this file every
-- one of those was a sequential scan of Tutor, User, StudentProfile and
-- ContactLead on every keystroke.
--
--   text_pattern_ops  lets a btree answer a LIKE prefix whatever the database
--                     collation is (a plain btree only does under "C").
--   phone key         right(digits, 10): the national number, so "+91 98…",
--                     "098…" and "98…" all hit the same key.
--
-- Every expression is spelled exactly as the route spells it; Postgres only
-- uses an expression index for an identical expression. Change one, change
-- both.
--
-- Prisma cannot express expression indexes, so these are not in
-- schema.prisma; its describer skips them and `prisma db push` leaves them
-- alone. No pg_trgm: nothing else in the database uses it, and a prefix
-- index covers the case that has to be fast (see the ponytail note in the
-- route for the contains fallback).
--
-- Additive and safe to run twice (IF NOT EXISTS). Unqualified names: they
-- land in the connection's schema (ibgram_app). Not CONCURRENTLY: migrate-all
-- runs each file in a transaction. These tables are thousands to tens of
-- thousands of rows, so the brief write lock while each index builds is
-- seconds at most.

CREATE INDEX IF NOT EXISTS "Tutor_search_displayName_idx"
  ON "Tutor" ((lower("displayName")) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "Tutor_search_email_idx"
  ON "Tutor" ((lower("email")) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "Tutor_search_phone_idx"
  ON "Tutor" ((right(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)) text_pattern_ops);

-- Students: the whole name ("priya me…") and the surname ("menon") as typed.
CREATE INDEX IF NOT EXISTS "User_search_fullName_idx"
  ON "User" ((lower(COALESCE("firstName", '') || ' ' || COALESCE("lastName", ''))) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "User_search_lastName_idx"
  ON "User" ((lower("lastName")) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "User_search_email_idx"
  ON "User" ((lower("email")) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "StudentProfile_search_phone_idx"
  ON "StudentProfile" ((right(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)) text_pattern_ops);

CREATE INDEX IF NOT EXISTS "ContactLead_search_name_idx"
  ON "ContactLead" ((lower("name")) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "ContactLead_search_email_idx"
  ON "ContactLead" ((lower("email")) text_pattern_ops);
CREATE INDEX IF NOT EXISTS "ContactLead_search_phone_idx"
  ON "ContactLead" ((right(regexp_replace(COALESCE("phone", ''), '[^0-9]', '', 'g'), 10)) text_pattern_ops);

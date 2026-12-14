# MYP subject tutor page writer guide

You write ONE page: `src/lib/myp-subjects/subjects/<slug>.ts`, exporting
`export const <camelCaseSlug>: MypSubjectContent = { ... }` with
`import type { MypSubjectContent } from "../to-generated-page";` at the top.

`maths-tutor.ts` exports `mathsTutor`, `online-tutor.ts` exports `onlineTutor`.

It renders at `https://www.ibgram.com/programmes/myp/<slug>/`. Your catalog entry
(label, shortLabel, and the real Google queries the page exists to win) is in
`src/lib/myp-subjects/catalog.ts`. **Read it first.**

## Why this page exists

On 14 Dec 2026 "myp <subject> tutor" searches drew 3,827 Google impressions in 90
days and 2 clicks: they all land on the generic `/programmes/myp/` at position ~12.
Your page has to be the obvious answer to your catalog `queries`: a parent who
typed "myp economics tutor" should see, in the title and the first screen, that
this is exactly an MYP Economics tutor, and why this one.

## Reference, not template

`src/lib/igcse-subjects/subjects/mathematics.ts` shows the shape, depth and tone
(it is an IGCSE page, so ignore its facts). Read it once, then close it.

**Never copy or reword its sentences, or another MYP page's.** The gate fails any
page sharing more than 8% of its 8-word phrases with another MYP subject page.
Uniqueness must come from your subject: its own four criteria and what each asks
for, its own task types (a Maths investigation is nothing like a Geography
fieldwork report or an English comparative essay), its own Year 1-3 vs Year 4-5
shift, its own eAssessment format, its own route into DP subjects. If a paragraph
would read equally true with the subject name swapped, delete it.

## MYP facts (confirm anything you are unsure of; up to ~4 WebSearches)

- MYP runs Years 1-5 (ages ~11-16), eight subject groups. Each subject is assessed
  on four criteria, A-D, each marked 0-8, so a subject is out of 32; the IB's
  grade boundaries turn that total into a final 1-7 grade.
- Criteria names differ by subject group. Use the correct names for yours:
  Mathematics: A knowing and understanding, B investigating patterns,
  C communicating, D applying mathematics in real-life contexts.
  Language and Literature: A analysing, B organising, C producing text, D using language.
  Individuals and Societies (Economics, Geography): A knowing and understanding,
  B investigating, C communicating, D thinking critically.
  Sciences: A knowing and understanding, B inquiring and designing,
  C processing and evaluating, D reflecting on the impacts of science.
- Maths has standard and extended levels in Years 4-5; extended matters for DP
  Maths AA HL.
- MYP eAssessment (on-screen exams, ePortfolios) is in Year 5 and is optional at
  school level: many schools do not use it. Say so; do not assume it.
- Sciences: many schools teach integrated science in Years 1-3 and split into
  Biology, Chemistry and Physics in Years 4-5. Varies by school; say that.
- Economics is usually offered inside Individuals and Societies in Years 4-5,
  and only at some schools.
- Schools set their own task schedules, unit plans and internal moderation.
  Where something varies by school, say so: that sentence is a feature.
- Do not invent statistics, pass rates, boundaries, student numbers or testimonials.

## Hard facts about IB Gram (never contradict)

- Tutors are based in India. **Outside India, tutoring is online only.** Home
  tutoring is **only in India**, and only where a tutor is free in that city.
  Never imply a branch, centre or campus.
- Online sessions run in the family's own time zone.
- Free trial lesson. A written note after every session. Tutor changed if the
  fit is wrong. Rates quoted in writing before booking. **No published prices.**
- Contact: `support@ibgram.com` and `+91 7439 368 115` (WhatsApp). Nothing else.
- Independent platform, **not** affiliated with or endorsed by the IB.
- Tutors coach. They never write, complete or co-author assessed tasks,
  investigations, lab reports, essays, ePortfolios or the Personal Project.
- **Never** promise or imply a grade, "#1", "best", guaranteed results.

## Structure the gate enforces (`npx tsx scripts/myp-subjects/check.ts <slug>`)

- `metaTitle` ≤ 65 chars, contains "MYP" and your catalog `shortLabel`, keyword
  first: lead with the exact query phrasing ("MYP Economics Tutor: ...").
  The site appends " | IB Gram" when there is room, so ~50 chars is ideal.
- `metaDescription` 120-160 chars (the site clips at 165), contains `shortLabel`; a concrete hook (a
  criterion, standard vs extended, eAssessment) plus "free trial".
- `primaryKeyword` = your first catalog query; `secondaryKeywords` 12+ (the other
  catalog queries, criterion terms, MYP years, cities, online/home/private).
- `h1` contains "MYP" and `shortLabel`; `heroTitle` contains `shortLabel`.
- `introSummary` 90-130 words, opens on the parent's real situation.
- `blocks` 10+, each `heading` + `body` 150+ words (aim 200-240) + 4+ `items`.
  Seven types appear **exactly once**: `matching_process`, `programmes`,
  `subjects`, `local_areas`, `schools`, `verification`, `tutoring_modes`.
  `intro`, `trust`, `cta` may repeat. Suggested use:
  `programmes` = Year 1-3 vs Year 4-5 (and the DP handover);
  `subjects` = the four criteria for your subject, one by one;
  `local_areas` = online worldwide + Indian cities with MYP schools (Gurugram,
  Delhi, Noida, Mumbai, Bangalore, Hyderabad, Pune) + where families abroad search
  (Dubai, Abu Dhabi, Singapore, Hong Kong, Bangkok, Jakarta, Doha). Vary them;
  `schools` = working with the school's unit plan and task calendar, the
  no-ghostwriting line; `verification` = what is checked before a tutor is matched;
  `tutoring_modes` = online vs home vs hybrid, honestly.
- **2+ block headings phrased as questions**, answered in the first 40-60 words.
- The page must name at least one criterion as "Criterion A/B/C/D".
- `comparison`: a real table, 4+ rows, every row's `cells` the same length as
  `columns` (e.g. one-to-one MYP tutor vs coaching batch vs school support vs
  self-study, on dimensions specific to your subject).
- `faqs` 14+, unique questions ending in "?", answers 55+ words (aim 70-110),
  first sentence answers directly. Include the catalog queries as natural questions.
- `finalCta` 70-110 words, ends on the contact route.
- `lastUpdated` exactly `"2026-12-14"`. **4,000+ words total**, aim 4,500-5,500.
- No duplicate block headings, FAQ questions, row labels or items within a block
  (each is a React key; a duplicate breaks the page).

## Voice

An experienced tutor talking to a busy, mildly sceptical parent. Specific, calm,
willing to say something unflattering. No "unlock your potential", no
exclamation marks, no hype. British spelling. Vary sentence length.

## Workflow

1. Read your catalog entry. Skim the reference once for shape.
2. Up to ~4 WebSearches if you need to confirm a criterion or task detail.
3. Write the whole file in one Write call, LF line endings.
4. Run `npx tsx scripts/myp-subjects/check.ts <slug>` and fix with Edit until PASS.
   An overlap failure against another MYP page means rewrite your sentences, not theirs.
5. Edit **no other file**: not the catalog, registry, gate, route, or another page.

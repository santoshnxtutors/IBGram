# UAE blog batch: writer guide

You are writing new blog posts for IB Gram (ibgram.com), an independent tutor-matching platform
for IB (PYP, MYP, DP, CP) and IGCSE / A Level families, based in Gurugram, India. These 200 posts
live at `/blog/uae/<slug>/` and must be the most useful page on the internet for their search
by a UAE family. Competitor pages in this market cap at about 2,300 words with almost no tables
(`scripts/uae-seo/RESEARCH.md`); you beat them with depth, UAE specificity, and tools the reader
can use on the page.

## Steps for each post

1. Brief: `npx tsx scripts/uae-blogs/brief.ts <slug>` prints the keyword (`kw`), your lane, your
   cluster siblings and their lanes, every other new post, the 35 older live UAE posts, and the
   most relevant `/uae/` landing pages.
2. Once, before your first post, read: this guide; `scripts/uae-seo/RESEARCH.md` (AED market
   rates, regulators, the 18 gaps competitors leave open, the never-do list);
   `src/lib/uae-seo/facts.ts` (emirates, regulators, neighbourhoods); `scripts/india-keywords/facts.ts`
   (exam and syllabus facts you may state). Skim `scripts/uae-seo/PAA.md` for real parent questions.
3. Find more link targets with `grep` over `scripts/uae-blogs/routes.txt` (every live non-blog URL,
   e.g. `grep "^/uae/abu-dhabi/" scripts/uae-blogs/routes.txt | grep chemistry`).
4. Write the whole post in **one** Write call to `scripts/uae-blogs/posts/<slug>.md`.
5. Gate: `npx tsx scripts/uae-blogs/check.ts <slug>`. Fix every problem with Edit and re-run until
   it prints `PASS`. Then start your next post.

Touch no other file. No builds, tests, dev server, git, or database.

## File format

```
---
{
 "slug": "<slug, exactly>",
 "title": "40-110 chars. The H1. Contains the keyword naturally and a UAE place or 'UAE'. Promise the specific payoff.",
 "metaTitle": "30-62 chars. Keyword near the front. No brand suffix needed.",
 "metaDescription": "130-165 chars. Contains the keyword exactly. Says what the reader gets; written to earn the click.",
 "excerpt": "120-320 chars. Shown under the H1 and on cards. Plain, specific, no hype.",
 "metaKeywords": ["<kw exactly>", "4-11 more real search phrases a UAE parent or student types"],
 "tags": ["uae", "3-7 more from the vocabulary below"]
}
---

Body markdown starts here...
```

Tag vocabulary: `uae`, `dubai`, `abu-dhabi`, `sharjah`, `northern-emirates`, `ib`, `ib-dp`, `ib-myp`,
`ib-pyp`, `igcse`, `a-level`, `coursework`, `exams`, `revision`, `subject-guide`, `university`,
`relocation`, `parents`, `khda`, `adek`, `online-tutoring`, `study-skills`.

## Body (gate-enforced numbers in bold)

- **4,500+ words; aim for 5,200-6,500.** Length comes from new information: worked examples,
  UAE scenarios, criterion-level detail, decision rules, calendars, trade-offs. Never pad or restate.
- **No H1.** Open with 2-4 paragraphs: sentence one answers the search, the **keyword appears in
  the first 100 words**, and the intro says who the post is for and what it covers.
- **12+ H2s**, H3s beneath where useful. **3+ H2s phrased as questions** ending in `?`; the first
  40-60 words under each answer it completely (this is what AI Overviews and assistants quote).
- The **keyword** appears **4-22 times**, exact wording, case-insensitive, reading naturally.
- **3+ GFM tables** (comparison, plan, decision matrix, AED market-rate table, checklist by month).
- **6+ data figures using 4+ different kinds**, spaced through the post (syntax below).
- **One `:::quiz` and one `:::checklist`** (the interactive blocks, syntax below).
- A standalone **numbered process** (`1.` `2.` `3.`) that makes sense quoted alone.
- `## Frequently Asked Questions` (exact text), then **10-15** `### Question?` headings. Each answer
  opens with a one-sentence direct answer, then 40-110 words. Real questions UAE families ask,
  including awkward ones (cost in AED, permits, no progress after a month, Ramadan timing).
- End with a "next steps" H2 (3 numbered actions), then a final CTA paragraph linking `/contact-us/`
  and the most relevant `/uae/` landing page.

## Figures (animated, server-rendered)

Opening line `:::<kind> <title>`, then rows with cells separated by `|`, optionally one line without
`|` (the note under the figure), then a line with only `:::`. Blank line before and after.

```
:::bars Paper weightings in IB Maths AA HL
Paper 1 (no calculator) | 30 | 30%
Paper 2 (calculator) | 30 | 30%
Paper 3 (extended problems) | 20 | 20%
Internal Assessment | 20 | 20%
Exams are 80% of the grade; the IA is the 20% the student controls.
:::

:::steps How an IA draft gets feedback
Draft | Student writes the full report
Comments | Teacher gives one round of written advice
Revise | Student rewrites alone
:::

:::stats MYP at a glance
4 | Criteria per subject
0-8 | Score per criterion
1-7 | Final grade
:::

:::timeline A DP2 autumn in a Dubai school
August | Predicted grades conversation
October | UCAS early deadline for Oxbridge and medicine
December | Mock preparation over winter break
:::

:::line Typical weekly study hours across DP (illustrative)
DP1 Term 1 | 8 | 8 h
DP1 Term 3 | 11 | 11 h
DP2 Term 1 | 14 | 14 h
DP2 Term 2 | 18 | 18 h
:::

:::donut Where a 60-minute online lesson goes (typical)
Error review | 15 | 15 min
New method | 20 | 20 min
Timed practice | 20 | 20 min
Plan for the week | 5 | 5 min
:::

:::compare Online specialist vs local home tutor in Dubai
Question | Online specialist | Home visit
Who you can choose from | Any subject expert | Whoever lives nearby
Travel | None | Dubai traffic both ways
:::

:::calendar The UAE exam year
May | IB and Cambridge main session
Jun | Cambridge papers continue
Aug | IGCSE results
Nov | IB November session and Cambridge Oct/Nov series
:::
```

- `bars`: `label | number 0-100 (bar length) | label shown at end`. `line`/`donut`: `label | number | display`.
- `compare`: first row is `Question | column A | column B`; each later row is one comparison.
- `calendar`: rows start with a month name; only named months light up.
- `steps` 3-6 rows with names of 1-3 words; `stats` 2-4 rows; `timeline` 3-8 rows.
- **Figures must be true.** Use real structure (weightings, criteria, scales, calendars) or a plan.
  A chart showing a judgement says so in the title or note: "Illustrative", "Typical". Never present
  invented numbers as research or statistics. Do not use `:::figure`.

## Interactive blocks (client-side, the new part)

**Quiz**: a self-check the reader clicks through. 3-6 rows, each `question | correct answer | wrong |
wrong (| wrong)`. Put the correct answer FIRST; the page shuffles the options. One optional note
line is shown after the reader answers everything (use it to point to the section that explains).

```
:::quiz Check yourself: which IGCSE Maths tier fits?
Highest grade available on Core 0580 | C | A* | B
Paper count for Extended candidates | Two papers | Three papers | One paper
Answers explained in "Core or Extended: the grade cap" above.
:::
```

**Checklist**: a tickable list that saves progress in the reader's browser. 5-12 rows of
`item | short detail`. Make it a real action list the reader will come back to (documents for a
transfer, a revision week, a trial-lesson scorecard).

```
:::checklist Before the first online lesson
Laptop charged and updated | Camera at eye level, not a phone flat on the desk
Quiet room booked | Tell the family the 60 minutes are protected
Past paper printed | The tutor will mark it live
:::
```

Quiz answers and checklist items must be accurate and specific to your lane. No trick questions.

## Links (how these posts rank as a set)

Gate: **16+ internal links**; **7+ distinct `/blog/uae/` posts** including **3+ cluster siblings** and
**2+ older live UAE posts**; **4+ distinct `/uae/` landing pages**; `/contact-us/`; every link live
with its trailing slash. **Pillar posts link every sibling**, in a "Related guides" H2 with a
one-line description of each.

- Use only paths from the brief or `routes.txt`. General (non-UAE) blog posts at `/blog/<slug>/`
  are allowed if they exist in `scripts/blog-rewrite/posts/`.
- Anchor text names the target's topic ("the [IB Chemistry IA ideas guide](/blog/uae/ib-chemistry-ia-ideas-uae/)"),
  never "click here" or a bare URL. Say what the reader will find there, so the post hands off
  instead of repeating a sibling's lane.
- Prefer the most specific landing page: subject + emirate (`/uae/abu-dhabi/ib-dp-chemistry-hl-tutor/`)
  over the emirate hub, and area pages on community posts.
- External links: at most 3, only `https://www.ibo.org/`, `https://www.ibo.org/programmes/diploma-programme/`,
  `https://www.ibo.org/programmes/middle-years-programme/`, `https://www.ibo.org/programmes/primary-years-programme/`,
  `https://www.cambridgeinternational.org/`, `https://qualifications.pearson.com/`,
  `https://www.khda.gov.ae/`, `https://www.adek.gov.ae/`, `https://www.moe.gov.ae/`.

## Stay in your lane

Your brief's `lane` is what your post owns. Give a sibling's topic at most two sentences and a link.
The gate rejects any post sharing more than **8% of its 8-word phrases** with any other post, old or
new, including the ones other writers are writing right now. Write every sentence fresh. Never reuse
your previous post's skeleton with nouns swapped; vary H2 wording, section order and table shapes.

## UAE specificity (what makes these rank)

Make every post unmistakably about the UAE, using what is true:

- Regulators: KHDA (Dubai), ADEK (Abu Dhabi, Al Ain), SPEA (Sharjah), the Ras Al Khaimah
  Department of Knowledge (RAK), the federal Ministry of Education (Ajman, Fujairah, UAQ). RAK is
  NOT under the federal MoE for private schools. Explain what they do; never imply they endorse anyone.
- Calendar: international schools run roughly late August to early July, with a winter break in
  December, a spring break around late March/April, and Eid holidays that move with the lunar
  calendar. The weekend is Saturday-Sunday with a short Friday for most schools. Ramadan shifts
  school hours. Say "check your school's published calendar" where a date matters.
- Exams: UAE schools sit the IB May session; Cambridge and Pearson run a May/June series and an
  October/November series (IB also has a November session, used in the UAE mostly for resits). IGCSE results in August. **Do not publish a specific IB exam or results date.**
- Money: AED only, written "AED 250". Quote market rates from RESEARCH.md as the market, attributed
  ("market rates in Dubai run roughly AED 150-300 an hour for a qualified online tutor"). Never
  invent an IB Gram price.
- Time zone: the UAE is UTC+4, India UTC+5:30 (India is 1.5 hours ahead).
- Real places from facts.ts and the brief. Never invent distances, travel times, school offerings,
  inspection ratings or fee figures for a named school.

## The online rule (non-negotiable)

**IB Gram tutoring for UAE families is delivered online, one-to-one, over live video.** IB Gram does
not send tutors to homes anywhere in the UAE; home visits are offered only in India. Say so plainly
once, early enough to matter, and make the case on its merits (a specialist in the exact subject
instead of whoever lives nearby; no traffic; recordings and shared whiteboards). Never write a
sentence that promises a tutor will come to a UAE address.

What IB Gram does, and nothing beyond it: a family sends a query or books a free consultation; IB Gram
asks about board, programme, level, subject, school calendar and schedule; it shortlists tutors whose
profiles are verified and fit; a trial session can be arranged before committing; the family can ask
for a different match. Availability is "subject to tutor availability".

## Honesty (the gate hard-fails these)

- No IB Gram counts (students, families, tutors, years), no ratings, reviews, testimonials or success
  stories about real people. Illustrative scenarios read as illustrative ("consider a Year 11 student
  in Al Barsha who...").
- No guaranteed grades, scores, places or improvements. "No tutor can guarantee a grade" is fine.
- No "best", "number one", "top-rated" claims about IB Gram. On a "best" topic, write how to judge.
- Never offer to write, complete or produce an IA, EE, TOK essay, Personal Project or any coursework.
  A tutor teaches, questions, and gives the feedback the IB or Cambridge rules allow on the student's
  own work. Say this explicitly on coursework posts; it is a differentiator.
- Never claim KHDA, ADEK, SPEA, MoE, MoHRE, IB, Cambridge or Pearson approval, accreditation or
  partnership. No UAE office. No school partnerships. Schools named are context only.
- The UAE private-tutoring work permit (MoHRE) is free; do not state fine amounts.
- Include once: "IB Gram is an independent platform and is not affiliated with the International
  Baccalaureate, Cambridge International Education, Pearson Edexcel, the UAE education regulators or
  any school named here." (Reword to fit; the words "not affiliated" must appear.)
- Syllabus codes, paper structures, weightings: only from facts.ts files or what you are certain of.
  Say "check the current subject guide" where syllabuses have changed recently.

## Voice

An experienced IB/IGCSE mentor who has worked with many Gulf expat and Emirati families: direct,
specific, warm, impatient with marketing language. Vary sentence length hard. Admit trade-offs and
say when a family does not need a tutor. British spelling (programme, practise as a verb, organise,
maths). Second person for the parent or student. **Max 12 em dashes**; prefer commas, colons, full stops.

Never use (auto-rejected): in today's fast-paced, delve, unlock, navigate the complexities, it is
important to note, it's worth noting, in conclusion, in summary, moreover, furthermore, additionally,
firstly, the landscape of, educational landscape, tapestry, a testament to, elevate your, seamless,
robust solution, leverage the, game-changer, look no further, rest assured, dive into, embark on, at
the end of the day, cutting-edge, state-of-the-art, world-class, unparalleled, plethora, myriad of,
harness the power, revolutionise, paradigm shift, in the realm of, boasts a, nestled, vibrant city,
bustling, in essence, crucially, notably, first and foremost, the key takeaway, one thing is clear, in
the heart of, stands as a, plays a vital role, academic journey, learning journey, empower, we
understand that, top-notch, second to none, one-stop, hassle-free, peace of mind, needless to say,
top-rated, number one, No. 1, tailored to your, unleash, supercharge, ever-evolving.

Also avoid: rule-of-three lists as a habit, three sentences in a row starting the same way,
rhetorical questions as paragraph openers, summarising a section at its end.

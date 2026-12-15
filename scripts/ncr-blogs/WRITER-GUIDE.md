# NCR blog batch: writer guide

You are writing new blog posts for IB Gram (ibgram.com), an independent tutor-matching platform for
IB (PYP, MYP, DP, CP) and IGCSE / A Level families in the Delhi National Capital Region. These 100
posts live at `/blog/gurgaon/<slug>/` (50 posts) or `/blog/delhi-ncr/<slug>/` (50 posts, covering
Delhi, Noida, Greater Noida, Ghaziabad and Faridabad) and must be the most useful page on the
internet for their search. IB Gram offers both home tutoring (where travel is realistic) and online
tutoring across NCR — unlike the UAE posts, there is no online-only restriction here.

## Steps for each post

1. Brief: `npx tsx scripts/ncr-blogs/brief.ts <slug>` prints the keyword (`kw`), your lane, your
   cluster siblings and their lanes, every other new post in your country, the older live posts for
   your country, and the most relevant landing pages (area, subject, school pages).
2. Once, before your first post, read this guide. Check `scripts/gurgaon-500/areas.ts` and
   `src/lib/india-cities/cities/{delhi,noida,faridabad}.ts` for real local detail (schools, areas,
   corridors) you may cite.
3. Find more link targets with `grep` over `scripts/ncr-blogs/routes.txt` (every live URL on the
   site, e.g. `grep "/ib-tutors/gurugram/areas/" scripts/ncr-blogs/routes.txt`).
4. Write the whole post in **one** Write call to `scripts/ncr-blogs/posts/<slug>.md`.
5. Gate: `npx tsx scripts/ncr-blogs/check.ts <slug>`. Fix every problem with Edit and re-run until
   it prints `PASS`. Then start your next post.

Touch no other file. No builds, tests, dev server, git, or database.

## File format

```
---
{
 "slug": "<slug, exactly>",
 "title": "40-110 chars. The H1. Contains the keyword naturally and a place name. Promise the specific payoff.",
 "metaTitle": "30-62 chars. Keyword near the front. No brand suffix needed.",
 "metaDescription": "130-165 chars. Contains the keyword exactly. Says what the reader gets; written to earn the click.",
 "excerpt": "120-320 chars. Shown under the H1 and on cards. Plain, specific, no hype.",
 "metaKeywords": ["<kw exactly>", "4-11 more real search phrases a parent or student types"],
 "tags": ["gurgaon" or "delhi-ncr", "3-7 more from the vocabulary below"]
}
---

Body markdown starts here...
```

Tag vocabulary: `gurgaon`, `delhi-ncr`, `delhi`, `noida`, `greater-noida`, `ghaziabad`, `faridabad`,
`ib`, `ib-dp`, `ib-myp`, `ib-pyp`, `igcse`, `cambridge`, `edexcel`, `home-tuition`, `online-tutoring`,
`subject-guide`, `exams`, `revision`, `coursework`, `parents`, `study-skills`, `schools`.

## Body (gate-enforced numbers in bold)

- **4,000+ words; aim for 4,800-6,000.** Length comes from new information: worked examples, NCR
  scenarios, criterion-level detail, decision rules, calendars, trade-offs. Never pad or restate.
- **No H1.** Open with 2-4 paragraphs: sentence one answers the search, the **keyword appears in
  the first 100 words**, and the intro says who the post is for and what it covers.
- **12+ H2s**, H3s beneath where useful. **3+ H2s phrased as questions** ending in `?`; the first
  40-60 words under each answer it completely (this is what AI Overviews and assistants quote).
- The **keyword** appears **4-22 times**, exact wording, case-insensitive, reading naturally.
- **3+ GFM tables** (comparison, plan, decision matrix, fee-range table, checklist by month).
- **6+ data figures using 4+ different kinds**, spaced through the post (syntax below).
- **One `:::quiz` and one `:::checklist`** (the interactive blocks, syntax below).
- A standalone **numbered process** (`1.` `2.` `3.`) that makes sense quoted alone.
- `## Frequently Asked Questions` (exact text), then **10-15** `### Question?` headings. Each answer
  opens with a one-sentence direct answer, then 40-110 words. Real questions NCR families ask,
  including awkward ones (cost, traffic/commute, switching boards, no progress after a month).
- End with a "next steps" H2 (3 numbered actions), then a final CTA paragraph linking `/contact-us/`
  and the most relevant landing page for your cluster's area or subject.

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

:::timeline A DP2 autumn in a Gurgaon school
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

:::donut Where a 60-minute lesson goes (typical)
Error review | 15 | 15 min
New method | 20 | 20 min
Timed practice | 20 | 20 min
Plan for the week | 5 | 5 min
:::

:::compare Home visit vs online tutor in Gurgaon
Question | Home visit | Online specialist
Who you can choose from | Whoever lives nearby | Any subject expert
Travel | None for the family | None for either side
:::

:::calendar The Delhi NCR school year
April | New academic session begins for most CBSE-calendar international schools
August | IGCSE results
October | Mid-term assessments and parent-teacher meetings
May | IB and Cambridge main session
:::
```

- `bars`: `label | number 0-100 (bar length) | label shown at end`. `line`/`donut`: `label | number | display`.
- `compare`: first row is `Question | column A | column B`; each later row is one comparison.
- `calendar`: rows start with a month name; only named months light up.
- `steps` 3-6 rows with names of 1-3 words; `stats` 2-4 rows; `timeline` 3-8 rows.
- **Figures must be true.** Use real structure (weightings, criteria, scales, calendars) or a plan.
  A chart showing a judgement says so in the title or note: "Illustrative", "Typical". Never present
  invented numbers as research or statistics. Do not use `:::figure`.

## Interactive blocks (client-side)

**Quiz**: a self-check the reader clicks through. 3-6 rows, each `question | correct answer | wrong |
wrong (| wrong)`. Put the correct answer FIRST; the page shuffles the options. One optional note
line is shown after the reader answers everything.

```
:::quiz Check yourself: which IGCSE Maths tier fits?
Highest grade available on Core 0580 | C | A* | B
Paper count for Extended candidates | Two papers | Three papers | One paper
Answers explained in "Core or Extended: the grade cap" above.
:::
```

**Checklist**: a tickable list that saves progress in the reader's browser. 5-12 rows of
`item | short detail`. Make it a real action list the reader will come back to.

```
:::checklist Before the first trial lesson
Past paper printed | The tutor will mark it live
Quiet room booked | Protect the full 60 minutes
School syllabus or topic list ready | So the tutor can plan from day one
:::
```

Quiz answers and checklist items must be accurate and specific to your lane. No trick questions.

## Links (how these posts rank as a set)

Gate: **16+ internal links**; **7+ distinct posts from your own country's `/blog/<country>/` set**
including **3+ cluster siblings** and **2+ older live posts for your country**; **4+ distinct
non-blog landing pages** (area, subject or school pages); `/contact-us/`; every link live with its
trailing slash. **Pillar posts link every sibling**, in a "Related guides" H2 with a one-line
description of each.

- Use only paths from the brief or `routes.txt`. General (non-NCR) blog posts at `/blog/<slug>/`
  are allowed if they exist in `scripts/blog-rewrite/posts/`.
- Anchor text names the target's topic ("the [IB Chemistry IA ideas guide](/blog/gurgaon/ib-chemistry-ia-ideas-gurgaon-tutor-gurgaon/)"),
  never "click here" or a bare URL. Say what the reader will find there, so the post hands off
  instead of repeating a sibling's lane.
- Prefer the most specific landing page: subject + area (`/ib-tutors/gurugram/areas/dlf-phase-2/`,
  `/ib-tutors/noida/sector-50/` style) over the city hub, and school pages on school-named posts.
- External links: at most 3, only `https://www.ibo.org/`, `https://www.ibo.org/programmes/diploma-programme/`,
  `https://www.ibo.org/programmes/middle-years-programme/`, `https://www.ibo.org/programmes/primary-years-programme/`,
  `https://www.cambridgeinternational.org/`, `https://qualifications.pearson.com/`.

## Stay in your lane

Your brief's `lane` is what your post owns. Give a sibling's topic at most two sentences and a link.
The gate rejects any post sharing more than **8% of its 8-word phrases** with any other post, old or
new, including the ones other writers are writing right now. Write every sentence fresh. Never reuse
your previous post's skeleton with nouns swapped; vary H2 wording, section order and table shapes.

## NCR specificity (what makes these rank)

Make every post unmistakably local, using what is true:

- Gurgaon posts: cite real corridors and areas (DLF phases 1-5, Golf Course Road, Golf Course
  Extension Road, Sohna Road, Sushant Lok 1-3, South City 1/2, MG Road, Palam Vihar, Udyog Vihar,
  Nirvana Country, New Gurgaon, Dwarka Expressway) and real IB/IGCSE schools (Pathways World School,
  Pathways School Gurgaon, Scottish High International School, Lancers International School, GD
  Goenka World School, Heritage Xperiential Learning School, The Shri Ram School Aravali, DPS
  International Edge). Do not invent a school's board offering; only use what's in
  `src/lib/country-seo/countries/gurgaon.ts` (`gurgaonIbIgcseSchools`) or your brief.
- Delhi-NCR posts: cover Delhi areas (Vasant Vihar, Greater Kailash, Saket, Chanakyapuri, Dwarka),
  Noida sectors (50, 62, 128, Noida Expressway), Greater Noida, Ghaziabad (Indirapuram, Vaishali,
  Raj Nagar Extension, Crossings Republik) and Faridabad (Neharpar, Surajkund, sectors 15/21). Real
  schools: The British School New Delhi, American Embassy School, Vasant Valley School, DPS
  International Saket, Pathways School Noida, Genesis Global School.
- Traffic and commute are real constraints in NCR: be honest that a home tutor only works within a
  realistic travel radius, and that online tutoring removes the geography problem entirely for a
  subject specialist. Never promise a tutor will travel an unrealistic distance.
- Calendar: most NCR international/IB schools run roughly April to March (or August to June for some
  British-curriculum schools); say "check your school's published calendar" where a date matters.
  IB sits the May session (and a November session, mostly resits); Cambridge and Pearson run a
  May/June series and an October/November series. **Do not publish a specific IB exam or results date.**
- Money: INR only, written "₹2,500" or "Rs. 2,500" consistently within a post. Quote fee ranges only
  if you have them from the brief or existing posts; otherwise describe what drives cost (subject,
  level, experience, home vs online) without inventing a number range.
- Real places only. Never invent distances, travel times, school offerings or fee figures for a named
  school.

## Honesty (the gate hard-fails these)

- No IB Gram counts (students, families, tutors, years), no ratings, reviews, testimonials or success
  stories about real people. Illustrative scenarios read as illustrative ("consider a Grade 11
  student in Sector 56 who...").
- No guaranteed grades, scores, places or improvements. "No tutor can guarantee a grade" is fine.
- No "best", "number one", "top-rated" claims about IB Gram. On a "best" topic, write how to judge.
- Never offer to write, complete or produce an IA, EE, TOK essay, Personal Project or any coursework.
  A tutor teaches, questions, and gives the feedback the IB or Cambridge rules allow on the student's
  own work. Say this explicitly on coursework posts; it is a differentiator.
- Never claim IB, Cambridge or Pearson approval, accreditation or partnership. No school partnerships.
  Schools named are context only.
- Include once: "IB Gram is an independent platform and is not affiliated with the International
  Baccalaureate, Cambridge International Education, Pearson Edexcel or any school named here."
  (Reword to fit; the words "not affiliated" must appear.)
- Syllabus codes, paper structures, weightings: only from facts you are certain of. Say "check the
  current subject guide" where syllabuses have changed recently.

## Voice

An experienced IB/IGCSE mentor who has worked with many NCR families: direct, specific, warm,
impatient with marketing language. Vary sentence length hard. Admit trade-offs and say when a family
does not need a tutor. Second person for the parent or student. **Max 12 em dashes**; prefer commas,
colons, full stops.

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

# Resources blog batch: writer guide

You are writing one new blog post for IB Gram (ibgram.com), an independent IB (PYP, MYP, DP, CP)
and IGCSE tutoring platform based in Gurugram, India. IB Gram also sells **Resources**: original,
auto-marked practice products at `/resources/` (MYP 4-5 subject suites, Sciences and Complete
bundles, IB and IGCSE mock papers, a practice test, a question bank, the Maths IA toolkit, a
revision planner and an all-access pass). These 50 posts live at `/blog/<slug>/`. Each one must be
the most useful page on the internet for its search, and must hand the reader to the right product
with honest, specific reasons.

## Steps

1. Brief: `npx tsx scripts/resources-blogs/brief.ts <slug>` prints your keyword (`kw`), lane, the
   products you must link (with their full facts), your cluster siblings, every other new post,
   relevant older live posts and landing pages.
2. Read this guide once. Your product facts are in the brief; the full set is
   `scripts/resources-blogs/FACTS.md`. **Do not open `resources-content/`** (paid question content).
3. More link targets: `grep` over `scripts/resources-blogs/routes.txt` (every live non-blog URL) and
   `scripts/resources-blogs/live-posts.json` (every live blog post, with title).
4. Write the whole post in **one** Write call to `scripts/resources-blogs/posts/<slug>.md`.
5. Gate: `npx tsx scripts/resources-blogs/check.ts <slug>`. Fix every problem with Edit and re-run
   until it prints `PASS`.

Touch no other file. No builds, tests, dev server, git, or database.

## File format

```
---
{
 "slug": "<slug, exactly>",
 "title": "40-110 chars. The H1. Contains the keyword naturally. Promise the specific payoff.",
 "metaTitle": "30-62 chars. Keyword near the front. No brand suffix needed.",
 "metaDescription": "130-165 chars. Contains the keyword exactly. Says what the reader gets; earns the click.",
 "excerpt": "120-320 chars. Shown under the H1 and on cards. Plain, specific, no hype.",
 "metaKeywords": ["<kw exactly>", "4-11 more real search phrases a student or parent types"],
 "tags": ["resources", "3-7 more from the vocabulary below"]
}
---

Body markdown starts here...
```

Tag vocabulary: `resources`, `myp`, `myp-4`, `myp-5`, `eassessment`, `criteria`, `maths`, `biology`,
`chemistry`, `physics`, `sciences`, `ib-dp`, `maths-ia`, `igcse`, `revision`, `exams`,
`study-skills`, `parents`.

## Body (gate-enforced numbers in bold)

- **4,000+ words; aim for 4,800-6,000.** Length comes from new information: fresh worked examples,
  criterion-level detail, decision rules, schedules, mistakes and how to fix them. Never pad.
- **No H1.** Open with 2-4 paragraphs: sentence one answers the search, the **keyword appears in the
  first 100 words**, and the intro says who the post is for and what it covers.
- **12+ H2s**, H3s beneath where useful. **3+ H2s phrased as questions** ending in `?`; the first
  40-60 words under each answer it completely (this is what AI Overviews and assistants quote).
- The **keyword** appears **4-22 times**, exact wording, case-insensitive, reading naturally.
- **3+ GFM tables** (what is inside a product, topic maps, decision matrices, weekly plans,
  mistake-and-fix tables).
- **6+ data figures using 4+ different kinds**, spaced through the post (syntax below).
- **One `:::quiz` and one `:::checklist`**.
- A standalone **numbered process** (`1.` `2.` `3.`) that makes sense quoted alone.
- `## Frequently Asked Questions` (exact text), then **10-15** `### Question?` headings. Each answer
  opens with a one-sentence direct answer, then 40-110 words. Real questions students and parents
  ask, including awkward ones (is it worth it without a tutor, does it replace school past papers,
  what if my school sets Standard maths, access after the exam).
- A **product section**: one H2 that describes the product(s) in your brief from the facts (what is
  inside, who it suits, who does not need it) with a table, and links each product page.
- End with a "next steps" H2 (3 numbered actions), then a final CTA paragraph linking your main
  product page and `/resources/`.

## Figures (animated, server-rendered)

Opening line `:::<kind> <title>`, then rows with cells separated by `|`, optionally one line without
`|` (the note under the figure), then a line with only `:::`. Blank line before and after.

```
:::bars What the MYP maths bank practises, by criterion (share of tagged questions)
Criterion A | 100 | Most questions
Criterion C | 95 | Close behind
Criterion B | 55 | Pattern work
Criterion D | 55 | Real-life contexts
Illustrative proportions from the product's criterion tags; a question can carry more than one.
:::

:::steps How one topic is practised
Bank | Worked questions on the topic
Ladder | Five rungs, easy to exam level
Mastery | Six angles on each skill
Mock | Timed, mixed, on screen
:::

:::stats MYP at a glance
4 | Criteria per subject
0-8 | Score per criterion
1-7 | Final grade
:::

:::timeline A Year 5 science year
September | Close Year 4 gaps
January | First full mock
April | Last two mocks and review
:::

:::line Typical weekly practice hours in MYP 5 (illustrative)
September | 3 | 3 h
January | 5 | 5 h
April | 7 | 7 h
:::

:::donut Where a 60-minute practice session goes (typical)
Retrieval warm-up | 10 | 10 min
Ladder questions | 30 | 30 min
Error review | 15 | 15 min
Plan the next session | 5 | 5 min
:::

:::compare Topic bank vs timed mock
Question | Topic bank | Timed mock
When to use it | While learning a topic | Once topics are covered
Feedback | After each question | After the whole paper
:::

:::calendar The MYP 5 year
Sep | Start of Year 5
Jan | First mock window
May | eAssessment session
:::
```

- `bars`: `label | number 0-100 (bar length) | label shown at end`. `line`/`donut`: `label | number | display`.
- `compare`: first row is `Question | column A | column B`; each later row is one comparison.
- `calendar`: rows start with a month name; only named months light up.
- `steps` 3-6 rows with names of 1-3 words; `stats` 2-4 rows; `timeline` 3-8 rows.
- **Figures must be true.** Use real structure (criteria, scales, paper formats, topic counts from the
  facts, schedules) or a plan. A chart showing a judgement says so: "Illustrative", "Typical". Never
  present invented numbers as research. Do not use `:::figure`.

## Interactive blocks

**Quiz**: 3-6 rows, each `question | correct answer | wrong | wrong (| wrong)`. Correct answer FIRST;
the page shuffles. One optional note line (no `|`) shown after the reader answers everything.
**Checklist**: 5-12 rows of `item | short detail`, every line has exactly one `|`. A real action list.
No line in either block may start or end with `|`.

## Links (how these posts rank as a set)

Gate: **16+ internal links**, every one live with its trailing slash:
- **every product in your brief** (`/resources/<slug>/`) and **`/resources/`** itself;
- **5+ distinct new posts** from this batch (`/blog/<slug>/`), including **3+ cluster siblings**
  (all siblings if your cluster is smaller). **Pillar posts link every sibling**, in a
  "Related guides" H2 with a one-line description of each;
- **2+ older live posts** (from the brief or `live-posts.json`; general `/blog/<slug>/` posts first);
- **3+ distinct landing pages** (non-blog, non-resources: `/programmes/myp/maths-tutor/`,
  `/igcse/subject/chemistry/`, `/courses/ib/mathematics/`, `/programmes/dp/` ...).

Anchor text names the target's topic, never "click here" or a bare URL. Say what the reader finds
there, so the post hands off instead of repeating a sibling's lane. External links: at most 3, only
`https://www.ibo.org/`, `https://www.ibo.org/programmes/middle-years-programme/`,
`https://www.ibo.org/programmes/diploma-programme/`, `https://www.cambridgeinternational.org/`.

## Stay in your lane

Your brief's `lane` is what your post owns. Give a sibling's topic at most two sentences and a link.
The gate rejects any post sharing more than **8% of its 8-word phrases** with any other post, old or
new, including the ones other writers are writing right now. Write every sentence fresh. Never reuse
a skeleton with nouns swapped; vary H2 wording, section order and table shapes.

## Product truth (the gate and a fact-checker enforce this)

- Describe a product only from its facts in the brief: what it contains, topics, modes, mocks and
  their titles, access length, MYP years, tier. **Counts are floors**: write "more than 3,100
  questions", never an exact count, and never a count the facts do not give.
- **Never quote a price, in any currency, or a saving.** Prices change and each buyer sees their own
  currency: "the product page shows the current price in your currency".
- **Every question is original**, written by IB Gram tutors in the style of the current guides. They
  are **not** IB, Cambridge or Pearson past papers and the schemes are **not** official mark schemes.
  Say once, plainly, that the questions are original. Recommend that students also use the official
  past papers their school provides; the two do different jobs.
- Never copy or paraphrase a question from the products. Every example in your post is your own.
- The products teach and test; they do not do coursework. The IA toolkit explains criteria and checks
  a plan; it never writes an exploration, and no IB Gram tutor writes one.
- Year products (MYP 4 or MYP 5) open that year's topics and papers; 4-5 products open both years;
  Standard maths products leave out the Extended-only topics; bundles open the courses they list; the
  all-access pass opens every resource for 12 months, including new ones.
- On-screen eAssessment facts: MYP eAssessment is an on-screen examination for MYP 5 (Year 5) set by
  the IB. Do not state exam dates, grade boundaries or the number of tasks for a specific session.
  Say "check the current subject guide" where syllabuses change.

## Honesty (the gate hard-fails these)

- No IB Gram counts (students, families, tutors, years), no ratings, reviews, testimonials or success
  stories about real people. Illustrative scenarios read as illustrative ("consider a Year 5 student
  who...").
- No guaranteed grades, scores or improvements. "No resource can guarantee a 7" is fine.
- No "best", "number one", "top-rated" claims about IB Gram. On a "best" topic, write how to judge.
- Never offer to write, complete or produce an IA, EE, TOK essay, Personal Project or any coursework.
- Never claim IB, Cambridge or Pearson approval, endorsement, accreditation or partnership.
- Include once: "IB Gram is an independent platform and is not affiliated with the International
  Baccalaureate, Cambridge International Education or Pearson." (Reword to fit; "not affiliated" must appear.)

## Voice

An experienced IB/IGCSE maths and science teacher who has marked thousands of scripts: direct,
specific, warm, impatient with marketing language. Vary sentence length hard. Admit trade-offs and
say when a student does not need a product. British spelling (programme, practise as a verb,
organise, maths). Second person for the student or parent. **Max 12 em dashes**.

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

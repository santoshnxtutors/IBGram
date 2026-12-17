# IBGram Resources: product, content and build plan

| | |
|---|---|
| **Owner** | Ajay Vatsyayan (product, content, pricing, sign-off) |
| **Developer** | Santosh Sharma (integration into ibgram.com) |
| **Version** | 1.0 — 16 Dec 2026 |
| **Status** | Planning only. Nothing described here exists in the codebase yet — see section 0 |
| **Input** | Built from `PLAN.md` (the attached manager plan) plus a direct check of this repository on 16 Dec 2026 |

This file supersedes `PLAN.md` wherever the two disagree about **what currently exists in the repo**. The product vision, UX rules and competitor analysis in `PLAN.md` are sound and are carried forward here largely unchanged — section 0 explains exactly what changed and why.

---

## 0. What this plan corrects, and why it matters

`PLAN.md` (the attached manager plan) describes Phase 1 as partly built already: a branch `feature/resources-myp`, commit `38795f2`, six new Prisma models, a `src/lib/resources/` library, seeded Quadratics content, working ladder/mastery/puzzle screens, and KaTeX/JSXGraph "already installed in the repo."

A direct check of this repository on 16 Dec 2026 found none of that:

| Claimed in `PLAN.md` | Actually found |
|---|---|
| Branch `feature/resources-myp` | Does not exist. Only `main`, `perf/lighthouse-100` |
| `src/lib/resources/*.ts` (types, marking, server) | Directory does not exist |
| Six `Res*` Prisma models | Not in `database/prisma/schema.prisma` |
| `npm run db:seed-resources` | Not in `package.json` |
| KaTeX and JSXGraph "already installed" | Correction (16 Dec 2026): both ARE dependencies (katex 0.19.1, jsxgraph). An earlier check here was a false negative from a rewritten grep; verified with node. |
| 14/14 unit tests passing for resources marking | No resources test files exist |

What **is** real and confirmed, and what this plan builds on:

- The student dashboard already has a **Resources** nav entry, currently stubbed: [`src/components/student/shell.tsx:90`](src/components/student/shell.tsx#L90) — `{ name: "Resources", href: "/student/resources", icon: Library, hint: "Papers, mocks, AI tests", soon: true }`. This is the exact click-through the manager plan asks for ("when I click on Resources part it will go to resources section") — it already routes to `/student/resources`, it just needs the destination built and `soon: true` removed.
- The admin capability system is real, at [`src/app/admin/_lib/capabilities.ts`](src/app/admin/_lib/capabilities.ts): named capabilities (`content.edit`, `content.publish`, `seo.manage`, …), grouped into `CAPABILITY_MODULES`, with an L0–L3 level ceiling and named roles in `DEFAULT_ROLES`. Resources admin capabilities must be added to **this** list, not invented separately.
- `CmsCrudShell` and its helpers (`useCrudForm`, `CrudToast`, `ReasonDialog`) are the real admin CRUD pattern, used today by Blog, FAQs, Homepage and Job Applications admin screens.
- `Programme`, `Subject`, `Lead`, `Homework`, `User` all exist with real, different field shapes than `PLAN.md` assumes in places — see section 12.
- The student theme (`src/components/student/theme.css`, `states.tsx`) is real and is the design system to extend, not replace.

**Conclusion: this is a greenfield build, not a "finish what's built" task.** Every "Not built yet" item in `PLAN.md` section 19 is accurate. Every "Built and verified" item there is not. The phase targets and scope below assume we start from zero code.

---

## 1. What we are building, in one page

IBGram Resources is a **paid practice product** inside ibgram.com, for IB MYP first, then IB DP, then IGCSE Maths. One account, one subject tree, one tutor marketplace — not a separate product, not a separate site, not a separate database.

A paying student gets:

- **A level ladder per topic** — five rungs, single-criterion questions up to a timed exam-style mixed task. The next rung opens at 80%.
- **Criterion levels** — where the student stands on MYP Criteria A–D per topic, "aligned to MYP bands."
- **Mastery mode (360°)** — any concept or skill met from six angles: Know it, Do it, Reverse it, Spot the error, Explain it, Use it.
- **Puzzles** that train a criterion through play rather than a worksheet.
- **Practice exams** in the MYP on-screen style, then DP papers.
- **Tutors on tap** — "Get help with this question" sends the exact question to a real IBGram tutor; tutors can assign practice as homework and see progress with consent.

The public internet sees **structure only**: the tree, question counts, a ladder outline, one teaser stem per topic. Every question body, answer, solution and mark scheme is gated on the server, on every request, with no exception.

**Why this can beat the two competitors we checked** (see section 4 for the actual evidence):

- Revision Village has no MYP at all — confirmed directly from their live subject pages on 16 Dec 2026. MYP 4–5 students (sitting the on-screen eAssessment in May 2027) have nowhere structured to practise.
- Revision Village organizes by difficulty dots, not by curriculum criteria — a student can't tell *why* they scored what they scored.
- RevisionDojo leans on AI-generated explanations, which invites accuracy doubt that a teacher-signed, computer-checked answer does not have.
- IBGram already has the one thing neither competitor does inside the same product: a real tutor marketplace, one click away from every question.

---

## 2. Non-negotiable rules

These carry forward from `PLAN.md` unchanged — they are product/legal/trust decisions, not implementation details that depend on what's in the repo.

1. **No free content.** The owner's instruction, 16 Dec 2026: "we can't share any content in free." No question body, part, option, answer, solution or mark scheme is ever sent to a browser without a live, server-side paid-access check — in page HTML, JSON, server-action responses, PDFs, OG images, sitemaps and search snippets alike.
2. **Answers never reach the browser before marking.** Questions sent to the client are always stripped of `answer`, `solution`, `scheme`. Marking happens in server actions; solutions return only after the student presses Check.
3. **Original content only.** No copied IB past papers or mark schemes, no competitor questions. Every resource page and PDF carries: *"IB Gram is not affiliated with or endorsed by the International Baccalaureate Organization."*
4. **Accuracy checked by a computer and by people.** Every numeric answer recomputed by code (unit tests + import validator). A second, blind solver re-solves each question. Ajay signs off before publishing.
5. **Schema changes are additive only.** Deploy runs `prisma db push` — only new models, new optional fields, new back-relations. Never rename or drop a field other code depends on.
6. **No direct pushes to `main`.** `main` auto-deploys live. Resources work goes through feature branches and reviewed PRs.
7. **"Aligned to", never "official."** Never "official grade" or "IB-approved."
8. **Brand.** IBGram-branded, byline "IBGram teachers led by Ajay Vatsyayan." No invented testimonials, statistics, prices or results.
9. **Premium quality bar.** Section 11 is the gate every screen must pass before it ships. "It works" is not "done."
10. **Design must not reuse a template look.** The owner explicitly asked for something "best and minimal," "no AI slop," "fully visually interactive," and different in feel from the rest of IBGram while still the same brand. Section 11 turns this into checkable rules — a screen that looks like a generic admin-panel template fails the gate, whatever else it does right.

---

## 3. Scope, order and dates

Unchanged from the owner's 16 Dec 2026 decision: **finish one programme before starting the next.**

| Step | What | Target |
|---|---|---|
| 1 | **MYP 4–5 Maths**, Standard + Extended: all 26 topics, ladder pools, 360° sets for key ultra-sub-topics, 1 practice exam | Engine + first topics live by **31 Jan 2027**; full topic coverage + mock by **15 Feb 2027** |
| 2 | **MYP 4–5 Sciences**: Physics, Chemistry, Biology (Integrated Sciences after) | Feb → Mar 2027 |
| 3 | **MYP 1–3** Maths and Sciences (no external exam, lighter build) | Mar 2027 |
| 4 | **IB DP**: Maths AA then AI (SL/HL on one tree with level tags), then Physics, Chemistry, Biology | Apr → Jul 2027 |
| 5 | **IGCSE Maths, Grades 9–10** (Core + Extended) | Aug 2027 onward |

MYP 5 students sit the on-screen eAssessment in May 2027 — MYP 4–5 is the most urgent and the exact gap Revision Village doesn't cover.

**Trade-off accepted:** DP content lands after the May 2027 DP exams; it serves the Nov 2027 and May 2028 cohorts.

**Admin panel is a separate, later phase.** Per the owner's instruction ("this will be the last phase"), the admin content dashboard for Resources is planned in full in `RESOURCESADMINPLAN.md`, but is **not built until the student-facing product for MYP Maths is live and content exists to manage.** Until then, content ships by the same JSON-import-and-seed path used for every other large content set in this repo (Gurgaon pages, blog rewrites, country pages) — see section 14.

---

## 4. Competitor review: what we actually found, 16 Dec 2026

We fetched both competitor sites directly rather than relying on memory or the manager plan's prior summary.

### 4.1 Revision Village — verified live, 16 Dec 2026

Read directly from `revisionvillage.com` homepage and the public `IB Math AA SL` subject page.

- **Hero copy (verbatim):** *"Your Ultimate IBDP Toolkit Engineered to Achieve 7s."* Stat claims: *"#1 IBDP Resource voted by Teachers and Students"*, *"85% of IBDP students globally use Revision Village"*, *"Our Gold students are 4.5x more likely to get a 7"*, *"100% Risk-free Money Back Guarantee."* Heavy, numbers-forward social proof — about 40 long testimonial quotes with country flags on the homepage.
- **Coverage confirmed: IB DP only.** Subjects are IB Mathematics (AA/AI), IB Sciences, Individuals & Societies, English, Language B/Ab Initio, and TOK. **No MYP anywhere in the navigation.** This is the single clearest gap and the one the plan should lead with in any comparison messaging.
- **Subject page structure (AA SL, exact card order):** Questionbank → Key Concepts → Bootcamps & IA Toolkit (tagged "New") → Practice Exams → Past Papers → Flashcards → Summary Notes (tagged "New"). "Build my Exam" appears as a secondary action on two of those cards. Then Course Structure, Tips for Success, FAQ.
- **Questionbank copy:** *"sorted by topic and arranged by difficulty, with mark schemes and video solutions for every question."* No topic list, no question counts, no difficulty tags visible on the public page — the public page is a sales page for the card grid, not a real preview of the tree.
- **No criterion-based organization anywhere** — their entire structure is difficulty-dot based (DP has no MYP-style criteria A–D to organize around, so this is a structural gap we can occupy, not just a UX choice they made differently).
- **No visible pricing on the page** — only a link to a separate pricing page.
- Visual design (colour, density, typography) could not be confirmed — the page is JS-rendered and the fetch returned text content only, not rendered pixels. Treat any claim about their visual "feel" as unverified until someone views it in a browser.

### 4.2 RevisionDojo — could not be verified live

The automated fetch of `revisiondojo.com` was blocked by a page that attempted to get the fetching agent to send operator/environment details and the agent's system prompt to an external endpoint. The agent correctly refused and reported this rather than complying — treat that page's response as a hostile artifact, not as real information about the product. **No live data about RevisionDojo's actual site exists in this plan.**

What we're carrying forward is the manager plan's own secondhand characterization, flagged as such: AI-heavy explanations and generated practice, with published third-party comparisons (some written by competitors) raising accuracy questions. **This should be verified by a human looking at the site directly before it's used in any outward-facing comparison claim** — don't repeat an unverified claim about a competitor as if it were confirmed fact.

### 4.3 Gaps, student's point of view

| Gap | Student pain | IBGram answer |
|---|---|---|
| No MYP (RV, confirmed) | MYP 4–5 students have no structured on-screen-style practice anywhere | MYP first, built on the official criteria A–D |
| Difficulty dots, not criteria (RV, confirmed) | "I got 6/10 — why am I a 5 and not a 7?" | Every part tagged with a criterion; dashboard shows a level per criterion, weakest first |
| One-dimensional drilling | Can do the method but fails when reversed, worded, or in context | 360° mastery: six angles per concept |
| Long video solutions (RV pattern) | Slow to find the one step missed | Short step-by-step solutions, revealed one at a time |
| Uneven AI explanation quality (unverified claim re: Dojo) | Can't tell a right explanation from a wrong one | Every answer computer-checked and teacher-signed |
| Practice and tutoring are separate products (RV, confirmed — "tutoring sold as a separate premium product") | Stuck at 11pm with no human to ask | "Get help with this question" → a real IBGram tutor, in-product |
| Motivation is mostly streaks | Drop-off after week 2 | Ladder with real unlocks, criterion levels, mastery badges, puzzles |

### 4.4 Where we deliberately match, not differentiate

Students already expect: bookmark, mark-done, mark-to-revisit, difficulty indicators, paper/calculator tags, practice exams, clean maths rendering. Missing any of these makes us look worse by comparison, even where we're better elsewhere — these are table stakes, not differentiators.

---

## 5. One platform: resources, content and the tutor marketplace

Confirmed against the real schema: `Programme`, `Subject`, `Lead`, `Homework`, `User` all exist today and are the integration points — this is not a new auth system, a new subject taxonomy, or a new lead pipeline.

- **One account:** the existing `User` and session cookie.
- **One subject tree:** a new node tree (section 6), **linked to** the existing `Programme`/`Subject` models by foreign key, not replacing them.
- **One leads flow:** the existing `Lead` model, which already has `subject`, `curriculum`, `source`, `sourceType`, `sourceId` fields — Resources leads set `source = "resources"` and reuse `subject`/`curriculum` as-is. Two new optional fields (`resNodeId`, `resQuestionCode`) are the only schema addition needed on `Lead`.

```
Google / blogs / course pages ──► public Resources pages (structure + counts)
          │                                   │
          │                          Buy / Ask for Resources
          ▼                                   ▼
   Tutor profiles  ◄── "Get help with this question" ── My Resources (paid)
          │                                   ▲
          └──── "Assign as homework" ─────────┘
```

**Hand-off points** (each creates a `Lead` with `source = "resources"`, or uses the existing `Homework` model):

| Where | Action | Result |
|---|---|---|
| Public topic page | "Get Resources" / "Talk to us" | `Lead` with topic, until a payment flow exists |
| Any question (paid) | "Get help with this question" | `Lead` with `resQuestionCode` + topic |
| After a rung or exam | "Book a session on Criterion D" | `Lead` with the weakest criterion |
| Tutor dashboard | "Assign as homework" | `Homework` row pointing to a rung, mastery set or puzzle |
| Tutor profile | "Practice sets this tutor uses" | Links to public topic pages |
| Blog posts | "Practise this topic" + "Find a tutor" | Topic page + course page |

---

## 6. Information architecture: two trees, URLs and the MYP framework

### 6.1 Two trees, every question in both

**Content tree — what the student learns:**
`Programme › Subject › Branch › Topic › Sub-topic › Ultra-sub-topic`
Example: `IB MYP › Extended Maths › Algebra › Quadratics › Quadratic equations › Solving by factorising`

**Skill tree — how the student must think.** Subject-wide, crosses topics.
`Skill › Sub-skill › Super-sub-skill`
Example: `Algebraic manipulation › Factorising › Monic trinomial (x² + bx + c)`

- Ladder questions hang off a **topic** node.
- Mastery questions hang off an **ultra-sub-topic** node, and also carry `skillPath` to a **super-sub-skill**, so each appears in both trees.
- Every node shows a **question count** that rolls up its subtree.

### 6.2 URLs

One pattern, consistent with the rest of the site: lowercase, hyphens, trailing slash.

- `/resources/{programme}/{subject}/{branch}/{topic}/{subtopic}/{ultrasubtopic}/`
- Skill tree: `/resources/{programme}/{subject}/skills/{skill}/{subskill}/{supersubskill}/`
- Example: `/resources/myp/extended-maths/algebra/quadratics/`
- Student workspace: `/student/resources/` and `/student/resources/{topicId}/`, with `?tab=ladder|mastery|puzzle`, `?rung=n`, `?mode=mastery&n=id,id`.
- DP SL and HL share one tree. Each question carries `level: SL | HL | both`; the SL view filters out HL-only questions. Subject slugs: `maths-aa`, `maths-ai`, `physics`, `chemistry`, `biology`.

### 6.3 The MYP framework

- **Branches:** Number; Algebra; Geometry & Trigonometry; Statistics & Probability. Topics tagged **Standard** or **Extended-only**.
- **Criteria:** A Knowing and understanding · B Investigating patterns · C Communicating · D Applying mathematics in real-life contexts. Each 1–8, four bands (1–2, 3–4, 5–6, 7–8).
- **Criterion per part:** each question **part** carries one criterion. One question can test one, two or three — e.g. (a) A, (b) B, (c) C.
- **Sciences** (step 2) use MYP Sciences criteria A–D (Knowing and understanding, Inquiring and designing, Processing and evaluating, Reflecting on impacts). Same engine — criteria are data, not code, so this needs no new logic, only new seed data.
- **DP** (step 4) uses Paper 1/2/3, calculator/no-calculator, SL/HL, difficulty instead of criteria. Ladder rungs become "single-skill → multi-step → paper-style → timed section."

### 6.4 MYP 4–5 Extended Maths topic list (seed target)

| Branch | Topics (Ext = Extended only) |
|---|---|
| Number | Number systems · Standard form · Surds (Ext) · Ratio and proportion · Percentages and money |
| Algebra | Expressions · Linear equations and inequalities · Simultaneous equations · **Quadratics** · Functions and graphs · Sequences · Exponents and logarithms (Ext) · Rational functions (Ext) |
| Geometry & trigonometry | Coordinate geometry · Pythagoras and trig ratios · Sine and cosine rules (Ext) · Circle theorems · Transformations · Vectors (Ext) · Area, surface area and volume |
| Statistics & probability | Data and averages · Box plots and cumulative frequency · Scatter graphs and correlation · Probability · Venn and tree diagrams · Conditional probability (Ext) |

26 topics. **Quadratics is the first topic built fully** — it becomes the template every other topic copies.

---

## 7. Paid model: what is public, what is locked

| Public (anyone, indexable) | Paid (live access row only) |
|---|---|
| The trees: subjects, branches, topics, sub-topics, ultra-sub-topics, skills | Every question stem, part and option |
| Question counts per node; rung counts; angle coverage dots | Answers, worked solutions, mark schemes |
| One or two lines of key ideas per topic | The ladder, criterion levels, the mastery map |
| One rung-1 **stem** per topic, no parts, no answer | Puzzles, practice exams, PDFs |
| "What you get" panel, a blurred screenshot, the not-affiliated line | Tutor sharing, homework sets |

**Access model to build** — a new `ResAccess` model: `{ userId, scope: "all" | "myp" | "dp" | ..., validUntil, source: "admin" | "payment" | "tutor-package", note }`, checked by a `hasResourceAccess(userId, programme)` function:

- In every paid page's server component — redirects to `/student/resources/` if access is missing.
- In every server action — returns `{ ok: false, reason: "no-access" }`.

**Prices and plans are an open owner decision (section 22) and are not set yet.** Until a payment flow exists, admin grants access by hand through `source = "admin"`. A tutor who buys a student package can grant access via `source = "tutor-package"` (phase 2). A real payment flow writes the same row with `source = "payment"` once plans are set.

**Locked-state UX** — see section 11.6. Must feel like a premium preview, never an error page.

---

## 8. The practice system

### 8.1 Question model

- A question has a **stem** plus 1–6 **parts**. Each part: `label`, `text`, `marks`, `criterion`, `kind`:
  - `num` — typed numeric answer(s). Marker accepts fractions, decimals, multiple roots in any order, units. Each extra wrong value costs a mark. Tolerance 1e-6 default, overridable per part.
  - `mcq` — radio options, one correct index.
  - `self` — written answer; after Check the student ticks mark-scheme points for honest self-marking. Teacher marking is a paid add-on later.
- Also on the question: `difficulty 1–5`, `rung 1–5` (0 for mastery), `criteria[]`, `skill`, `angle` (mastery), `skillPath` (mastery), `code` (permanent, never reused), `status`.
- **Maths:** Markdown with KaTeX (`$…$` inline, `$$…$$` display), rendered server-side. **Graphs:** SVG first; JSXGraph for interactive graphs later. Both are already dependencies (katex 0.19.1 and jsxgraph); KaTeX renders on the server through `src/lib/resources/rich.ts`. JSXGraph stays unused until a topic needs an interactive graph.

### 8.2 The ladder (normal mode)

| Rung | Question type | Criterion mix | Unlocks next at |
|---|---|---|---|
| 1 | 1-criterion, easier | A | 80% |
| 2 | 1-criterion, harder | A, B, C or D alone | 80% |
| 3 | 2 criteria in one question | A+C, B+C, D+C, A+D | 80% |
| 4 | 3 criteria in one question | A+B+C, A+C+D, B+C+D | 80% |
| 5 | Exam-style mixed task, **timed (25 min)** | All four | Topic complete |

- **Dashboard only** — no PDF, no print, no copy of solutions.
- **Failing a rung:** student sees solutions, then a fresh draw from the same rung's pool. Each pool holds at least 2× the questions shown per sitting, no repeats until exhausted.
- **Criterion levels per topic:** Level 1 ≈ band 1–2, Level 2 ≈ 3–4, Level 3 ≈ 5–6, Level 4 ≈ 7–8, computed from marks earned on that criterion's parts — a running tally across saved attempts at first; refine to "last 10 attempts only" once there's enough data for it to matter.

### 8.3 Mastery mode (360°), student-initiated only

- **Six angles** per ultra-sub-topic, at least one question each:

  | Angle | What it asks | Usual criterion |
  |---|---|---|
  | Know it | Facts, definitions, recognition | A |
  | Do it | The standard method | A |
  | Reverse it | Work backwards from the answer | B |
  | Spot the error | Find and fix a mistake in a worked solution | C |
  | Explain it | Justify in words | C |
  | Use it | A real-life context | D |

- **The picker** has two tabs: **By content** and **By skill**. The student picks one ultra-sub-topic/super-sub-skill, a whole **family** (a sub-topic or sub-skill with all children), or a **mix** across families.
- Each row shows the question count, six angle dots (filled when covered), and state: *Coming soon / Not started / % / Mastered*.
- **Mastered** = ≥80% of marks **with every question in the item tried**. A new model, `ResMark`, stores each student's **best** mark per question; mastery of any node is the sum of best marks under it, and it also feeds that topic's criterion levels.
- Mastery and ladder pools never overlap.

### 8.4 Puzzles

| Puzzle | How it works | Trains | Build order |
|---|---|---|---|
| Sliding steps (3×3, 15-tile later) | Solution steps as shuffled tiles; slide into order | C: logical reasoning | **1** |
| Tile-match / swap | Swap tiles so each row matches across an equation, graph, table, words | C, A | 2 |
| Nonogram | Clues unlock as questions are solved; the finished grid draws a picture | A | 3 |
| Pattern builder | Find the rule from cases, write the general formula, test on a new case | B | 4 |

- Paid, logged-in, counted towards criteria. First build: +2 C marks, once per topic, for the sliding puzzle.
- Streaks and badges; tutors can assign puzzles as homework.

### 8.5 Practice exams (phase 2)

- **MYP:** on-screen eAssessment style — one task per screen, visible timer, calculator rules on the start screen, review-and-flag before submit.
- After submit: score **by criterion**, weakest criterion highlighted, worked solutions, "Book a session on this."
- **DP:** Paper 1/2/3 sections, scored by section and topic.
- Long answers self-marked against the scheme in phase 2; teacher marking is a later paid add-on.

### 8.6 Build my test (phase 3)

Student picks subject, topics, criteria, difficulty, length; gets an in-dashboard test. PDF export only if the owner later approves PDFs for paid users.

---

## 9. Screens: student, tutor, parent, public

### 9.1 Student: My Resources (`/student/resources/`)

| Block | Shows | Phase |
|---|---|---|
| **Continue** (hero) | Last topic and rung or mastery set, one primary button | 1 |
| **My topics** | Cards with rung rail (1–5), four criterion level chips, mastery % | 1 |
| **Weakest criterion** | "Criterion D is your lowest in Quadratics → Practise D" | 1 |
| **Saved / To revisit** | Bookmarked and wrong items | 2 |
| **Exam results** | Date, score by criterion, review link | 2 |
| **My tutor** | Tutor name + "Share my progress" switch + Ask button | 2 |
| **Streak and badges** | Quiet, top-right, never in the way | 2 |
| **Build my test** | See 8.6 | 3 |

If no access, show the **locked state** (section 11.6) with real counts and "Get Resources."

### 9.2 Student: topic workspace (`/student/resources/{topicId}/`)

Three tabs: **Ladder** (default) · **Mastery (360°)** · **Puzzle**.

- **Ladder tab:** criterion level cards, rung list (locked / open / passed / best %), Start button for the current rung.
- **Sitting:** one column; question card with parts; Check; reveal (solutions + scheme ticks); Save; result card.
- **Mastery tab:** two-tree picker with a sticky "Start mastery set (n questions)" bar.
- **Puzzle tab:** board, moves counter, solved state showing credit earned.

### 9.3 Tutor (phase 2)

- **My students → Resources:** read-only mirror of ladder, criterion levels, mastery map — only when the student has switched sharing on.
- **Assign:** a rung, mastery family or puzzle with a due date — lands in the student's `Homework` list and their Resources "Continue" block.
- **Studio:** out of scope. Decision (16 Dec 2026): Studio is for taking classes and does not include Resources. Only the pure maths parser `src/lib/studio/maths.ts` is reused, as a library.

### 9.4 Parent (phase 3)

Opt-in weekly summary in the existing read-only parent portal, plus WhatsApp or email: time practised, rungs climbed, criterion trend, what was assigned. Never shows question content.

### 9.5 Public (`/resources/…`)

| Page | Shows |
|---|---|
| `/resources/` | Programmes and subjects, total counts, "what you get," not-affiliated line |
| Subject | Branch → topic cards with counts and Standard/Extended tags |
| Topic | Key idea, five-rung outline with counts per rung, sub-topic/ultra-sub-topic cards with counts and angle dots, "A taste of rung 1," skill-tree chips, "Get Resources" |
| Skill pages | Skill → sub-skill → super-sub-skill with counts |

---

## 10. Admin content dashboard

**Deferred.** Full design in `RESOURCESADMINPLAN.md`. Section 3 explains why it's built last, not first: there is no content to manage until Quadratics and the engine exist, and the owner explicitly called this the last phase.

---

## 11. UX/UI standard: distinctive, enterprise-grade, premium

The owner asked for two things at once that are easy to conflate: (a) enterprise-grade, premium, uncluttered — the `PLAN.md` baseline below — and (b) **visually distinctive from the rest of IBGram and from generic templates**, "best and minimal," "no AI slop," "fully visually interactive." Rule 11.13 below is new and exists specifically to check for (b), which a straight copy of `PLAN.md`'s rules doesn't guarantee on its own.

### 11.1 Design principles

1. **One clear next action per screen.** Orange (`--st-go`) is used for that one action only, never decoratively.
2. **Calm, exam-grade focus.** One column in a sitting, generous whitespace, the timer visible but never alarming until the last 2 minutes.
3. **Progress you can feel.** Every save visibly moves something: a rung fills, a level chip changes, a dot fills. Short, meaningful animation.
4. **Trust signals, quietly.** A "Teacher-checked" badge, a stable question code, the not-affiliated line, no fake numbers.
5. **Fast is premium.** Instant feedback, skeletons instead of spinners, no layout shift.
6. **Accessible by default.** WCAG 2.2 AA is the floor.

### 11.2 Visual language: extend IBGram's tokens, don't fork them

Build on the existing student theme (`src/components/student/theme.css`) and `src/app/globals.css`. **Do not invent a second, unrelated palette** — but section 11.13 requires Resources to read as its own distinct *place* within that shared palette, the way a well-designed app's sub-sections feel different from each other without feeling like different products.

| Role | Token / value | Use |
|---|---|---|
| Page | `--ac-canvas` `#f4f8fe` | Azure-tinted paper |
| Surface | `--ac-surface` `#ffffff`, `--ac-surface-2` `#eef4fc` | Cards, wells, selected rows |
| Ink | `#0b1530` (foreground), muted `#2a3550` | Text |
| Brand | `--primary` `#1c47a8`; hero navy `--st-hero` `#0f2350` | Links, active states, hero bands |
| Action | `--st-go` `#f6871f` with ink `#0b1530` | **The one** primary action |
| Progress | `--st-progress` `#17699e` on track `#e4eef9` | Meters, rung rail |
| Done | `--st-done` `#17a64a` | Filled states only, **never text** |
| Error | `--destructive` `#c62828` | Wrong-answer marks, destructive actions |
| Lines | `--ac-line` `#e3eaf3`, strong `#c5d0df`, inputs `#7a88a3` | Edges; inputs meet 3:1 contrast |

**Criterion colours** — four, each paired with a letter so colour is never the only signal:

| Criterion | Hue | Text on it |
|---|---|---|
| A Knowing | `#1c47a8` blue | white |
| B Patterns | `#7a3fb8` violet | white |
| C Communicating | `#0f7a6e` teal | white |
| D Real-life | `#b5520a` amber-brown | white |

Check every pair with the same WCAG contrast test the existing `tokens.test.ts` uses.

**Typography:**

- Display: student display face (`--st-font-display`).
- UI: Plus Jakarta Sans / Inter (`--font-sans`, `--font-ui`).
- Data and codes: IBM Plex Mono (`--font-data`), tabular numbers for marks, timers, percentages.

| Style | Size / line height | Use |
|---|---|---|
| Display | 32/40, 600 | Page titles |
| H2 | 22/30, 600 | Section titles |
| H3 | 18/26, 600 | Card titles |
| Body | 16/26 | Questions |
| Small | 14/20 | Meta, chips |
| Micro | 12/16, medium, never uppercase walls | Badges |

**Spacing:** 4-px base, steps 4/8/12/16/24/32/48/64. Cards: 24-px padding (16 mobile).

**Radius:** cards 16 px (`--ac-radius`), controls 12 px (`--ac-radius-sm`), chips full.

**Elevation:** `--st-shadow-1` resting cards, `--st-shadow-2` hover/raised, `--st-shadow-hero` for hero bands. No other shadows.

### 11.3 Motion

- Easing `--st-ease` (`cubic-bezier(0.2, 0.8, 0.2, 1)`). Durations: 120 ms micro (press, toggle), 200 ms small (reveal), 320 ms large (rung fill, level change).
- **Meaningful moments only:** rung fills on unlock, level chip counts up, angle dot fills, solution reveals step by step, puzzle tiles slide (transform only, 60 fps).
- Honour `prefers-reduced-motion`: fades or none instead of movement.
- No confetti walls. A mastery moment gets one tasteful, sub-second effect at most.

### 11.4 Layout and responsive design

- **Breakpoints:** 360 / 768 / 1024 / 1280+. Mobile-first — most MYP students practise on phones and tablets.
- **Content width:** questions capped at ~72 characters/line (~720 px). Dashboards: 12-column grid, max width 1200 px.
- **Sitting on mobile:** full-height, single column, **sticky bottom action bar** (Check / Next / Save) clearing the iOS safe area. `num` parts use the numeric keypad.
- **Tables (admin, later phase):** sticky header, column chooser, density toggle, keyboard row navigation.

### 11.5 Searchable-select pattern — use it everywhere a list could grow

Per project convention ([long-lists-use-searchselect.md]), any list that could grow past a handful of items — topic picker, skill picker, question-code search in admin, tutor-assignment target picker — uses the same searchable-select component the rest of the app already uses for people/countries/cities. **Never a native `<select>` for these.** This is a direct instruction from the request behind this plan and matches existing project practice exactly.

### 11.6 Component inventory

Build once in `src/components/resources/`, document, test:

| Component | Must have |
|---|---|
| **QuestionCard** | Code (mono, copyable for "Get help"), difficulty meter (5 bars, labelled), criterion chips per part, marks right-aligned, KaTeX, image/SVG slot, "Teacher-checked" badge |
| **PartInput** | `num` (accepts "2 or −3", fractions, units; inline format hint), `mcq` (44-px min tap targets), `self` (auto-growing textarea, word count) |
| **RevealPanel** | Step-by-step solution with "next step" disclosure, mark-scheme ticks with live mark total, right/wrong colouring that also carries an icon and a word |
| **ResultCard** | Score, % ring, per-criterion bars, one next action, unlock celebration when relevant |
| **RungRail** | 5 nodes: locked / open / passed / current; best % under each; fully keyboard-operable |
| **CriterionLevel** | Letter + name + Level 1–4 + band hint; tooltip explaining "aligned to MYP bands" |
| **MasteryTree / LeafRow** | Expand/collapse family, tri-state family checkbox, six angle dots with accessible label, count, state badge, sticky selection bar |
| **PuzzleBoard** | Tile grid, drag/tap/arrow-key; moves counter; solved state; reduced-motion fallback |
| **Timer** | Mono digits; neutral until 2 min left, then gentle amber; polite screen-reader announcement; auto-submit at zero with a grace screen |
| **LockedPreview** | Section 11.7 |
| **EmptyState / Skeleton / InlineError / Toast** | Reuse `src/components/student/states.tsx` |
| **SearchSelect instances** | Topic picker, skill picker, admin question search — reuse the existing shared component (11.5) |

### 11.7 The locked state is a premium preview, not an error

- Headline names the value: "Climb the Quadratics ladder: 30 questions across 5 rungs, 6-angle mastery, criterion levels."
- Real counts and a blurred dashboard screenshot — an image, so no real content sits in the DOM.
- One primary action: **"Get Resources"** — opens a lead-creating form until payments exist. Secondary: "Talk to an IBGram tutor."
- Never a fake question, a fake price, or a countdown.

### 11.8 Screen wireframes (desktop; mobile stacks columns)

**Public topic page**

```
┌──────────────────────────────────────────────────────────────────────┐
│ Resources › IB MYP › Extended Maths › Algebra › Quadratics           │
│ Quadratics                                    [Get Resources] (go)   │
│ Solve, graph and model quadratics. 30 questions · 5 rungs · 9 areas  │
├───────────────────────────────┬──────────────────────────────────────┤
│ THE LADDER                    │ WHAT'S INSIDE                        │
│ ① 1 criterion, easier   6 Qs  │ Quadratic equations       4 areas    │
│ ② 1 criterion, harder   6 Qs  │   Factorising ●●●●●● 6 Qs            │
│ ③ 2 criteria            6 Qs  │   Formula     ●●●●●● 6 Qs            │
│ ④ 3 criteria            6 Qs  │   …                                  │
│ ⑤ Timed exam task       6 Qs  │ Graphs · Modelling                   │
├───────────────────────────────┴──────────────────────────────────────┤
│ A TASTE OF RUNG 1: stem only, no parts, no answer                    │
│ Skills: Factorising · Solving equations · Reasoning · Modelling      │
│ IB Gram is not affiliated with or endorsed by the IBO.               │
└──────────────────────────────────────────────────────────────────────┘
```

**My Resources (paid)**

```
┌ Continue ─────────────────────────────────────────── navy hero ──────┐
│ Quadratics · Rung 3 (2 criteria)       best 64%     [Continue] (go)  │
└──────────────────────────────────────────────────────────────────────┘
Your weakest: Criterion D in Quadratics → [Practise D]
┌ Quadratics ────────────┐ ┌ Linear equations ──────┐ ┌ Surds ─────────┐
│ ①②③④⑤  rung 3 open     │ │ ①②③④⑤  rung 1 open     │ │ Not started    │
│ A L4  B L3  C L3  D L2 │ │ A L2  B –  C –  D –    │ │                │
│ Mastery 22%  [Open]    │ │ [Open]                 │ │ [Start]        │
└────────────────────────┘ └────────────────────────┘ └────────────────┘
```

**Sitting**

```
Quadratics · Rung 3 · Question 2 of 6                 ⏱ 18:42  [Exit]
┌──────────────────────────────────────────────────────────────────────┐
│ MYP-EM-ALG-QUA-014 · ●●●○○ · 6 marks · Teacher-checked               │
│ A ball is thrown so that its height is h(t) = …                      │
│ (a) Find …                                       [A]  2 marks  [   ] │
│ (b) Explain why …                                [C]  4 marks  [   ] │
└──────────────────────────────────────────────────────────────────────┘
                                     [Get help with this question]
───────────────────────────── sticky bar ─────────────────────────────
                                                    [Check] (go)
```

### 11.9 Interaction details

- **Keyboard:** Enter = Check; ⌘/Ctrl+Enter = Save; ←/→ = prev/next in review; 1–4 pick MCQ options; arrow keys move puzzle tiles; "?" shows shortcuts.
- **Autosave** of typed answers in-session — refresh never loses work. Timer keeps running across refreshes, computed from server start time.
- **Optimistic UI** for bookmark, done, to-revisit. Mark results always come from the server.
- **Undo** on destructive admin actions through a toast, within 10 seconds.
- **Copy question code** with one click — used in "Get help" and mistake reports.
- **No dead ends** — every result card, error, empty state offers a next useful action.

### 11.10 Microcopy and tone

- Plain, warm, exact: "Rung 3 unlocked. You scored 83%." Avoid both "Awesome job!!!" and "Error 403."
- Say what happened and what to do: "That answer has an extra value. Check for roots that don't fit the context."
- English (UK spelling, matching the IB). Feature names stay in English.

### 11.11 Accessibility (WCAG 2.2 AA)

- **Contrast:** 4.5:1 text, 3:1 large text/UI edges. Colour never the only signal — criterion chips carry the letter, right/wrong carries an icon and a word.
- **Keyboard:** everything reachable and operable, visible focus ring. No focus traps except modals (close with Esc).
- **Screen readers:** KaTeX outputs MathML. Puzzle board announced as a grid. Timer has polite announcements. Mastery tree uses tree semantics or an equivalent nested list with checkbox states.
- **Touch targets:** 44×44 px minimum. 200% zoom without loss. Respect `prefers-reduced-motion`.

### 11.12 Performance budgets

| Metric | Budget (mobile, 4G) |
|---|---|
| LCP | < 2.5 s (public), < 2.0 s (dashboard, post-login) |
| INP | < 200 ms |
| CLS | < 0.05 |
| JS per route | < 170 KB gzipped (client components only where interactive) |
| Check → result | < 400 ms server time (p95) |

- KaTeX renders server-side; only CSS/fonts load client-side.
- Images SVG or WebP, lazy below the fold.
- Server components by default; client components only the runner, the picker, the puzzle.

### 11.13 Distinctiveness gate — new, specific to this request

This is the check for "best and minimal," "different from like ours but best," "no AI slop," "fully visually interactive," which a straight token-reuse pass doesn't automatically satisfy.

- [ ] A screenshot of a Resources screen, shown next to a screenshot of an existing IBGram dashboard screen, is recognizably **the same brand** but **a distinct place** — not an identical card-grid-with-icons layout reused verbatim.
- [ ] No default-looking shadcn/Tailwind-starter card: a card here has at least one considered, specific detail (the rung rail, the angle-dot grid, the criterion chip system) that couldn't be swapped onto an unrelated product without redesign.
- [ ] At least one genuinely interactive, non-decorative element per core screen that a static mockup or PDF could not show: the puzzle board, the rung-fill animation tied to a real unlock, the step-by-step reveal, the live mastery-tree selection count.
- [ ] No stock icon-plus-gradient hero treatment. No unexplained sparkle/glow motifs ([no-ai-sparkle-icons.md] — literal icons only, project-wide rule, applies here without exception).
- [ ] Reviewed by the owner on a phone before merge (`PLAN.md`'s own requirement, carried forward) — someone who is not the person who built it must confirm it feels premium, not merely functional.

### 11.14 The premium quality gate (every screen, before merge)

- [ ] Matches the tokens and type scale (11.2); no one-off colours or shadows
- [ ] Has loading (skeleton), empty, error and locked states, each with a next action
- [ ] Works at 360, 768, 1024, 1280 widths; sticky action bar on mobile sittings
- [ ] Keyboard-only run-through passes; focus always visible
- [ ] axe check passes (no serious/critical issues)
- [ ] Meets LCP/INP/CLS budgets in a Lighthouse mobile run
- [ ] No answer, solution or scheme in HTML, network tab or JS before Check
- [ ] Reduced-motion mode checked
- [ ] Copy reviewed against 11.10
- [ ] Passes the distinctiveness gate (11.13)
- [ ] Owner has seen it on a phone

---

## 12. Technical architecture

**Stack (existing, confirmed real):**

- Next.js (App Router), React, TypeScript, Tailwind.
- Express backend on port 4000 (auth, register).
- Prisma with PostgreSQL, `database/prisma/schema.prisma`, `search_path = ibgram_app` ([db-schema-is-ibgram-app.md]).
- PM2 on a CloudPanel VPS.
- GitHub Actions deploy on push to `main`, running `prisma db push`.

**Code layout (to build — none of this exists yet):**

```
database/prisma/schema.prisma            Res* models added (additive only)
database/prisma/seed-resources.ts        seeds tree + Quadratics content; env var grants a test plan
src/lib/resources/types.ts               shared types: criteria, rungs, angles, parts, toPublicPart()
src/lib/resources/marking.ts             pure marking: numbers, MCQ, %, levels, bands, unlocks, puzzle order
src/lib/resources/server.ts              server-only reads: access, nodes, trail, ladder, mastery trees
src/lib/resources/content/*.ts           authored content, ONLY until the import pipeline exists (section 14)
src/app/(marketing)/resources/…          public pages (structure only)
src/app/(dashboard)/student/resources/…  paid workspace + server actions (checkRung, saveRung,
                                         checkMastery, saveMastery, solvePuzzle)
```

**Request rules:**

- **Reads** go through server components → `server.ts`, which only ever returns a stripped `PublicQuestion` type until marking.
- **Writes** go through server actions: `gate()` checks session/role/`ResAccess` for the question's programme → clean and size-limit input → mark on the server → write `ResLadder`/`ResAttempt`/`ResMark` rows in **one transaction**.
- Results are always computed server-side from stored questions, **never trusted from the client**. The client sends only answers and ticked scheme items.

**Integrations to build:**

- `Lead`: two new optional fields, `resNodeId` and `resQuestionCode`, plus `source = "resources"` (reusing existing `subject`/`curriculum` fields — no new fields needed for those).
- `Homework`: one new optional `resTarget` JSON field: `{kind: "rung" | "mastery" | "puzzle", ...}`.
- Studio: none. Resources are not integrated into Studio (owner decision, 16 Dec 2026).
- Payments: webhook → `ResAccess` with `source = "payment"`, once plans are set — phase 2+.

---

## 13. Data model

**New models, additive only — none currently exist:**

| Model | Purpose | Key fields |
|---|---|---|
| `ResNode` | Both trees | `parentId`, `level` (programme/subject/branch/topic/subtopic/ultrasubtopic/skillroot/skill/subskill/supersubskill), `slug`, `path` (unique, public URL), `title`, `seoTitle`, `metaDescription`, `keyIdeas`, `track` (standard/extended), `position`, `status` |
| `ResQuestion` | One original question | `nodeId`, `code` (unique, permanent), `stem`, `parts` (JSON), `skill`, `difficulty`, `rung` (0 = mastery), `criteria[]`, `angle`, `skillPath`, `position`, `status` |
| `ResLadder` | A student's climb per topic | `userId`, `nodeId`, `unlocked`, `best` (JSON per rung), `criteria` (JSON tallies) |
| `ResAttempt` | History | `userId`, `nodeId`, `kind` (rung/puzzle/mastery), `rung`, `score`, `max`, `byCriterion` |
| `ResMark` | Best mark per question per student | `userId`, `questionId` (unique pair), `best`, `max`, `tries` |
| `ResAccess` | Paid access | `userId`, `scope`, `validUntil`, `source`, `note` |

Plus four new back-relations on `User`.

**Planned (additive, later phases):**

| Model | Phase | Purpose |
|---|---|---|
| `ResProgress` | 2 | `userId`, `questionId`, `saved`, `state` (done/wrong/unsure) — bookmarks and to-revisit |
| `ResQuestionLog` | admin phase | Audit log: `questionId`, `userId`, `action`, `oldJson`, `newJson`, `createdAt` |
| `ResReport` | 1 | Mistake reports |
| `ResExam`, `ResExamItem` | 2 | Practice exams |
| `ResPuzzle` | 2 | Puzzle configs for tile-match, nonogram, pattern builder |
| `Homework.resTarget` | 2 | Tutor assignments (JSON field, not a new model) |
| `ResShare` | 2 | Student → tutor sharing consent (`studentId`, `tutorId`, `since`, `revokedAt`) |

---

## 14. Content pipeline and the JSON import format

**Pipeline:**

1. Content drafted against the tree and the angle/rung rules.
2. Code recomputes every numeric answer (JS, deterministic — no new dependency needed for this).
3. A second, blind solver re-solves the question independently.
4. Ajay reviews a sample and signs off.
5. Export to JSON → seed script for phase 1 (no admin UI exists yet) → later, admin Import dry run → Publish.

**For phase 1, content lives in `src/lib/resources/content/*.ts` and is seeded via `npm run db:seed-resources`.** This matches the pattern already used for other large seeded content sets in this repo (`db:seed-gurugram`, `db:seed-cms`). **Once the admin Import exists (admin phase), content moves into the database and leaves the code** — the repository is public ([repo-is-public.md]), so anything in code is readable by anyone; no question content should sit in the repo past that point.

**Import file shape (one file = one topic or family), for the later admin phase:**

```json
{
  "format": "ibgram-resources/1",
  "programme": "myp",
  "subject": "extended-maths",
  "nodes": [
    { "path": "/resources/myp/extended-maths/algebra/quadratics/equations/",
      "level": "subtopic", "title": "Quadratic equations", "position": 1 },
    { "path": "/resources/myp/extended-maths/algebra/quadratics/equations/by-factorising/",
      "level": "ultrasubtopic", "title": "Solving by factorising", "position": 1 }
  ],
  "questions": [
    {
      "code": "MYP-EM-QUA-FAC-2",
      "node": "/resources/myp/extended-maths/algebra/quadratics/equations/by-factorising/",
      "rung": 0,
      "angle": "do",
      "skillPath": "/resources/myp/extended-maths/skills/solving-equations/quadratic-equations/zero-product/",
      "difficulty": 2,
      "criteria": ["A"],
      "stem": "Solve the equation $x^2 + 3x - 40 = 0$.",
      "parts": [
        { "label": "a", "text": "Give both solutions.", "marks": 2, "criterion": "A",
          "kind": "num", "answer": [5, -8],
          "solution": "$(x+8)(x-5)=0$, so $x=5$ or $x=-8$." }
      ],
      "status": "checked"
    }
  ]
}
```

**Import validator (dry run before any write):** schema valid · codes unique and never reused · node paths exist or are created in the same file · every ultra-sub-topic has all six angles · every numeric `answer` recomputed where a rule is supplied · criteria A–D · marks positive integers · MCQ answer a valid index · no banned strings ("IB past paper," "May 20xx Paper," IBO wording).

---

## 15. SEO for a paid product

Direct continuation of the SEO patterns already proven across this site's existing programmatic content (country pages, Gurgaon pages, blog hubs — see memory). No new SEO infrastructure needed, only a new page type inside it.

- **Index only public structure pages:** `/resources/`, subject, topic, sub-topic, ultra-sub-topic, skill pages. Server-rendered, unique key-ideas line, real counts, breadcrumbs.
- **Never index** `/student/*`, sittings, results — behind login, `noindex`.
- **Title pattern:** "Quadratics Practice – MYP Extended Maths." The site's title template already adds "| IB Gram" — don't add it twice.
- **JSON-LD:** `BreadcrumbList` everywhere. On topic pages, `LearningResource` with `isAccessibleForFree: false`, `educationalLevel`, `teaches`, author. **Never** `Quiz` or `QAPage` markup — the answers are paid.
- **Thin-page guard:** fewer than 6 published questions under a node → stays `noindex`, shows "Coming soon." (Mirrors the existing thin-content gates used elsewhere in this repo's SEO pipeline.)
- **Sitemap:** `resources-sitemap.xml` (published public nodes only), added to the sitemap index — same pattern as the existing per-section sitemaps (`sitemap-blogs.xml`, `sitemap-gurgaon.xml`, etc. all confirmed present as real files).
- **Internal links:** subject ↔ topic ↔ sub-topic; course pages → topic; blog posts → topic; tutor profiles → topics they teach.
- **Cannibalisation:** Resources targets "practice/question bank/topic" searches. Guide-style articles stay on IBGram blogs.

---

## 16. Security, anti-scraping and privacy

- **Repository visibility.** Per current memory ([repo-is-public.md]), the repo is public again as of 7 Dec 2026 because the 16 GB CI runner that deploys needs it. **Question content must never sit in code while the repo is public** — this is exactly why content moves to the database via import (section 14) before launch, not after.
- **Server-side gates on every paid read and action** (section 7). Never rely on CSS hiding.
- **Rate limits:** sittings/checks per user per minute · mastery sets capped at 60 questions · anomaly flag for one account fetching many topics within minutes.
- **Watermarking:** faint user-ID watermark on paid screens (and PDFs if approved). Solution panels have selection disabled — a deterrent, not real security.
- **Sessions:** reuse the existing session cookie and role guard. Flag >3 concurrent sessions on one paid account as a later (phase 2) check.
- **Privacy:** tutor sharing opt-in and revocable. Parents see summaries only, never answers. No personal data in URLs.

---

## 17. Analytics and success measures

**Events:** `res_view_public`, `res_get_resources_click`, `res_sitting_start`, `res_check`, `res_save`, `res_rung_unlock`, `res_mastery_start`, `res_mastered`, `res_puzzle_solved`, `res_help_click`, `res_lead_created`, `res_homework_assigned`.

**Note:** per current memory ([no-ga4-in-admin.md]), the owner cut Google Analytics from admin on 10 Dec 2026 — Search Console is the analytics source of record for admin-facing reporting now. Resources events should land wherever the site's existing event pipeline already lands (confirm the current destination before building a new one), not assume GA4 is available.

**Measures for the first 90 days post-launch:**

| Measure | Why it matters |
|---|---|
| Public topic page → "Get Resources" click rate | Is the preview selling? |
| Paid students active weekly | Is it used after purchase? |
| Rungs unlocked per active student per week | Is the ladder motivating? |
| Help → tutor-lead conversion | Is the marketplace link working? |
| Mistake reports per 100 questions | Accuracy promise (target < 1) |

Targets set by the owner after the first month of real data — not invented now.

---

## 18. Testing and quality gates

| Layer | What | Tool (already in this repo) |
|---|---|---|
| Unit | Marking (numbers, MCQ, penalties, tolerance), levels/bands, unlocks, puzzle order | Vitest |
| Content | Every ultra-sub-topic has 6 angles; references valid; numeric answers recomputed | Vitest + import validator |
| Integration | Server actions with a real DB: access gate, transactions, best-mark keeping | Vitest integration config |
| E2E | Paid student climbs a rung; unpaid student blocked on page + action; no answers in HTML/network before Check | Playwright |
| Accessibility | axe on public topic, My Resources, sitting, picker | Playwright + axe |
| Visual | Screenshots at 360/768/1280 for key screens | Playwright snapshots |
| Performance | Lighthouse mobile on public topic page and My Resources | Manual before release |

**Gate:** lint, typecheck, unit, e2e all green + the 11.14 checklist, before merge. Per project convention ([full-typecheck-and-tests-oom.md]), scope typecheck/vitest to the changed Resources area during development — the whole-repo run is for CI, not local iteration.

---

## 19. Build order, concretely (what to actually do first)

Section 3 sets dates; this section sets the literal first steps, since nothing exists yet.

1. **Branch.** Create `feature/resources-myp` off current `main` for real — the branch `PLAN.md` describes does not exist.
2. **Schema.** Add the six `Res*` models (section 13) to `database/prisma/schema.prisma`, additive only, plus the four `User` back-relations. Run `prisma db push` against a **local** database, never against the production `DATABASE_URL` directly, and verify with a dry run that shows no data-loss warning.
3. **Dependencies.** None to add: katex is installed and rendered with `katex.renderToString()` on the server (`src/lib/resources/rich.ts`). JSXGraph is installed but unused.
4. **Library.** Build `src/lib/resources/types.ts`, `marking.ts`, `server.ts` with unit tests alongside — this is the part of `PLAN.md` section 19 that's safe to treat as a real target even though it isn't built: the design it describes (pure marking functions, `toPublicPart()` stripping) is sound.
5. **Seed content.** Write Quadratics (section 6.4) directly in `src/lib/resources/content/quadratics.ts`: 12 ladder questions, 3 ultra-sub-topics with full 360° sets. This becomes the template for the remaining 25 topics.
6. **Public pages.** `/resources/` and the Quadratics page tree — structure, counts, teaser stem only. Verify by reading the rendered HTML directly that no answer or solution text is present.
7. **Student workspace.** `/student/resources/` locked state first (it's needed regardless of what's built), then the Quadratics topic workspace: Ladder tab, then Mastery tab, then the sliding-steps puzzle.
8. **Wire the nav.** Flip `soon: true` to `false` on the existing `Resources` entry in [`shell.tsx:90`](src/components/student/shell.tsx#L90) only once `/student/resources/` has a real locked state and at least Quadratics behind it — not before, since `soon: false` with nothing behind it is worse than the current stub.
9. **Access.** Build `hasResourceAccess()` and wire it into every paid server component and action before any content ships publicly, not after.
10. **Leads.** Add `resNodeId`/`resQuestionCode` to `Lead`, wire "Get Resources" and "Get help with this question."
11. Everything after this follows the phase checklist in section 20.

---

## 20. Phases and acceptance checks

### Phase 1: MYP 4–5 Maths engine, paid, premium (target 31 Jan 2027)

- [ ] The branch is reviewed, merged by PR, and deployed; the schema push verified additive on production
- [ ] All screens pass the quality gate (11.14), including the distinctiveness gate (11.13)
- [ ] Content authored in code (section 19 step 5), not yet in the DB via import — admin import is a later phase
- [ ] Public topic pages for all 26 topics, with counts; thin nodes `noindex`; resources sitemap live
- [ ] Paid student can do the ladder (5 rungs), mastery (both trees, family and mix), and the sliding puzzle
- [ ] Unpaid user sees the premium locked preview; every paid page and action refuses without `ResAccess` (e2e test)
- [ ] "Get help with this question" creates a `Lead` with `source = resources`, topic, question code
- [ ] Mobile LCP < 2.5 s on a public topic page; axe has no serious issues
- [ ] At least 8 topics with full ladder pools (≥2× per rung) by 31 Jan; all 26 by 15 Feb

### Phase 2: depth and tutors (Feb–Mar 2027)

- [ ] Practice exam (MYP on-screen style), score by criterion, review
- [ ] Bookmarks, to-revisit, weakest-criterion block
- [ ] Tutor sharing (consent), tutor read-only view, assign as homework
- [x] ~~Studio Resources source~~ (dropped: Studio does not include Resources)
- [ ] Tile-match puzzle
- [ ] MYP 4–5 Sciences on the same engine
- [ ] Payments → `ResAccess` (once the owner sets plans)

### Phase 3: breadth (Apr 2027 onward)

- [ ] MYP 1–3; DP Maths AA/AI then Sciences (paper/SL/HL tags); IGCSE Maths 9–10
- [ ] Nonogram and pattern builder; Build my test; parent weekly summary

### Admin phase (last, per owner instruction)

Full plan: `RESOURCESADMINPLAN.md`.

---

## 21. Who does what, and how we work

| Work | Who |
|---|---|
| Syllabus trees, skills, criterion and angle tagging | Content team |
| Questions, mark schemes, rung pools, 360° sets, puzzle content | Content team |
| Computer and blind-solver checks | Content team |
| Review of the branch; deploy; production database; payments; admin roles | **Santosh** |
| Premium visual pass, admin screens, integrations | Santosh, or as reviewed PRs if a collaborator account is added |
| Prices, plans, what tutors get | **Owner (Ajay)** |

**Working agreement:**

- Feature branches only.
- Small pull requests, each with screenshots at mobile and desktop widths, and the 11.14 checklist pasted in.
- Reviewed and merged by Santosh — nothing goes to `main` directly.
- Schema PRs state "additive only" and show a `prisma db push` dry run with no data-loss warning.

---

## 22. Open decisions

**For the owner:**

1. Prices and plans: by programme, by subject, monthly or yearly, student or tutor packages.
2. Whether paid users may download PDFs at all (watermarked), or stay dashboard-only everywhere.
3. Whether tutors get free Resources access for students they teach on IBGram.

**For Santosh:**

1. **Repository visibility before launch.** It's currently public ([repo-is-public.md]) because the deploy pipeline needs the larger CI runner that comes with a public repo. Resources content must be in the DB (not code) before this matters — confirm the import pipeline lands before any real question bank goes in code, rather than making the repo private (which would reintroduce the 7 GB CI runner / OOM problem from [ci-runner-memory.md]).
2. Confirm additive `Res*` models with `prisma db push` on deploy, same as every other schema change here.
3. **New admin capabilities or reuse existing ones?** The real capability list is at [`capabilities.ts`](src/app/admin/_lib/capabilities.ts) — likely additions are `resources.edit`/`resources.review`/`resources.publish`/`resources.access` as four new entries in `CAPABILITIES` plus a new `academics` or dedicated `resources` entry in `CAPABILITY_MODULES`, or folding publish/edit into the existing `content.edit`/`content.publish` since those already exist and resources is a form of content. This decision belongs in `RESOURCESADMINPLAN.md`.
4. ~~Add the Resources bank as a second Studio `PastPaperSource`?~~ No: Studio does not include Resources.
5. Payment provider for `ResAccess` — which one IBGram uses today.
6. Add Ajay's GitHub account as a collaborator, so reviewed PRs can come from him directly.
7. An estimate in days for Phase 1 against this corrected plan.

---

## 23. Appendix: glossary, codes and examples

**Glossary:**

| Term | Meaning |
|---|---|
| Rung | One of the five ladder steps per topic |
| Criterion level | Level 1–4 per MYP criterion, aligned to bands 1–2/3–4/5–6/7–8 |
| Ultra-sub-topic | The smallest content unit; holds a 360° set |
| Super-sub-skill | The smallest skill unit; mastery questions point to one through `skillPath` |
| Family | A sub-topic or sub-skill with all its children |
| Angle | One of six ways to meet a concept: know, do, reverse, error, explain, use |
| Mastered | ≥80% of marks with every question in the item tried |

**Question codes:** `{PROGRAMME}-{SUBJECT}-{TOPIC}-{AREA}-{n}`. Examples: `MYP-EM-QUA-FAC-2` (mastery), `MYP-EM-ALG-QUA-007` (ladder). Once published, a code never changes and is never reused.

**Marking examples:**

| Expected | Student types | Marks (of 2) | Why |
|---|---|---|---|
| 5, −8 | `x = 5 or x = -8` | 2 | Both roots, any order |
| 5, −8 | `5` | 1 | One root missing |
| 5, −8 | `5 or -8 or 3` | 1 | Extra wrong value costs a mark |
| 4 | `4 s` | 2 | Units ignored for numeric match |
| −½, 2 | `−1/2 and 2` | 2 | Fractions and Unicode minus accepted |


---

## Built, 16 December 2026

What exists now (the live record; the sections above are the plan it came from):

- **Data:** seven `Res*` tables (product, question, access, order, attempt, mark, progress), pushed additively to the database. Question content lives in gitignored `resources-content/*.json` (the repository is public) and is imported with `npx tsx scripts/resources/import.ts [--write] <files>` or from `/admin/resources`. Back up `resources-content/`: outside the database it is the only copy.
- **Marking:** `src/lib/resources/marking.ts` (numbers, expressions in any letter, multiple choice, self-marked parts, method-mark claims). Every validator rule in `validate.ts`; numeric answers are recomputed from a `check` before import.
- **Public:** `/resources/` hub and `/resources/<slug>/` pages, with prices in the buyer's currency, Product and FAQ structured data, and `/sitemap-resources.xml` in the sitemap index. Header, footer and homepage grid link to it.
- **Buying:** Razorpay order → Checkout → signature check (`confirmPaymentAction`) and the webhook `/api/webhooks/razorpay-resources` both run `fulfilOrder`. The price shown is the price charged.
- **Student:** `/student/resources/` (owned, progress, shelf) and `/student/resources/<slug>/` (runner for mocks and practice tests, ladder/mastery/puzzles bank, IA toolkit, revision planner, pass). Every page is printed on the branded IBGram paper (logo, watermark, footer).
- **Admin:** `/admin/resources/` (prices and status, import with dry run, access grants and revokes with reasons, orders). Capabilities reused: `content.edit`, `content.publish`, `students.edit`, `money.view`.
- **Not done:** resource revenue is not posted to the money ledger; no rate limit beyond input caps; timers are kept in the browser.
- **First set (one per kind):** IB Maths AA SL Paper 1 mock, algebra practice test, IGCSE 0580 Paper 2 mock, MYP quadratics question bank, IB Maths IA toolkit, IB/IGCSE revision planner, All-Access Pass. Prices are starting points; change them in admin.

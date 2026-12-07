/**
 * ============================================================================
 *  EVERY QUESTION AND MARKSCHEME IN THIS FILE IS IBGRAM-AUTHORED ORIGINAL
 *  PRACTICE MATERIAL. NO IB PAST PAPER CONTENT APPEARS HERE.
 * ============================================================================
 *
 * Real IB past papers are copyright International Baccalaureate Organization
 * and may not be reproduced or distributed without a licence, so none are in
 * this repository and none should be added to it. These are questions we wrote
 * in the style and at the difficulty of the real thing, with our own
 * markschemes, and the session labels say so: **"IBGram Practice Set 1"**,
 * never "May 2024". A label naming a real sitting claims to be that paper.
 *
 * When a licensed library is signed it plugs in as another
 * `PastPaperSource` — `questions()`, `question(id)`, `markscheme(id)` — and
 * nothing in `pastpaper.ts`, the panel or the server actions changes. That is
 * the whole reason the interface exists.
 *
 * ## Why this module is `server-only`
 *
 * The markschemes are in it. If the panel imported this file directly they
 * would be in the browser bundle that the **student** downloads, and no UI
 * check or data-channel rule would matter — the bytes would already be on
 * their machine. So the panel gets questions through a server action, and this
 * file cannot be bundled for a browser at all. That is the outermost of the
 * four layers described at the top of `pastpaper.ts`.
 *
 * Questions and markschemes are held in two separate collections keyed by id,
 * not as pairs. There is no object in this file that contains a question and
 * its answer together.
 */

import "server-only";

import type { Markscheme, PaperQuestion, PastPaperSource } from "./pastpaper";

const SET_1 = "IBGram Practice Set 1";
const SET_2 = "IBGram Practice Set 2";

/* --------------------------------------------------------------- questions */

export const QUESTIONS: readonly PaperQuestion[] = [
  /* ------------------------------------------------------------- physics HL */
  {
    id: "phy-hl-01",
    subject: "physics",
    level: "HL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "3",
    marks: 7,
    topic: "Kinematics and energy — projectile from a cliff",
    text:
      "A ball of mass 0.150 kg is thrown vertically upwards with a speed of 12.0 m s⁻¹ from the top of a cliff 45.0 m above the sea. Air resistance is negligible. Take g = 9.81 m s⁻².\n\n(a) Calculate the maximum height the ball reaches above the top of the cliff. [2]\n\n(b) Determine the speed with which the ball strikes the sea. [2]\n\n(c) The ball is thrown again with the same speed of 12.0 m s⁻¹ but at 30° above the horizontal. State and explain how the speed on striking the sea compares with your answer to (b). [3]",
    tutorHint:
      "Part (c) is the whole point of the question. Most students recalculate with components and get a different number; make them notice that the energy equation has no angle in it.",
  },
  {
    id: "phy-hl-02",
    subject: "physics",
    level: "HL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "1",
    marks: 7,
    topic: "Circular motion — conical pendulum",
    text:
      "A small ball of mass 0.20 kg is attached to one end of a light inextensible string of length 0.80 m. The other end is fixed, and the ball is swung in a horizontal circle so that the string makes a constant angle of 35° with the vertical. Take g = 9.81 m s⁻².\n\n(a) State the two forces acting on the ball and the direction of each. [2]\n\n(b) Determine the tension in the string. [2]\n\n(c) Determine the period of the circular motion. [3]",
    tutorHint:
      "Watch for 'centrifugal force' in (a). Also watch for r = 0.80 m in (c) instead of 0.80 sin 35° — that single slip is the most common loss of both marks.",
  },
  {
    id: "phy-hl-03",
    subject: "physics",
    level: "HL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "4",
    marks: 7,
    topic: "Thermodynamics — isothermal then isochoric change",
    text:
      "0.25 mol of an ideal monatomic gas at 300 K is compressed isothermally to half its original volume. It is then warmed at constant volume until its pressure doubles again. Take R = 8.31 J mol⁻¹ K⁻¹.\n\n(a) Calculate the work done on the gas during the isothermal compression. [2]\n\n(b) Determine the final temperature of the gas. [2]\n\n(c) Explain, in terms of the motion of the molecules, why the internal energy of the gas does not change during the isothermal compression. [3]",
    tutorHint:
      "In (c) students say 'because it is isothermal', which is restating the question. Push them to: internal energy depends only on temperature, temperature is the mean molecular kinetic energy, so the work done on the gas must leave as thermal energy.",
  },
  {
    id: "phy-hl-04",
    subject: "physics",
    level: "HL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "6",
    marks: 8,
    topic: "Electromagnetic induction — rod on rails",
    text:
      "A conducting rod of length 0.45 m slides at a constant 2.8 m s⁻¹ along two horizontal frictionless rails in a uniform vertical magnetic field of magnetic flux density 0.32 T. The rails are joined at one end by a 1.5 Ω resistor. The rod and the rails have negligible resistance.\n\n(a) Calculate the emf induced across the rod. [2]\n\n(b) Determine the current in the resistor, and explain how the direction of the current is determined. [2]\n\n(c) Determine the magnitude of the horizontal force that must be applied to the rod to keep its speed constant. [2]\n\n(d) Show that the power delivered by this applied force is equal to the power dissipated in the resistor. [2]",
    tutorHint:
      "Part (d) is where the physics lands: there is no friction, so every joule the hand supplies ends up in the resistor. If a student cannot say where the energy goes, (c) was arithmetic rather than understanding.",
  },

  {
    id: "phy-hl-05",
    subject: "physics",
    level: "HL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "5",
    marks: 8,
    topic: "Momentum and impulse — inelastic collision of two trolleys",
    text:
      "Trolley A, of mass 0.80 kg, moves along a horizontal frictionless track at 2.5 m s⁻¹ and collides with stationary trolley B, of mass 1.20 kg. The trolleys couple together on impact and move off as one.\n\n(a) Determine the speed of the coupled trolleys immediately after the collision. [2]\n\n(b) Determine the kinetic energy lost in the collision. [2]\n\n(c) The collision lasts 0.12 s. Determine the magnitude of the average force that trolley A exerts on trolley B. [2]\n\n(d) Explain why the total momentum of the two trolleys is unchanged by the collision although their total kinetic energy is not. [2]",
    tutorHint:
      "The wrong turn is in (a): students conserve kinetic energy instead of momentum, get 1.6 m s⁻¹, and it looks like physics. Momentum is conserved in every collision; kinetic energy only in an elastic one.",
  },

  /* ----------------------------------------------------------- chemistry SL */
  {
    id: "chm-sl-01",
    subject: "chemistry",
    level: "SL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "2",
    marks: 7,
    topic: "Energetics — enthalpy of neutralisation",
    text:
      "50.0 cm³ of 1.00 mol dm⁻³ hydrochloric acid is added to 50.0 cm³ of 1.00 mol dm⁻³ sodium hydroxide solution. Both solutions are initially at 21.0 °C. The maximum temperature reached by the mixture is 27.8 °C. Assume the mixture has a density of 1.00 g cm⁻³ and a specific heat capacity of 4.18 J g⁻¹ K⁻¹.\n\n(a) Calculate the enthalpy change of neutralisation, in kJ mol⁻¹. [4]\n\n(b) State two assumptions made in this calculation. [2]\n\n(c) Suggest why the experimental value is less exothermic than the accepted value. [1]",
    tutorHint:
      "The mark lost most often in (a) is the mass: it is 100.0 g, the whole mixture, not 50.0 g. The second is the sign — a temperature rise means a negative enthalpy change.",
  },
  {
    id: "chm-sl-02",
    subject: "chemistry",
    level: "SL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "5",
    marks: 7,
    topic: "Equilibrium — methanol synthesis",
    text:
      "Methanol is manufactured from carbon monoxide and hydrogen:\n\n    CO(g) + 2H₂(g) ⇌ CH₃OH(g)    ΔH = −90 kJ mol⁻¹\n\n(a) Deduce the expression for the equilibrium constant, Kc. [1]\n\n(b) State and explain the effect on the equilibrium yield of methanol of\n    (i) increasing the total pressure at constant temperature; [2]\n    (ii) increasing the temperature at constant pressure. [2]\n\n(c) Explain why adding a catalyst does not change the equilibrium yield. [2]",
    tutorHint:
      "Insist on 'the position of equilibrium shifts' plus the reason. 'It goes right' with no mention of 3 moles of gas becoming 1 gets one mark out of two every time.",
  },
  {
    id: "chm-sl-03",
    subject: "chemistry",
    level: "SL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "3",
    marks: 7,
    topic: "Organic chemistry — reactions of 1-bromopropane",
    text:
      "Consider the reactions of 1-bromopropane.\n\n(a) 1-bromopropane is warmed with aqueous sodium hydroxide. Name the mechanism, give the structural formula of the organic product, and outline how the mechanism proceeds. [3]\n\n(b) The organic product from (a) is heated under reflux with acidified potassium dichromate(VI). Name the organic product and state the colour change observed. [2]\n\n(c) 1-bromopropane is instead heated with concentrated sodium hydroxide dissolved in ethanol. Name the organic product and name the type of reaction. [2]",
    tutorHint:
      "Part (b) turns on 'under reflux' — that is the full oxidation to the carboxylic acid. Distillation would stop at propanal, and the paper will test both.",
  },
  {
    id: "chm-sl-04",
    subject: "chemistry",
    level: "SL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "7",
    marks: 7,
    topic: "Periodicity and bonding — period 3 trends",
    text:
      "(a) Explain why the first ionisation energy of aluminium is lower than that of magnesium. [2]\n\n(b) The melting point of magnesium oxide is 2852 °C, while that of sodium chloride is 801 °C. Explain this difference. [3]\n\n(c) Explain why the atomic radius decreases from sodium to chlorine across period 3. [2]",
    tutorHint:
      "In (b) students name the charges and stop. Both the charge and the smaller ionic radii raise the lattice enthalpy, and the mark is for saying 'stronger electrostatic attraction between the ions', not just 'stronger bonds'.",
  },

  {
    id: "chm-sl-05",
    subject: "chemistry",
    level: "SL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "4",
    marks: 7,
    topic: "Stoichiometry — limiting reactant and percentage yield",
    text:
      "Magnesium reacts with dilute hydrochloric acid:\n\n    Mg(s) + 2HCl(aq) → MgCl₂(aq) + H₂(g)\n\n2.43 g of magnesium turnings is added to 50.0 cm³ of 2.00 mol dm⁻³ hydrochloric acid, and the hydrogen produced is collected in a gas syringe. M(Mg) = 24.31 g mol⁻¹, and the molar volume of an ideal gas at STP is 22.7 dm³ mol⁻¹.\n\n(a) Deduce, showing your working, which reactant is in excess. [3]\n\n(b) Calculate the volume of hydrogen produced, measured at STP, in dm³. [2]\n\n(c) The volume of hydrogen actually collected was 1.02 dm³ at STP. Calculate the percentage yield. [1]\n\n(d) Suggest one reason why the percentage yield is less than 100%. [1]",
    tutorHint:
      "Both reactants come out at 0.100 mol, and that is the trap — students see equal amounts and say neither is in excess. The 1 : 2 ratio in the equation is the whole question: 0.100 mol of magnesium needs 0.200 mol of acid.",
  },

  /* ------------------------------------------------------------- maths AA HL */
  {
    id: "aa-hl-01",
    subject: "maths-aa",
    level: "HL",
    session: SET_1,
    paper: "Paper 1",
    questionNumber: "5",
    marks: 6,
    topic: "Integration by parts",
    text:
      "(a) Find ∫ x² ln x dx. [4]\n\n(b) Hence evaluate ∫₁ᵉ x² ln x dx, giving your answer in the form (ae³ + b)/9 where a, b ∈ ℤ. [2]",
    tutorHint:
      "If a student picks u = x² they will be integrating by parts forever. Ask which of the two factors gets simpler when differentiated before they write anything down.",
  },
  {
    id: "aa-hl-02",
    subject: "maths-aa",
    level: "HL",
    session: SET_1,
    paper: "Paper 1",
    questionNumber: "8",
    marks: 7,
    topic: "Complex numbers — de Moivre and roots",
    text:
      "Let z = 1 − i√3.\n\n(a) Write z in the form r cis θ, where r > 0 and −π < θ ≤ π. [2]\n\n(b) Hence find z⁶, giving your answer in the form a + bi where a, b ∈ ℝ. [2]\n\n(c) Find the three cube roots of z, giving each in the form r cis θ with −π < θ ≤ π. [3]",
    tutorHint:
      "The argument is negative — −π/3, not π/3 or 2π/3. Sketch the point before computing anything; the arctan key does not know which quadrant you are in.",
  },
  {
    id: "aa-hl-03",
    subject: "maths-aa",
    level: "HL",
    session: SET_2,
    paper: "Paper 1",
    questionNumber: "6",
    marks: 6,
    topic: "Proof by mathematical induction",
    text:
      "Prove by mathematical induction that\n\n    ∑ (r = 1 to n) r · 2ʳ = (n − 1)2ⁿ⁺¹ + 2\n\nfor all n ∈ ℤ⁺. [6]",
    tutorHint:
      "Marks here are for the structure as much as the algebra: the base case with both sides evaluated, the assumption stated as an assumption, and a closing sentence that actually concludes. Students who only do the algebra lose two marks.",
  },
  {
    id: "aa-hl-04",
    subject: "maths-aa",
    level: "HL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "4",
    marks: 7,
    topic: "Vectors — cross product, area and plane",
    text:
      "The points A(1, 2, −1), B(3, −1, 2) and C(0, 4, 3) are given.\n\n(a) Find AB × AC. [3]\n\n(b) Hence find the exact area of triangle ABC. [2]\n\n(c) Find the Cartesian equation of the plane containing A, B and C. [2]",
    tutorHint:
      "Make them substitute B and C back into the plane equation in (c). It costs ten seconds and catches every sign error from (a).",
  },

  {
    id: "aa-hl-05",
    subject: "maths-aa",
    level: "HL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "2",
    marks: 7,
    topic: "Related rates — water draining from a conical tank",
    text:
      "A tank has the shape of an inverted right circular cone with its vertex at the bottom. The cone has a base radius of 3 m and a depth of 6 m. Water drains from a tap at the vertex at a constant rate of 0.2 m³ min⁻¹. At time t minutes the depth of the water is h metres and the volume of water in the tank is V m³.\n\n(a) Show that V = πh³/12. [2]\n\n(b) Find the rate at which the depth of the water is decreasing at the instant when h = 2, giving your answer in m min⁻¹ to three significant figures. [3]\n\n(c) Find the rate at which the area of the circular water surface is decreasing at that same instant. [2]",
    tutorHint:
      "This one is lost before any calculus happens: students write V = (1/3)πr²h and differentiate with both r and h still in it. Make them eliminate r with r = h/2 first — the water in a cone has one variable, not two.",
  },

  /* ------------------------------------------------------------- maths AI SL */
  {
    id: "ai-sl-01",
    subject: "maths-ai",
    level: "SL",
    session: SET_1,
    paper: "Paper 2",
    questionNumber: "1",
    marks: 7,
    topic: "Bivariate statistics — regression line",
    text:
      "Eight students recorded the number of hours, x, they spent working through past papers and their score, y, out of 100 on the test that followed.\n\n    x:   2    4    5    7    8   10   12   14\n    y:  41   48   55   61   64   72   78   85\n\n(a) Find the equation of the regression line of y on x. [2]\n\n(b) Interpret the gradient of this line in the context of the question. [1]\n\n(c) Use your line to estimate the score of a student who spent 9 hours working through past papers. [2]\n\n(d) Explain why this line should not be used to estimate the score of a student who spent 40 hours. [2]",
    tutorHint:
      "Part (d) wants two distinct reasons, and 'it is extrapolation' is only one of them. The other is that the line predicts about 180 marks on a test out of 100.",
  },
  {
    id: "ai-sl-02",
    subject: "maths-ai",
    level: "SL",
    session: SET_1,
    paper: "Paper 1",
    questionNumber: "7",
    marks: 8,
    topic: "Financial mathematics — compound interest and real value",
    text:
      "Priya invests 250 000 INR in an account paying a nominal annual interest rate of 6.5%, compounded monthly.\n\n(a) Find the value of the investment after 5 years. [3]\n\n(b) Find the smallest number of complete years after which the value of the investment first exceeds 400 000 INR. [3]\n\n(c) Over the same period, inflation runs at 5% per annum. Comment on what has happened to the real value of Priya's investment after 5 years. [2]",
    tutorHint:
      "In (b) the answer must be a whole number of years, so the inequality has to be rounded up, not to the nearest. Students who give 7.25 years have done the maths and lost the mark.",
  },
  {
    id: "ai-sl-03",
    subject: "maths-ai",
    level: "SL",
    session: SET_2,
    paper: "Paper 1",
    questionNumber: "4",
    marks: 7,
    topic: "Trigonometry — non-right-angled triangle",
    text:
      "A triangular plot of land ABC has AB = 84 m, BC = 110 m and angle ABC = 68°.\n\n(a) Find the length of AC. [3]\n\n(b) Find the area of the plot. [2]\n\n(c) The plot is to be fenced along all three sides at a cost of 340 INR per metre. Find the total cost of the fencing, to the nearest 1000 INR. [2]",
    tutorHint:
      "The cosine rule here, not the sine rule — the given angle is between the two given sides. Students reach for the sine rule because they met it first.",
  },
  {
    id: "ai-sl-04",
    subject: "maths-ai",
    level: "SL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "3",
    marks: 8,
    topic: "Normal distribution",
    text:
      "The time T, in minutes, that students take to complete a timed exercise is normally distributed with mean 42.0 and standard deviation 6.5.\n\n(a) Find P(T < 35). [2]\n\n(b) Find the time that is exceeded by 10% of students. [2]\n\n(c) A class of 24 students completes the exercise. Find the expected number of students who take longer than 50 minutes. [2]\n\n(d) Two students are chosen at random from a large population. Find the probability that both take longer than 50 minutes. [2]",
    tutorHint:
      "Part (b) is an inverse-normal question and part (a) is not; students who use the same calculator menu for both get (b) wrong. Make them say which one they need before they touch the GDC.",
  },
  {
    id: "ai-sl-05",
    subject: "maths-ai",
    level: "SL",
    session: SET_2,
    paper: "Paper 2",
    questionNumber: "6",
    marks: 8,
    topic: "Chi-squared test for independence",
    text:
      "A school asked 100 Year 12 students and 100 Year 13 students which revision method they prefer. The results are shown in the table.\n\n                  Past papers   Flashcards   Notes\n    Year 12            30            40        30\n    Year 13            50            30        20\n\nA χ² test for independence is carried out at the 5% significance level.\n\n(a) State the null hypothesis and the alternative hypothesis. [2]\n\n(b) Show that the expected number of Year 12 students who prefer flashcards is 35. [2]\n\n(c) Find the χ² statistic and the p-value for this test. [2]\n\n(d) State the number of degrees of freedom and, giving a reason, state whether the null hypothesis should be rejected. [2]",
    tutorHint:
      "The degrees of freedom are (rows − 1)(columns − 1) = 2, not the six cells and not five. With 6 the critical value is 12.6, the statistic of 8.43 falls below it and the conclusion flips — a wrong df does not cost a mark, it inverts the answer.",
  },
];

/* ------------------------------------------------------------ markschemes */

/**
 * Keyed by question id, in a separate collection.
 *
 * Not `{ question, markscheme }` pairs: a pair is one object holding both, and
 * every projection downstream would then be guarding against its own input.
 */
export const MARKSCHEMES: Readonly<Record<string, Markscheme>> = {
  "phy-hl-01": {
    questionId: "phy-hl-01",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Use of v² = u² − 2gh with v = 0, so h = 12.0² / (2 × 9.81)." },
      { marks: 1, text: "h = 7.34 m above the top of the cliff." },
      {
        marks: 1,
        text: "Energy or kinematic method over the whole 45.0 m drop: v² = 12.0² + 2 × 9.81 × 45.0.",
      },
      { marks: 1, text: "v = 32.0 m s⁻¹ (accept 32 m s⁻¹)." },
      { marks: 1, text: "The speed is unchanged / the same 32.0 m s⁻¹." },
      {
        marks: 1,
        text: "Because the initial kinetic energy is the same and gravity does the same work over the same vertical drop, so the final kinetic energy is the same.",
      },
      {
        marks: 1,
        text: "Only the direction of the velocity on impact differs (and the time of flight and range are longer).",
      },
    ],
    note: "In (b) accept 31.9–32.1 m s⁻¹ for rounding, and allow ECF from an incorrect (a). In (c) no credit for 'the same' without a reason; a reason in terms of conservation of energy or of the vertical component is required.",
  },
  "phy-hl-02": {
    questionId: "phy-hl-02",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Weight (0.20 × 9.81 = 1.96 N) acting vertically downwards." },
      { marks: 1, text: "Tension acting along the string, towards the point of support." },
      { marks: 1, text: "Resolving vertically: T cos 35° = mg." },
      { marks: 1, text: "T = 1.962 / cos 35° = 2.40 N." },
      {
        marks: 1,
        text: "Radius of the circle r = 0.80 sin 35° = 0.459 m, with T sin 35° = mω²r (or mv²/r).",
      },
      { marks: 1, text: "ω = 3.87 rad s⁻¹ (or v = 1.78 m s⁻¹)." },
      { marks: 1, text: "Period = 2π/ω = 1.62 s." },
    ],
    note: "No mark for naming a centrifugal or centripetal force among the forces in (a) — the net force is the resultant of the two named, not a third force. In (c) accept the direct result T = 2π√(L cos θ / g) = 1.62 s for all three marks only if the working shows where it comes from.",
  },
  "phy-hl-03": {
    questionId: "phy-hl-03",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Use of W = nRT ln(V₁/V₂) = 0.25 × 8.31 × 300 × ln 2." },
      { marks: 1, text: "W = 432 J of work done ON the gas." },
      {
        marks: 1,
        text: "At constant volume p ∝ T, and the pressure doubles, so the temperature doubles.",
      },
      { marks: 1, text: "Final temperature = 600 K." },
      {
        marks: 1,
        text: "The internal energy of an ideal gas depends only on its temperature.",
      },
      {
        marks: 1,
        text: "Temperature is a measure of the mean random kinetic energy of the molecules, which is unchanged in an isothermal change.",
      },
      {
        marks: 1,
        text: "So ΔU = 0 and the 432 J of work done on the gas is transferred out of it as thermal energy to the surroundings.",
      },
    ],
    note: "Accept 430–433 J in (a). An answer of −432 J is accepted only if it is explicitly labelled as the work done BY the gas.",
  },
  "phy-hl-04": {
    questionId: "phy-hl-04",
    totalMarks: 8,
    points: [
      { marks: 1, text: "Use of ε = BLv = 0.32 × 0.45 × 2.8." },
      { marks: 1, text: "ε = 0.40 V." },
      { marks: 1, text: "I = ε/R = 0.4032 / 1.5 = 0.27 A." },
      {
        marks: 1,
        text: "Direction from Lenz's law (the induced current opposes the change in flux) or from F = qv × B on the charge carriers in the rod.",
      },
      { marks: 1, text: "Use of F = BIL for the magnetic force opposing the motion." },
      { marks: 1, text: "F = 0.32 × 0.2688 × 0.45 = 3.9 × 10⁻² N." },
      { marks: 1, text: "Power from the applied force = Fv = 0.0387 × 2.8 = 0.11 W." },
      {
        marks: 1,
        text: "Power dissipated = εI = 0.4032 × 0.2688 = 0.11 W (or I²R), the same value — the rails are frictionless, so all the work done by the applied force ends up in the resistor.",
      },
    ],
    note: "Accept 0.108–0.109 W in (d). Allow ECF throughout from an incorrect emf in (a).",
  },
  "phy-hl-05": {
    questionId: "phy-hl-05",
    totalMarks: 8,
    points: [
      {
        marks: 1,
        text: "Conservation of momentum: total momentum before = 0.80 × 2.5 = 2.0 kg m s⁻¹, equated to (0.80 + 1.20)v.",
      },
      { marks: 1, text: "v = 1.0 m s⁻¹, in the direction A was originally moving." },
      {
        marks: 1,
        text: "Kinetic energy before = ½ × 0.80 × 2.5² = 2.5 J; kinetic energy after = ½ × 2.00 × 1.0² = 1.0 J.",
      },
      { marks: 1, text: "Kinetic energy lost = 1.5 J, which is 60% of the original." },
      { marks: 1, text: "Impulse on B = change in B's momentum = 1.20 × 1.0 − 0 = 1.2 N s." },
      { marks: 1, text: "Average force = Δp/Δt = 1.2 / 0.12 = 10 N." },
      {
        marks: 1,
        text: "The trolleys push on each other with equal and opposite forces (Newton's third law) and the track is frictionless, so no resultant external force acts on the two-trolley system and its total momentum cannot change.",
      },
      {
        marks: 1,
        text: "Kinetic energy is not a conserved quantity: work is done deforming the trolleys and engaging the coupling, so 1.5 J is transferred to internal energy and sound. Total energy is conserved; kinetic energy is not.",
      },
    ],
    note: "Accept 1.2 kg m s⁻¹ for the impulse — N s and kg m s⁻¹ are the same unit. Allow ECF into (b) and (c) from an incorrect speed in (a). In (c) an answer of 16.7 N comes from dividing the system's total momentum by the time and scores nothing: the force on B is the rate of change of B's momentum alone.",
  },
  "chm-sl-01": {
    questionId: "chm-sl-01",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Mass of the mixture = 100.0 g (both solutions, not one)." },
      { marks: 1, text: "q = mcΔT = 100.0 × 4.18 × 6.8 = 2842 J = 2.84 kJ." },
      { marks: 1, text: "n(H₂O formed) = n(HCl) = 0.0500 × 1.00 = 0.0500 mol." },
      { marks: 1, text: "ΔH = −2.84 / 0.0500 = −56.8 kJ mol⁻¹, negative sign required." },
      { marks: 1, text: "Assumption: no heat is lost to the surroundings or absorbed by the container." },
      {
        marks: 1,
        text: "Assumption: the density and specific heat capacity of the mixture are those of water.",
      },
      {
        marks: 1,
        text: "Heat is lost to the surroundings and to the calorimeter, so the measured temperature rise is smaller than the true one and the value comes out less exothermic.",
      },
    ],
    note: "Accept −56.8 to −57 kJ mol⁻¹. A positive answer scores a maximum of 3 of the first 4 marks. Using 50.0 g loses the first two marks but allows ECF for the rest.",
  },
  "chm-sl-02": {
    questionId: "chm-sl-02",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Kc = [CH₃OH] / ([CO][H₂]²), with the squared hydrogen term." },
      {
        marks: 1,
        text: "(i) The yield increases / the position of equilibrium shifts to the right.",
      },
      {
        marks: 1,
        text: "Because 3 moles of gas form 1 mole of gas, so shifting right reduces the number of gas molecules and opposes the increase in pressure.",
      },
      {
        marks: 1,
        text: "(ii) The yield decreases / the position of equilibrium shifts to the left.",
      },
      {
        marks: 1,
        text: "Because the forward reaction is exothermic, so raising the temperature favours the endothermic reverse reaction, which absorbs the added energy (Kc decreases).",
      },
      {
        marks: 1,
        text: "A catalyst lowers the activation energy of the forward and reverse reactions by the same amount, so both rates increase equally.",
      },
      {
        marks: 1,
        text: "Equilibrium is therefore reached sooner, but Kc and the position of equilibrium are unchanged, so the yield is unchanged.",
      },
    ],
    note: "In (b) a direction with no reason scores 1 of the 2 marks. 'The reaction speeds up' is not a statement about yield and scores nothing in (c).",
  },
  "chm-sl-03": {
    questionId: "chm-sl-03",
    totalMarks: 7,
    points: [
      {
        marks: 1,
        text: "Nucleophilic substitution, Sₙ² (bimolecular) — 1-bromopropane is a primary halogenoalkane.",
      },
      { marks: 1, text: "Product: CH₃CH₂CH₂OH, propan-1-ol." },
      {
        marks: 1,
        text: "The OH⁻ nucleophile attacks the carbon bonded to bromine from the side opposite the Br; the C–O bond forms as the C–Br bond breaks, through a single transition state, and Br⁻ leaves.",
      },
      { marks: 1, text: "(b) Propanoic acid (reflux gives the full oxidation, not the aldehyde)." },
      { marks: 1, text: "Colour change from orange to green." },
      { marks: 1, text: "(c) Propene." },
      { marks: 1, text: "Elimination (accept dehydrohalogenation)." },
    ],
    note: "In (b), 'propanal' is the answer for distillation, not reflux, and scores no mark. Accept a curly-arrow mechanism for the third mark provided the arrow starts at the lone pair or negative charge on the oxygen.",
  },
  "chm-sl-04": {
    questionId: "chm-sl-04",
    totalMarks: 7,
    points: [
      {
        marks: 1,
        text: "The electron removed from aluminium comes from a 3p sub-level, while the one removed from magnesium comes from a 3s sub-level.",
      },
      {
        marks: 1,
        text: "The 3p electron is higher in energy, further from the nucleus on average and better shielded, so less energy is needed to remove it.",
      },
      { marks: 1, text: "Both are giant ionic lattices, so the melting point measures the lattice strength." },
      {
        marks: 1,
        text: "Mg²⁺ and O²⁻ each carry twice the charge of Na⁺ and Cl⁻.",
      },
      {
        marks: 1,
        text: "The ions are also smaller, so the electrostatic attraction between them (the lattice enthalpy) is much greater and far more energy is needed to separate them.",
      },
      {
        marks: 1,
        text: "Across period 3 the nuclear charge increases while electrons are added to the same main energy level, so the shielding is approximately constant.",
      },
      {
        marks: 1,
        text: "The effective nuclear charge therefore rises and the outer electrons are pulled in more strongly, so the atomic radius decreases.",
      },
    ],
    note: "In (b) 'stronger bonds' alone scores nothing — the answer must refer to charge and size, and to electrostatic attraction between the ions. Do not credit 'more shells' anywhere in (c).",
  },
  "chm-sl-05": {
    questionId: "chm-sl-05",
    totalMarks: 7,
    points: [
      { marks: 1, text: "n(Mg) = 2.43 / 24.31 = 0.100 mol." },
      { marks: 1, text: "n(HCl) = 0.0500 dm³ × 2.00 mol dm⁻³ = 0.100 mol." },
      {
        marks: 1,
        text: "The equation requires 2 mol of HCl for every 1 mol of Mg, so 0.100 mol of magnesium would need 0.200 mol of acid: the acid is the limiting reactant and the magnesium is in excess, with half of it (0.0500 mol) left unreacted.",
      },
      {
        marks: 1,
        text: "n(H₂) = ½ × n(HCl) = 0.0500 mol — set by the limiting acid, not by the metal.",
      },
      { marks: 1, text: "V(H₂) = 0.0500 × 22.7 = 1.14 dm³ (1.135 dm³)." },
      { marks: 1, text: "Percentage yield = (1.02 / 1.135) × 100 = 89.9%." },
      {
        marks: 1,
        text: "Any one of: hydrogen escaped before the syringe was connected, or the apparatus leaked; some hydrogen stayed in the flask or dissolved in the solution; the magnesium was coated with an oxide layer, so the reaction was incomplete in the time allowed.",
      },
    ],
    note: "Accept 0.0999–0.100 mol in (a) and 1.13–1.14 dm³ in (b). In (c) accept 89.4–90%, since working from a rounded 1.14 dm³ gives 89.5%. Taking magnesium as the limiting reactant gives 0.100 mol of hydrogen and 2.27 dm³; that loses the third and fourth marks but allows ECF for the fifth and sixth.",
  },
  "aa-hl-01": {
    questionId: "aa-hl-01",
    totalMarks: 6,
    points: [
      { marks: 1, text: "Chooses u = ln x and dv = x² dx, so du = (1/x) dx and v = x³/3." },
      { marks: 1, text: "Applies the formula: (x³/3) ln x − ∫ (x³/3)(1/x) dx." },
      { marks: 1, text: "∫ x²/3 dx = x³/9." },
      { marks: 1, text: "(x³/3) ln x − x³/9 + C, constant of integration required." },
      {
        marks: 1,
        text: "Evaluates at the limits: at x = e, (e³/3)(1) − e³/9 = 2e³/9; at x = 1, 0 − 1/9 = −1/9.",
      },
      { marks: 1, text: "(2e³ + 1)/9." },
    ],
    note: "In (a) the omission of + C loses the fourth mark only; the first three are still available. In (b) a decimal answer (4.57) scores at most 1 of the 2 marks, since the exact form was asked for.",
  },
  "aa-hl-02": {
    questionId: "aa-hl-02",
    totalMarks: 7,
    points: [
      { marks: 1, text: "r = |z| = √(1² + (√3)²) = √4 = 2." },
      { marks: 1, text: "θ = −π/3, so z = 2 cis(−π/3) — the argument is negative (fourth quadrant)." },
      { marks: 1, text: "By de Moivre, z⁶ = 2⁶ cis(6 × −π/3) = 64 cis(−2π)." },
      { marks: 1, text: "z⁶ = 64, i.e. 64 + 0i." },
      { marks: 1, text: "Cube roots have modulus 2^(1/3) and arguments (−π/3 + 2kπ)/3." },
      { marks: 1, text: "Arguments −π/9, 5π/9 and −7π/9." },
      {
        marks: 1,
        text: "2^(1/3) cis(−π/9), 2^(1/3) cis(5π/9), 2^(1/3) cis(−7π/9) — all three, all arguments in the required range.",
      },
    ],
    note: "An argument of +π/3 in (a) loses that mark and, by ECF, gives z⁶ = 64 anyway — award (b) but not (a). In (c) accept 11π/9 only if converted into the stated range; the three roots must be 2π/3 apart.",
  },
  "aa-hl-03": {
    questionId: "aa-hl-03",
    totalMarks: 6,
    points: [
      {
        marks: 1,
        text: "Base case n = 1: LHS = 1 × 2¹ = 2, RHS = (1 − 1)2² + 2 = 2, so the result holds for n = 1.",
      },
      {
        marks: 1,
        text: "States the inductive assumption clearly: assume ∑(r = 1 to k) r·2ʳ = (k − 1)2^(k+1) + 2 for some k ∈ ℤ⁺.",
      },
      {
        marks: 1,
        text: "Considers the sum to k + 1 by adding the (k+1)th term: (k − 1)2^(k+1) + 2 + (k + 1)2^(k+1).",
      },
      { marks: 1, text: "Factorises 2^(k+1): 2^(k+1)[(k − 1) + (k + 1)] + 2 = 2^(k+1)(2k) + 2." },
      {
        marks: 1,
        text: "Rewrites as k · 2^(k+2) + 2 = ((k + 1) − 1)2^((k+1)+1) + 2, which is the result for n = k + 1.",
      },
      {
        marks: 1,
        text: "Concludes: the result is true for n = 1, and if it is true for n = k it is true for n = k + 1, so by mathematical induction it is true for all n ∈ ℤ⁺.",
      },
    ],
    note: "The second and sixth marks are for the structure of the proof, not the algebra, and are the two most often lost. 'Assume true for all k' forfeits the second mark — the assumption is for some k.",
  },
  "aa-hl-04": {
    questionId: "aa-hl-04",
    totalMarks: 7,
    points: [
      { marks: 1, text: "AB = (2, −3, 3) and AC = (−1, 2, 4)." },
      { marks: 1, text: "Sets up the determinant or the component formula for the cross product." },
      { marks: 1, text: "AB × AC = (−18, −11, 1)." },
      { marks: 1, text: "|AB × AC| = √(324 + 121 + 1) = √446." },
      { marks: 1, text: "Area = ½√446 (≈ 10.6)." },
      { marks: 1, text: "Normal (−18, −11, 1), so the plane is −18x − 11y + z = d." },
      {
        marks: 1,
        text: "Substituting A(1, 2, −1) gives d = −41, so 18x + 11y − z = 41.",
      },
    ],
    note: "Accept any non-zero scalar multiple of the normal and the corresponding equation. A sign error in one component of (a) loses the third mark but allows ECF through (b) and (c).",
  },
  "aa-hl-05": {
    questionId: "aa-hl-05",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Uses similar triangles to eliminate r: r/h = 3/6, so r = h/2." },
      { marks: 1, text: "V = (1/3)π(h/2)²h = πh³/12, as required." },
      { marks: 1, text: "dV/dh = πh²/4, and dh/dt = (dV/dt) ÷ (dV/dh) by the chain rule." },
      { marks: 1, text: "At h = 2, dV/dh = π and dV/dt = −0.2, so dh/dt = −0.2/π." },
      {
        marks: 1,
        text: "dh/dt = −0.0637, so the depth is decreasing at 0.0637 m min⁻¹ (3 s.f.).",
      },
      { marks: 1, text: "A = πr² = πh²/4, so dA/dt = (dA/dh)(dh/dt) = (πh/2)(dh/dt)." },
      {
        marks: 1,
        text: "dA/dt = π × (−0.2/π) = −0.2, so the water surface is shrinking at 0.200 m² min⁻¹.",
      },
    ],
    note: "In (a) a bare statement of the result with no use of r = h/2 scores nothing — 'show that' is marked on the elimination of r. Accept 0.0636–0.0637 m min⁻¹ in (b). A positive rate is accepted in (b) and (c) only if it is described as a decrease; a negative value reported as an increase loses the final mark of that part. Allow ECF into (c) from an incorrect dh/dt.",
  },
  "ai-sl-01": {
    questionId: "ai-sl-01",
    totalMarks: 7,
    points: [
      { marks: 1, text: "Gradient 3.64 (3 s.f.)." },
      { marks: 1, text: "y = 3.64x + 34.8." },
      {
        marks: 1,
        text: "Each additional hour spent on past papers is associated with about 3.64 more marks on the test.",
      },
      { marks: 1, text: "Substitutes x = 9 into the regression line." },
      { marks: 1, text: "y ≈ 67.6, so about 68 marks." },
      { marks: 1, text: "40 hours is well outside the range of the data (2 to 14 hours), so this is extrapolation." },
      {
        marks: 1,
        text: "The line would also predict about 180 marks, which is impossible on a test marked out of 100.",
      },
    ],
    note: "Accept 3.6 to 3.65 for the gradient and 34.7 to 34.8 for the intercept. In (b) a bare 'more hours means a higher score' does not use the value and scores nothing. In (d) the two marks are for two distinct reasons.",
  },
  "ai-sl-02": {
    questionId: "ai-sl-02",
    totalMarks: 8,
    points: [
      { marks: 1, text: "Monthly rate 0.065/12 and 60 compounding periods." },
      { marks: 1, text: "FV = 250000(1 + 0.065/12)⁶⁰." },
      { marks: 1, text: "FV = 345 700 INR (3 s.f.), accept 345 718." },
      {
        marks: 1,
        text: "Forms the inequality 250000(1 + 0.065/12)^(12n) > 400000, i.e. (1.0054167)^(12n) > 1.6.",
      },
      { marks: 1, text: "Solves to give 12n > 87.0, so n > 7.25." },
      {
        marks: 1,
        text: "8 complete years (at 7 years the value is 393 600 INR, at 8 years it is 419 900 INR).",
      },
      { marks: 1, text: "250000(1.05)⁵ = 319 100 INR is what is needed just to keep pace with inflation." },
      {
        marks: 1,
        text: "345 700 > 319 100, so the real value has risen — by roughly 8% in terms of purchasing power.",
      },
    ],
    note: "Accept answers from the GDC finance solver provided the entries are shown. In (b), 7.25 years or 7 years scores a maximum of 2 of the 3 marks: the question asks for complete years after which the value FIRST exceeds the target.",
  },
  "ai-sl-03": {
    questionId: "ai-sl-03",
    totalMarks: 7,
    points: [
      {
        marks: 1,
        text: "Cosine rule: AC² = 84² + 110² − 2(84)(110) cos 68° (the given angle lies between the given sides).",
      },
      { marks: 1, text: "AC² = 19 156 − 6924 = 12 232." },
      { marks: 1, text: "AC = 111 m (110.6 m)." },
      { marks: 1, text: "Area = ½ × 84 × 110 × sin 68°." },
      { marks: 1, text: "Area = 4280 m² (4284 m²)." },
      { marks: 1, text: "Perimeter = 84 + 110 + 110.6 = 304.6 m." },
      { marks: 1, text: "Cost = 304.6 × 340 = 103 564 INR ≈ 104 000 INR." },
    ],
    note: "Using the sine rule in (a) cannot work from the given data and scores nothing; allow ECF into (b) and (c) from an incorrect AC. In (c) an answer of 103 564 is accepted but the question asked for the nearest 1000.",
  },
  "ai-sl-04": {
    questionId: "ai-sl-04",
    totalMarks: 8,
    points: [
      { marks: 1, text: "Standardises or uses the GDC: z = (35 − 42.0)/6.5 = −1.077." },
      { marks: 1, text: "P(T < 35) = 0.141." },
      { marks: 1, text: "Recognises this as an inverse normal problem with P(T < t) = 0.90." },
      { marks: 1, text: "t = 50.3 minutes." },
      { marks: 1, text: "P(T > 50) = 0.109." },
      { marks: 1, text: "Expected number = 24 × 0.1093 = 2.62 students." },
      { marks: 1, text: "Recognises independence, so the probability is 0.1093²." },
      { marks: 1, text: "0.0119 (3 s.f.)." },
    ],
    note: "Accept 0.140–0.141 in (a) and 50.3–50.4 in (b). In (c) do not penalise a non-integer answer — an expected value need not be a whole number — but 'about 3 students' alone scores 1 of the 2 marks.",
  },
  "ai-sl-05": {
    questionId: "ai-sl-05",
    totalMarks: 8,
    points: [
      { marks: 1, text: "H₀: the preferred revision method is independent of the year group." },
      {
        marks: 1,
        text: "H₁: the preferred revision method is not independent of the year group.",
      },
      {
        marks: 1,
        text: "Expected frequency = (row total × column total) ÷ grand total = (100 × 70) ÷ 200.",
      },
      { marks: 1, text: "Expected frequency = 35, as required." },
      {
        marks: 1,
        text: "χ² = 8.43 (8.4286), from the GDC or from summing (O − E)²/E over the six cells.",
      },
      { marks: 1, text: "p-value = 0.0148 (3 s.f.)." },
      { marks: 1, text: "Degrees of freedom = (2 − 1)(3 − 1) = 2." },
      {
        marks: 1,
        text: "Since 0.0148 < 0.05 the null hypothesis is rejected: there is sufficient evidence at the 5% significance level of an association between year group and preferred revision method.",
      },
    ],
    note: "Accept 8.42–8.43 for the statistic and 0.0147–0.0148 for the p-value. The critical-value route earns the last mark equally: the 5% critical value at 2 degrees of freedom is 5.99, and 8.43 > 5.99. A conclusion with no comparison — to 0.05 or to the critical value — scores nothing, and 'the year group determines the method' is a causal claim this test does not support. Allow ECF for the conclusion from an incorrect number of degrees of freedom.",
  },
};

/* ---------------------------------------------------------------- the source */

/**
 * Our own catalogue, as a `PastPaperSource`.
 *
 * Async because the interface is: a licensed library will be an HTTP call and
 * the panel should not have to change shape when it arrives.
 */
export const catalogue: PastPaperSource = {
  id: "ibgram-practice",
  label: "IBGram practice sets",

  async questions() {
    return [...QUESTIONS];
  },

  async question(id: string) {
    return QUESTIONS.find((question) => question.id === id) ?? null;
  },

  /**
   * The separate call. Nothing above returns this, and nothing here returns a
   * question — which is why `loadMarkschemeAction` is the only path to it and
   * the role check there is the only check that has to be right.
   */
  async markscheme(questionId: string) {
    return MARKSCHEMES[questionId] ?? null;
  },
};

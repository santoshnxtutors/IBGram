/**
 * The syllabus the attainment band is measured against.
 *
 * ## Why this file exists
 *
 * `attainmentBands()` in `src/lib/student/week.ts` draws a band only where
 * both halves are real: enough rated lesson notes, AND a syllabus to measure
 * coverage against. It deliberately omits a subject with no topics rather than
 * rendering "Band 5, 14 of 0 topics" — that is not a softer version of the
 * truth, it is a different claim.
 *
 * So until something seeds this table, §4.5 — the row the student plan calls
 * the signature of the dashboard — renders for nobody. The logic was written
 * and tested a long time before it had a denominator. This is the denominator.
 *
 * ## What is in here, and what is not
 *
 * The subjects with the most tutors on the platform, which is where lesson
 * notes will actually land. Seeding all ~40 subject/curriculum pairs would be
 * mostly rows nobody writes a note against, and a syllabus nobody uses still
 * has to be maintained when the examining board revises it.
 *
 * Topics are the TEACHING units of each course — the granularity a tutor would
 * actually tick off after a lesson — not the full sub-topic tree. A syllabus
 * broken into 180 leaf nodes gives a coverage figure that never moves, which
 * reads to a parent as a tutor who is making no progress.
 *
 * ## Accuracy
 *
 * IB DP sciences and mathematics follow the syllabus for first assessment
 * 2025 (the themed A-E structure for the sciences, the five-topic structure
 * for Mathematics AA and AI). IGCSE follows the Cambridge 0580/0620/0625/0610
 * core topic lists. Where a board revises a syllabus, correct it HERE and
 * re-run the seed: the topic text is the join key, so a rename is a migration
 * of its own and `scripts/seed-syllabus/seed.ts` handles it by deactivating
 * rather than deleting.
 */

export type SyllabusSeed = {
  /** "IB" | "IGCSE" — matches `TutorSubject.curriculum`. */
  curriculum: string;
  /** The canonical name. */
  subjectName: string;
  /**
   * Other names tutors write for the same course.
   *
   * This is the whole difference between a working band and a blank one.
   * Production's `TeachingSession.subject` holds "IGCSE Maths", "Physics HL",
   * "Chemistry SL" and "Maths AA SL" — free text a tutor typed mid-lesson,
   * never a value picked from a list. `norm()` matches on that string, so a
   * syllabus filed only under "Mathematics" matches none of them and every
   * student shows "Not graded yet" forever.
   *
   * Each alias gets its own copy of the topic set. Cheap: a few hundred rows,
   * and the alternative is fuzzy matching, which silently attaches an IGCSE
   * syllabus to an IB lesson and reports a coverage figure that is wrong
   * rather than absent.
   */
  aliases?: string[];
  /**
   * Whether this course is taught at Higher and Standard level.
   *
   * When true the seed emits "<name> HL" with every topic, and "<name> SL"
   * with the (HL)-marked topics removed — which is not a convenience, it is
   * the correct denominator. An SL student measured against the HL syllabus
   * can never reach full coverage, and would watch their own percentage sit
   * permanently short for topics they are not taught.
   */
  levels?: boolean;
  /** The paper/theme a topic sits under, for grouping. Optional. */
  units: { unit: string | null; topics: string[] }[];
};

/**
 * A topic the HL course has and the SL course does not.
 *
 * Two spellings, because both read naturally and both are in the data:
 * a trailing marker on an otherwise shared topic ("Vectors (HL)"), and a
 * leading one where the HL-ness is the name of the thing ("HL essay").
 *
 * The leading form is why this is a function rather than an inline regex: the
 * first version matched only "(HL)", so IB English's SL variant came out
 * identical to its HL variant — an SL student measured against an assessment
 * they do not sit.
 */
export function isHigherLevelOnly(topic: string): boolean {
  return /\(HL\)/.test(topic) || /^HL\s/i.test(topic.trim());
}

/**
 * Every name one subject's syllabus should be filed under, with the topic set
 * that name should carry.
 *
 * Exported so the seed and its test agree on the expansion rather than each
 * having an opinion about it.
 */
export function variantsOf(subject: SyllabusSeed): { subjectName: string; topics: { unit: string | null; topic: string }[] }[] {
  const flat = subject.units.flatMap((group) =>
    group.topics.map((topic) => ({ unit: group.unit, topic })),
  );
  const standardOnly = flat.filter((row) => !isHigherLevelOnly(row.topic));

  const baseNames = [subject.subjectName, ...(subject.aliases ?? [])];
  const out: { subjectName: string; topics: { unit: string | null; topic: string }[] }[] = [];

  for (const name of baseNames) {
    out.push({ subjectName: name, topics: flat });
    if (subject.levels) {
      out.push({ subjectName: `${name} HL`, topics: flat });
      out.push({ subjectName: `${name} SL`, topics: standardOnly });
    }
  }

  // Two aliases can normalise to the same slug ("Maths AA" and "maths aa").
  // The unique index would reject the second; drop it here with a reason.
  const seen = new Set<string>();
  return out.filter((variant) => {
    const key = slugifySubject(variant.subjectName);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Normalise a subject name for matching.
 *
 * MUST stay identical to `norm()` in src/lib/student/week.ts — if the two ever
 * diverge, notes stop matching topics and every band silently disappears,
 * which looks exactly like "no student has been graded yet".
 */
export function slugifySubject(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export const SYLLABUS: SyllabusSeed[] = [
  /* ------------------------------------------------------------------ IB DP */
  {
    curriculum: "IB",
    subjectName: "Physics",
    aliases: ["IB Physics"],
    levels: true,
    units: [
      {
        unit: "A — Space, time and motion",
        topics: ["Kinematics", "Forces and momentum", "Work, energy and power", "Rigid body mechanics (HL)", "Galilean and special relativity (HL)"],
      },
      {
        unit: "B — The particulate nature of matter",
        topics: ["Thermal energy transfers", "Greenhouse effect", "Gas laws", "Thermodynamics (HL)", "Current and circuits"],
      },
      {
        unit: "C — Wave behaviour",
        topics: ["Simple harmonic motion", "Wave model", "Wave phenomena", "Standing waves and resonance", "Doppler effect"],
      },
      {
        unit: "D — Fields",
        topics: ["Gravitational fields", "Electric and magnetic fields", "Motion in electromagnetic fields", "Induction (HL)"],
      },
      {
        unit: "E — Nuclear and quantum physics",
        topics: ["Structure of the atom", "Quantum physics (HL)", "Radioactive decay", "Fission", "Fusion and stars"],
      },
      { unit: "Assessment", topics: ["Internal assessment", "Experimental skills and data analysis"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Chemistry",
    aliases: ["IB Chemistry"],
    levels: true,
    units: [
      {
        unit: "Structure",
        topics: ["Models of the particulate nature of matter", "The nuclear atom", "Electron configurations", "Counting particles by mass: the mole", "Ionic model", "Covalent model", "Metallic model", "From models to materials"],
      },
      {
        unit: "Reactivity",
        topics: ["Measuring enthalpy changes", "Energy cycles in reactions", "Energy from fuels", "Entropy and spontaneity (HL)", "How much, how fast, how far", "Rate of reaction", "Equilibrium", "Proton transfer reactions", "Electron transfer reactions", "Electrochemical cells", "Electron sharing reactions", "Electron-pair sharing reactions"],
      },
      { unit: "Assessment", topics: ["Internal assessment", "Practical and data analysis skills"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Biology",
    aliases: ["IB Biology"],
    levels: true,
    units: [
      { unit: "A — Unity and diversity", topics: ["Water", "Nucleic acids", "Origins of cells (HL)", "Cell structure", "Viruses (HL)", "Diversity of organisms", "Classification and cladistics", "Evolution and speciation", "Conservation of biodiversity"] },
      { unit: "B — Form and function", topics: ["Carbohydrates and lipids", "Proteins", "Membranes and membrane transport", "Organelles and compartmentalization", "Cell specialization", "Gas exchange", "Transport", "Muscle and motility (HL)", "Adaptation to environment", "Ecological niches"] },
      { unit: "C — Interaction and interdependence", topics: ["Enzymes and metabolism", "Cell respiration", "Photosynthesis", "Chemical signalling (HL)", "Neural signalling", "Integration of body systems", "Defence against disease", "Populations and communities", "Transfers of energy and matter"] },
      { unit: "D — Continuity and change", topics: ["DNA replication", "Protein synthesis", "Mutations and gene editing", "Cell and nuclear division", "Gene expression (HL)", "Water potential", "Reproduction", "Inheritance", "Homeostasis", "Natural selection", "Stability and change", "Climate change"] },
      { unit: "Assessment", topics: ["Internal assessment", "Practical and data analysis skills"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Mathematics",
    aliases: ["Maths", "Math", "IB Mathematics", "IB Maths"],
    levels: true,
    units: [
      { unit: "Topic 1 — Number and algebra", topics: ["Sequences and series", "Exponents and logarithms", "Binomial theorem", "Proof", "Complex numbers (HL)", "Systems of equations (HL)"] },
      { unit: "Topic 2 — Functions", topics: ["Linear and quadratic functions", "Rational and exponential functions", "Transformations of graphs", "Polynomial functions (HL)", "Solving equations graphically"] },
      { unit: "Topic 3 — Geometry and trigonometry", topics: ["Geometry of 3D solids", "Trigonometric ratios and the unit circle", "Trigonometric equations and identities", "Vectors (HL)", "Vector equations of lines and planes (HL)"] },
      { unit: "Topic 4 — Statistics and probability", topics: ["Descriptive statistics", "Correlation and regression", "Probability and conditional probability", "Discrete and continuous random variables", "The normal distribution", "Hypothesis testing (HL)"] },
      { unit: "Topic 5 — Calculus", topics: ["Limits and the derivative", "Differentiation techniques", "Applications of differentiation", "Integration techniques", "Applications of integration", "Differential equations (HL)", "Maclaurin series (HL)"] },
      { unit: "Assessment", topics: ["Mathematical exploration (IA)", "Calculator skills and exam technique"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Math AA",
    aliases: ["Maths AA", "Mathematics AA", "Mathematics: Analysis and Approaches", "Math Analysis and Approaches"],
    levels: true,
    units: [
      { unit: "Topic 1 — Number and algebra", topics: ["Sequences and series", "Exponents and logarithms", "Binomial theorem", "Proof by induction (HL)", "Complex numbers (HL)"] },
      { unit: "Topic 2 — Functions", topics: ["Function notation and domain", "Quadratic functions", "Rational functions", "Exponential and logarithmic functions", "Transformations of graphs", "Polynomial functions and the factor theorem (HL)"] },
      { unit: "Topic 3 — Geometry and trigonometry", topics: ["Right-angled and non-right-angled trigonometry", "The unit circle and radian measure", "Trigonometric identities", "Trigonometric equations", "Vectors (HL)", "Lines and planes in 3D (HL)"] },
      { unit: "Topic 4 — Statistics and probability", topics: ["Descriptive statistics", "Correlation and linear regression", "Probability and Venn diagrams", "Conditional probability", "Discrete random variables", "The binomial distribution", "The normal distribution", "Bayes' theorem (HL)"] },
      { unit: "Topic 5 — Calculus", topics: ["Limits and continuity", "Differentiation from first principles", "Chain, product and quotient rules", "Stationary points and optimisation", "Related rates (HL)", "Integration by substitution", "Integration by parts (HL)", "Kinematics using calculus", "Volumes of revolution (HL)", "Differential equations (HL)", "Maclaurin series (HL)"] },
      { unit: "Assessment", topics: ["Mathematical exploration (IA)", "Paper 1 technique (no calculator)", "Paper 2 technique (calculator)", "Paper 3 technique (HL)"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Math AI",
    aliases: ["Maths AI", "Mathematics AI", "Mathematics: Applications and Interpretation", "Math Applications and Interpretation"],
    levels: true,
    units: [
      { unit: "Topic 1 — Number and algebra", topics: ["Standard form and rounding", "Sequences and series", "Financial mathematics", "Exponents and logarithms", "Approximation and error", "Matrices (HL)", "Complex numbers in applications (HL)"] },
      { unit: "Topic 2 — Functions", topics: ["Linear models", "Quadratic models", "Exponential and logarithmic models", "Piecewise and other models", "Transformations", "Modelling with sinusoidal functions"] },
      { unit: "Topic 3 — Geometry and trigonometry", topics: ["Distance and midpoint in 3D", "Volume and surface area", "Right-angled and non-right-angled trigonometry", "Voronoi diagrams", "Vectors and their applications (HL)", "Graph theory (HL)"] },
      { unit: "Topic 4 — Statistics and probability", topics: ["Sampling and data collection", "Descriptive statistics", "Correlation, regression and Pearson's r", "Probability", "Discrete and continuous distributions", "The normal distribution", "Chi-squared and t-tests", "Spearman's rank"] },
      { unit: "Topic 5 — Calculus", topics: ["Introduction to differentiation", "Tangents, normals and optimisation", "Introduction to integration", "Trapezoidal rule", "Kinematics", "Differential equations and Euler's method (HL)"] },
      { unit: "Assessment", topics: ["Mathematical exploration (IA)", "Paper 1 technique", "Paper 2 technique", "Paper 3 technique (HL)"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Economics",
    aliases: ["IB Economics"],
    levels: true,
    units: [
      { unit: "Unit 1 — Introduction", topics: ["Scarcity, choice and opportunity cost", "The nine central concepts", "Economic methodology"] },
      { unit: "Unit 2 — Microeconomics", topics: ["Demand and supply", "Elasticities", "Market equilibrium and efficiency", "Market failure and externalities", "Public goods and common pool resources", "Government intervention in markets", "Theory of the firm (HL)"] },
      { unit: "Unit 3 — Macroeconomics", topics: ["Measuring economic activity", "Aggregate demand and aggregate supply", "Macroeconomic objectives", "Unemployment and inflation", "Economic growth and inequality", "Fiscal policy", "Monetary policy", "Supply-side policies"] },
      { unit: "Unit 4 — The global economy", topics: ["Benefits of international trade", "Protectionism", "Exchange rates", "Balance of payments", "Economic integration", "Economic development and sustainability", "Barriers to development", "Strategies to promote development"] },
      { unit: "Assessment", topics: ["Internal assessment portfolio", "Paper 1 essay technique", "Paper 2 data response technique", "Paper 3 policy paper (HL)"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "English",
    aliases: ["English A: Literature", "English A: Language and Literature", "English A", "IB English"],
    levels: true,
    units: [
      { unit: "Areas of exploration", topics: ["Readers, writers and texts", "Time and space", "Intertextuality: connecting texts"] },
      { unit: "Skills", topics: ["Close reading and guided analysis", "Comparative essay technique", "Non-literary text analysis", "Literary devices and style", "Writing a thesis-driven argument"] },
      { unit: "Assessment", topics: ["Individual oral", "Learner portfolio", "HL essay", "Paper 1 guided analysis", "Paper 2 comparative essay"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "Extended Essay (EE)",
    units: [
      { unit: "Process", topics: ["Choosing a subject and topic", "Framing a research question", "Research methods and sources", "Reflection sessions and the RPPF", "Referencing and academic honesty"] },
      { unit: "Writing", topics: ["Structuring the argument", "Analysis and evaluation", "Introduction and conclusion", "Formal presentation and word count", "Final review against the criteria"] },
    ],
  },
  {
    curriculum: "IB",
    subjectName: "MYP Mathematics",
    aliases: ["IB MYP Mathematics", "MYP Maths"],
    units: [
      { unit: "Number and algebra", topics: ["Number systems and operations", "Ratio, proportion and percentage", "Algebraic expressions and equations", "Sequences and patterns", "Indices and standard form"] },
      { unit: "Geometry and trigonometry", topics: ["Angles and polygons", "Perimeter, area and volume", "Transformations", "Pythagoras and right-angled trigonometry", "Coordinate geometry"] },
      { unit: "Statistics and probability", topics: ["Collecting and displaying data", "Measures of central tendency and spread", "Probability", "Interpreting data and bias"] },
      { unit: "Assessment", topics: ["Criterion A: Knowing and understanding", "Criterion B: Investigating patterns", "Criterion C: Communicating", "Criterion D: Applying mathematics in real-life contexts"] },
    ],
  },

  /* ------------------------------------------------------------------ IGCSE */
  {
    curriculum: "IGCSE",
    subjectName: "Mathematics",
    aliases: ["Maths", "Math", "IGCSE Mathematics", "IGCSE Maths", "Additional Mathematics"],
    units: [
      { unit: "Number", topics: ["Types of number", "Fractions, decimals and percentages", "Ratio and proportion", "Standard form", "Limits of accuracy", "Money and finance"] },
      { unit: "Algebra and graphs", topics: ["Algebraic manipulation", "Linear equations and inequalities", "Simultaneous equations", "Quadratic equations", "Sequences", "Functions", "Graphs of functions", "Differentiation (Extended)"] },
      { unit: "Coordinate geometry", topics: ["Gradient and equation of a straight line", "Parallel and perpendicular lines", "Length and midpoint"] },
      { unit: "Geometry", topics: ["Geometrical terms and constructions", "Angle properties", "Symmetry", "Similarity and congruence", "Circle theorems (Extended)"] },
      { unit: "Mensuration", topics: ["Perimeter and area", "Circles, arcs and sectors", "Surface area and volume", "Compound shapes"] },
      { unit: "Trigonometry", topics: ["Pythagoras' theorem", "Right-angled trigonometry", "Sine and cosine rules (Extended)", "3D trigonometry (Extended)", "Trigonometric graphs (Extended)"] },
      { unit: "Transformations and vectors", topics: ["Transformations", "Vectors in two dimensions", "Magnitude of a vector (Extended)"] },
      { unit: "Probability", topics: ["Probability of single events", "Combined events and tree diagrams", "Conditional probability (Extended)"] },
      { unit: "Statistics", topics: ["Collecting and displaying data", "Averages and range", "Cumulative frequency (Extended)", "Histograms (Extended)", "Scatter diagrams and correlation"] },
    ],
  },
  {
    curriculum: "IGCSE",
    subjectName: "Physics",
    aliases: ["IGCSE Physics"],
    units: [
      { unit: "Motion, forces and energy", topics: ["Physical quantities and measurement", "Motion", "Mass and weight", "Density", "Forces", "Momentum (Extended)", "Energy stores and transfers", "Work and power", "Pressure"] },
      { unit: "Thermal physics", topics: ["Kinetic particle model of matter", "Thermal expansion", "Specific heat capacity", "Melting, boiling and evaporation", "Conduction, convection and radiation"] },
      { unit: "Waves", topics: ["General properties of waves", "Light and reflection", "Refraction and total internal reflection", "Lenses", "Dispersion and the electromagnetic spectrum", "Sound"] },
      { unit: "Electricity and magnetism", topics: ["Simple magnetism", "Electrical quantities", "Series and parallel circuits", "Electrical safety", "Electromagnetic effects", "The d.c. motor and a.c. generator"] },
      { unit: "Nuclear physics", topics: ["The nuclear model of the atom", "Radioactivity and half-life", "Safety precautions"] },
      { unit: "Space physics", topics: ["Earth, Moon and the Solar System", "Stars and the Universe"] },
      { unit: "Practical skills", topics: ["Planning an experiment", "Recording and analysing data", "Evaluating and improving a method"] },
    ],
  },
  {
    curriculum: "IGCSE",
    subjectName: "Chemistry",
    aliases: ["IGCSE Chemistry"],
    units: [
      { unit: "States of matter", topics: ["Solids, liquids and gases", "Diffusion"] },
      { unit: "Atoms, elements and compounds", topics: ["Atomic structure and the Periodic Table", "Ionic bonding", "Covalent bonding", "Metallic bonding", "Giant structures"] },
      { unit: "Stoichiometry", topics: ["Formulae and equations", "Relative formula mass", "The mole concept", "Concentration and titration calculations (Extended)"] },
      { unit: "Electrochemistry", topics: ["Electrolysis", "Hydrogen-oxygen fuel cells"] },
      { unit: "Chemical energetics", topics: ["Exothermic and endothermic reactions", "Bond energy calculations (Extended)"] },
      { unit: "Chemical reactions", topics: ["Rate of reaction", "Reversible reactions and equilibrium", "Redox reactions"] },
      { unit: "Acids, bases and salts", topics: ["Acids and bases", "Oxides", "Preparation of salts"] },
      { unit: "The Periodic Table", topics: ["Group I properties", "Group VII properties", "Transition elements", "Noble gases"] },
      { unit: "Metals", topics: ["Properties and reactivity series", "Extraction of metals", "Corrosion and its prevention"] },
      { unit: "Chemistry of the environment", topics: ["Water", "Fertilisers", "Air quality and climate"] },
      { unit: "Organic chemistry", topics: ["Formulae and naming", "Fuels and fractional distillation", "Alkanes", "Alkenes", "Alcohols", "Carboxylic acids", "Polymers"] },
      { unit: "Experimental techniques", topics: ["Measurement and separation", "Identification of ions and gases", "Chromatography"] },
    ],
  },
  {
    curriculum: "IGCSE",
    subjectName: "Biology",
    aliases: ["IGCSE Biology"],
    units: [
      { unit: "Characteristics and classification", topics: ["Characteristics of living organisms", "Concept and use of a classification system", "Features of organisms", "Dichotomous keys"] },
      { unit: "Organisation of the organism", topics: ["Cell structure and organisation", "Size of specimens"] },
      { unit: "Movement into and out of cells", topics: ["Diffusion", "Osmosis", "Active transport"] },
      { unit: "Biological molecules", topics: ["Carbohydrates, proteins and fats", "Food tests", "Enzymes"] },
      { unit: "Plant nutrition and transport", topics: ["Photosynthesis", "Leaf structure", "Transport in plants", "Transpiration", "Translocation"] },
      { unit: "Human nutrition and transport", topics: ["Diet", "Digestive system", "Chemical digestion", "Absorption", "The circulatory system", "The heart", "Blood"] },
      { unit: "Respiration and gas exchange", topics: ["Gas exchange in humans", "Aerobic respiration", "Anaerobic respiration"] },
      { unit: "Coordination and response", topics: ["The nervous system", "Sense organs", "Hormones", "Homeostasis", "Tropic responses"] },
      { unit: "Reproduction and inheritance", topics: ["Asexual and sexual reproduction", "Reproduction in plants", "Reproduction in humans", "Sexually transmitted infections", "Chromosomes, genes and proteins", "Mitosis and meiosis", "Monohybrid inheritance", "Variation and selection"] },
      { unit: "Organisms and environment", topics: ["Energy flow and food chains", "Nutrient cycles", "Populations", "Biotechnology and genetic modification", "Human influences on ecosystems", "Conservation"] },
    ],
  },
  {
    curriculum: "IGCSE",
    subjectName: "English",
    aliases: ["IGCSE English", "English Language", "English (First Language)", "First Language English"],
    units: [
      { unit: "Reading", topics: ["Reading for explicit and implicit meaning", "Summary writing", "Analysing writers' use of language", "Comparing texts", "Extended response to reading"] },
      { unit: "Writing", topics: ["Descriptive writing", "Narrative writing", "Discursive and argumentative writing", "Directed writing: letters, articles, speeches", "Accuracy, range and structure"] },
      { unit: "Speaking and listening", topics: ["Individual task", "Discussion task"] },
      { unit: "Exam technique", topics: ["Timing and planning", "Reading the question", "Checking and editing"] },
    ],
  },
  {
    curriculum: "IGCSE",
    subjectName: "Economics",
    aliases: ["IGCSE Economics"],
    units: [
      { unit: "The basic economic problem", topics: ["Scarcity, choice and opportunity cost", "Factors of production", "Production possibility curves"] },
      { unit: "The allocation of resources", topics: ["Demand and supply", "Price elasticity", "Market equilibrium", "Market failure", "Mixed economic systems"] },
      { unit: "Microeconomic decision makers", topics: ["Money and banking", "Households", "Workers", "Trade unions", "Firms", "Firms and production", "Firms' costs, revenue and objectives", "Market structure"] },
      { unit: "Government and the macroeconomy", topics: ["The role of government", "Macroeconomic aims", "Fiscal policy", "Monetary policy", "Supply-side policy", "Economic growth", "Employment and unemployment", "Inflation and deflation"] },
      { unit: "Economic development", topics: ["Living standards", "Poverty", "Population", "Differences in development"] },
      { unit: "International trade and globalisation", topics: ["Specialisation and free trade", "Globalisation and multinationals", "Exchange rates", "Current account of the balance of payments"] },
    ],
  },
  {
    curriculum: "IGCSE",
    subjectName: "Business Studies",
    aliases: ["IGCSE Business Studies", "Business"],
    units: [
      { unit: "Understanding business activity", topics: ["Business activity", "Classification of businesses", "Enterprise and business growth", "Types of business organisation"] },
      { unit: "People in business", topics: ["Motivating employees", "Organisation and management", "Recruitment, selection and training", "Internal and external communication"] },
      { unit: "Marketing", topics: ["Marketing, competition and the customer", "Market research", "Product", "Price", "Place", "Promotion", "Marketing strategy"] },
      { unit: "Operations management", topics: ["Production of goods and services", "Costs, scale of production and break-even", "Achieving quality production", "Location decisions"] },
      { unit: "Financial information and decisions", topics: ["Business finance: needs and sources", "Cash-flow forecasting and working capital", "Income statements", "Statement of financial position", "Analysis of accounts"] },
      { unit: "External influences", topics: ["Economic issues", "Environmental and ethical issues", "Business and the international economy"] },
    ],
  },
];

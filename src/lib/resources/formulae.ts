/**
 * The formula booklets behind the Formulae window, written by IBGram.
 *
 * MYP: standard results for MYP 4–5 Extended mathematics.
 * DP: one booklet per course (AA, AI), in the order of the course's five
 * topics, the way the real exam hands one over on every paper. Each DP line
 * says which course has it and at which level: an HL line is marked HL in the
 * window. The wording, grouping and order are IBGram's own; the results are
 * standard mathematics.
 */
import type { DpCourse } from "./programme";

export type FormulaLine = { name: string; tex: string; hl?: boolean };
export type FormulaSection = { title: string; lines: FormulaLine[] };

type Level = "SL" | "HL";
/** A DP line: in AA and/or AI, at SL or HL in each. Absent from a course = not in its booklet. */
type DpLine = { name: string; tex: string; aa?: Level; ai?: Level };
const r = String.raw;

const MYP: FormulaSection[] = [
  {
    title: "Number",
    lines: [
      { name: "Percentage change", tex: "\\dfrac{\\text{new} - \\text{original}}{\\text{original}} \\times 100\\%" },
      { name: "Compound interest", tex: "A = P\\left(1 + \\dfrac{r}{100}\\right)^{n}" },
      { name: "Depreciation", tex: "A = P\\left(1 - \\dfrac{r}{100}\\right)^{n}" },
      { name: "Standard form", tex: "a \\times 10^{k},\\quad 1 \\le a < 10,\\ k \\in \\mathbb{Z}" },
    ],
  },
  {
    title: "Algebra",
    lines: [
      { name: "Quadratic formula, for ax² + bx + c = 0", tex: "x = \\dfrac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" },
      { name: "Discriminant", tex: "\\Delta = b^2 - 4ac" },
      { name: "Difference of two squares", tex: "a^2 - b^2 = (a + b)(a - b)" },
      { name: "Laws of indices", tex: "a^m a^n = a^{m+n},\\quad \\dfrac{a^m}{a^n} = a^{m-n},\\quad (a^m)^n = a^{mn}" },
      { name: "Fractional and negative indices", tex: "a^{-n} = \\dfrac{1}{a^n},\\quad a^{\\frac{m}{n}} = \\sqrt[n]{a^m},\\quad a^0 = 1" },
      { name: "Logarithms", tex: "a^x = b \\iff x = \\log_a b" },
      { name: "Laws of logarithms", tex: "\\log_a xy = \\log_a x + \\log_a y,\\quad \\log_a \\dfrac{x}{y} = \\log_a x - \\log_a y,\\quad \\log_a x^n = n\\log_a x" },
      { name: "Change of base", tex: "\\log_a b = \\dfrac{\\log b}{\\log a}" },
      { name: "Arithmetic sequence", tex: "u_n = u_1 + (n - 1)d,\\quad S_n = \\dfrac{n}{2}\\big(2u_1 + (n - 1)d\\big)" },
      { name: "Geometric sequence", tex: "u_n = u_1 r^{\\,n-1},\\quad S_n = \\dfrac{u_1(1 - r^n)}{1 - r},\\ r \\ne 1" },
    ],
  },
  {
    title: "Coordinate geometry",
    lines: [
      { name: "Gradient", tex: "m = \\dfrac{y_2 - y_1}{x_2 - x_1}" },
      { name: "Straight line", tex: "y = mx + c,\\quad y - y_1 = m(x - x_1)" },
      { name: "Distance", tex: "d = \\sqrt{(x_2 - x_1)^2 + (y_2 - y_1)^2}" },
      { name: "Midpoint", tex: "\\left(\\dfrac{x_1 + x_2}{2},\\ \\dfrac{y_1 + y_2}{2}\\right)" },
      { name: "Perpendicular lines", tex: "m_1 m_2 = -1" },
      { name: "Magnitude of a vector", tex: "\\left|\\begin{pmatrix} x \\\\ y \\end{pmatrix}\\right| = \\sqrt{x^2 + y^2}" },
    ],
  },
  {
    title: "Trigonometry",
    lines: [
      { name: "Pythagoras", tex: "a^2 + b^2 = c^2" },
      { name: "Right-angled triangle", tex: "\\sin\\theta = \\dfrac{\\text{opp}}{\\text{hyp}},\\ \\cos\\theta = \\dfrac{\\text{adj}}{\\text{hyp}},\\ \\tan\\theta = \\dfrac{\\text{opp}}{\\text{adj}}" },
      { name: "Sine rule", tex: "\\dfrac{a}{\\sin A} = \\dfrac{b}{\\sin B} = \\dfrac{c}{\\sin C}" },
      { name: "Cosine rule", tex: "a^2 = b^2 + c^2 - 2bc\\cos A,\\quad \\cos A = \\dfrac{b^2 + c^2 - a^2}{2bc}" },
      { name: "Area of a triangle", tex: "A = \\tfrac{1}{2}ab\\sin C" },
    ],
  },
  {
    title: "Mensuration",
    lines: [
      { name: "Triangle", tex: "A = \\tfrac{1}{2}bh" },
      { name: "Trapezium", tex: "A = \\tfrac{1}{2}(a + b)h" },
      { name: "Circle", tex: "A = \\pi r^2,\\quad C = 2\\pi r" },
      { name: "Arc and sector", tex: "\\ell = \\dfrac{\\theta}{360}\\times 2\\pi r,\\quad A = \\dfrac{\\theta}{360}\\times \\pi r^2" },
      { name: "Prism and cylinder", tex: "V = Ah,\\quad V_{\\text{cylinder}} = \\pi r^2 h" },
      { name: "Pyramid and cone", tex: "V = \\tfrac{1}{3}Ah,\\quad V_{\\text{cone}} = \\tfrac{1}{3}\\pi r^2 h" },
      { name: "Sphere", tex: "V = \\tfrac{4}{3}\\pi r^3,\\quad S = 4\\pi r^2" },
      { name: "Curved surfaces", tex: "S_{\\text{cylinder}} = 2\\pi r h,\\quad S_{\\text{cone}} = \\pi r \\ell" },
    ],
  },
  {
    title: "Statistics and probability",
    lines: [
      { name: "Mean", tex: "\\bar{x} = \\dfrac{\\sum x}{n} = \\dfrac{\\sum fx}{\\sum f}" },
      { name: "Interquartile range", tex: "\\text{IQR} = Q_3 - Q_1" },
      { name: "Outlier rule", tex: "x < Q_1 - 1.5\\,\\text{IQR}\\ \\text{ or }\\ x > Q_3 + 1.5\\,\\text{IQR}" },
      { name: "Complement", tex: "P(A') = 1 - P(A)" },
      { name: "Either event", tex: "P(A \\cup B) = P(A) + P(B) - P(A \\cap B)" },
      { name: "Independent events", tex: "P(A \\cap B) = P(A)\\,P(B)" },
      { name: "Conditional probability", tex: "P(A \\mid B) = \\dfrac{P(A \\cap B)}{P(B)}" },
    ],
  },
];

const DP: { title: string; lines: DpLine[] }[] = [
  {
    title: "Prior learning",
    lines: [
      { name: "Area: parallelogram, triangle, trapezium", tex: r`A = bh,\quad A = \tfrac{1}{2}bh,\quad A = \tfrac{1}{2}(a + b)h`, aa: "SL", ai: "SL" },
      { name: "Circle", tex: r`A = \pi r^2,\quad C = 2\pi r`, aa: "SL", ai: "SL" },
      { name: "Prism, cuboid and cylinder", tex: r`V = Ah,\quad V = lwh,\quad V = \pi r^2 h,\quad S_{\text{curved}} = 2\pi r h`, aa: "SL", ai: "SL" },
      { name: "Distance between two points", tex: r`d = \sqrt{(x_1 - x_2)^2 + (y_1 - y_2)^2}`, aa: "SL", ai: "SL" },
      { name: "Midpoint of a line segment", tex: r`\left(\dfrac{x_1 + x_2}{2},\ \dfrac{y_1 + y_2}{2}\right)`, aa: "SL", ai: "SL" },
    ],
  },
  {
    title: "Number and algebra",
    lines: [
      { name: "Arithmetic sequence: nth term", tex: r`u_n = u_1 + (n - 1)d`, aa: "SL", ai: "SL" },
      { name: "Arithmetic series", tex: r`S_n = \dfrac{n}{2}\big(2u_1 + (n - 1)d\big) = \dfrac{n}{2}(u_1 + u_n)`, aa: "SL", ai: "SL" },
      { name: "Geometric sequence: nth term", tex: r`u_n = u_1 r^{\,n - 1}`, aa: "SL", ai: "SL" },
      { name: "Geometric series", tex: r`S_n = \dfrac{u_1(r^n - 1)}{r - 1} = \dfrac{u_1(1 - r^n)}{1 - r},\quad r \ne 1`, aa: "SL", ai: "SL" },
      { name: "Sum to infinity of a geometric series", tex: r`S_\infty = \dfrac{u_1}{1 - r},\quad |r| < 1`, aa: "SL", ai: "HL" },
      { name: "Compound interest", tex: r`FV = PV \times \left(1 + \dfrac{r}{100k}\right)^{kn}`, aa: "SL", ai: "SL" },
      { name: "Exponent and logarithm", tex: r`a^x = b \iff x = \log_a b,\quad a > 0,\ b > 0,\ a \ne 1`, aa: "SL", ai: "SL" },
      { name: "Laws of logarithms", tex: r`\log_a xy = \log_a x + \log_a y,\quad \log_a \dfrac{x}{y} = \log_a x - \log_a y,\quad \log_a x^m = m\log_a x,\quad a, x, y > 0,\ a \ne 1`, aa: "SL", ai: "HL" },
      { name: "Change of base", tex: r`\log_b a = \dfrac{\log_c a}{\log_c b}`, aa: "SL" },
      { name: "Percentage error", tex: r`\varepsilon = \left|\dfrac{v_A - v_E}{v_E}\right| \times 100\%,\quad v_A \text{ approximate},\ v_E \text{ exact}`, ai: "SL" },
      { name: "Binomial coefficient", tex: r`{}^{n}C_r = \binom{n}{r} = \dfrac{n!}{r!\,(n - r)!}`, aa: "SL" },
      { name: "Binomial theorem", tex: r`(a + b)^n = a^n + \binom{n}{1}a^{n-1}b + \cdots + \binom{n}{r}a^{n-r}b^r + \cdots + b^n,\quad n \in \mathbb{N}`, aa: "SL" },
      { name: "Permutations", tex: r`{}^{n}P_r = \dfrac{n!}{(n - r)!}`, aa: "HL" },
      { name: "Binomial series, any rational n", tex: r`(1 + x)^n = 1 + nx + \dfrac{n(n - 1)}{2!}x^2 + \cdots,\quad |x| < 1`, aa: "HL" },
      { name: "Complex numbers", tex: r`z = a + bi`, aa: "HL", ai: "HL" },
      { name: "Modulus-argument and Euler forms", tex: r`z = r(\cos\theta + i\sin\theta) = r\operatorname{cis}\theta = re^{i\theta}`, aa: "HL", ai: "HL" },
      { name: "De Moivre's theorem", tex: r`\big[r(\cos\theta + i\sin\theta)\big]^n = r^n(\cos n\theta + i\sin n\theta) = r^n e^{in\theta}`, aa: "HL" },
      { name: "Determinant of a 2 × 2 matrix", tex: r`A = \begin{pmatrix} a & b \\ c & d \end{pmatrix} \Rightarrow \det A = |A| = ad - bc`, ai: "HL" },
      { name: "Inverse of a 2 × 2 matrix", tex: r`A^{-1} = \dfrac{1}{\det A}\begin{pmatrix} d & -b \\ -c & a \end{pmatrix},\quad ad \ne bc`, ai: "HL" },
      { name: "Powers by diagonalisation", tex: r`M^n = PD^nP^{-1},\quad P \text{: eigenvectors as columns},\ D \text{: eigenvalues on the diagonal}`, ai: "HL" },
    ],
  },
  {
    title: "Functions",
    lines: [
      { name: "Equations of a straight line", tex: r`y = mx + c,\quad ax + by + d = 0,\quad y - y_1 = m(x - x_1)`, aa: "SL", ai: "SL" },
      { name: "Gradient of a line", tex: r`m = \dfrac{y_2 - y_1}{x_2 - x_1}`, aa: "SL", ai: "SL" },
      { name: "Axis of symmetry of y = ax² + bx + c", tex: r`x = -\dfrac{b}{2a}`, aa: "SL", ai: "SL" },
      { name: "Quadratic formula", tex: r`ax^2 + bx + c = 0 \Rightarrow x = \dfrac{-b \pm \sqrt{b^2 - 4ac}}{2a},\quad a \ne 0`, aa: "SL", ai: "HL" },
      { name: "Discriminant", tex: r`\Delta = b^2 - 4ac`, aa: "SL", ai: "HL" },
      { name: "Exponential and logarithmic functions", tex: r`a^x = e^{x\ln a},\quad \log_a a^x = x = a^{\log_a x},\quad a, x > 0,\ a \ne 1`, aa: "SL" },
      { name: "Logistic function", tex: r`f(x) = \dfrac{L}{1 + Ce^{-kx}},\quad L, k, C > 0`, ai: "HL" },
      { name: "Sum and product of the roots of a polynomial", tex: r`\textstyle\sum_{i=0}^{n} a_i x^i = 0:\quad \text{sum} = \dfrac{-a_{n-1}}{a_n},\quad \text{product} = \dfrac{(-1)^n a_0}{a_n}`, aa: "HL" },
    ],
  },
  {
    title: "Geometry and trigonometry",
    lines: [
      { name: "Distance between two points in 3D", tex: r`d = \sqrt{(x_1 - x_2)^2 + (y_1 - y_2)^2 + (z_1 - z_2)^2}`, aa: "SL", ai: "SL" },
      { name: "Midpoint in 3D", tex: r`\left(\dfrac{x_1 + x_2}{2},\ \dfrac{y_1 + y_2}{2},\ \dfrac{z_1 + z_2}{2}\right)`, aa: "SL", ai: "SL" },
      { name: "Volume of a right pyramid", tex: r`V = \tfrac{1}{3}Ah`, aa: "SL", ai: "SL" },
      { name: "Right cone", tex: r`V = \tfrac{1}{3}\pi r^2 h,\quad S_{\text{curved}} = \pi r l`, aa: "SL", ai: "SL" },
      { name: "Sphere", tex: r`V = \tfrac{4}{3}\pi r^3,\quad S = 4\pi r^2`, aa: "SL", ai: "SL" },
      { name: "Sine rule", tex: r`\dfrac{a}{\sin A} = \dfrac{b}{\sin B} = \dfrac{c}{\sin C}`, aa: "SL", ai: "SL" },
      { name: "Cosine rule", tex: r`c^2 = a^2 + b^2 - 2ab\cos C,\quad \cos C = \dfrac{a^2 + b^2 - c^2}{2ab}`, aa: "SL", ai: "SL" },
      { name: "Area of a triangle", tex: r`A = \tfrac{1}{2}ab\sin C`, aa: "SL", ai: "SL" },
      { name: "Arc and sector, θ in degrees", tex: r`l = \dfrac{\theta}{360} \times 2\pi r,\quad A = \dfrac{\theta}{360} \times \pi r^2`, ai: "SL" },
      { name: "Arc and sector, θ in radians", tex: r`l = r\theta,\quad A = \tfrac{1}{2}r^2\theta`, aa: "SL", ai: "HL" },
      { name: "Identities", tex: r`\cos^2\theta + \sin^2\theta = 1,\quad \tan\theta = \dfrac{\sin\theta}{\cos\theta}`, aa: "SL", ai: "HL" },
      { name: "Double angle", tex: r`\sin 2\theta = 2\sin\theta\cos\theta,\quad \cos 2\theta = \cos^2\theta - \sin^2\theta = 2\cos^2\theta - 1 = 1 - 2\sin^2\theta`, aa: "SL" },
      { name: "Reciprocal ratios", tex: r`\sec\theta = \dfrac{1}{\cos\theta},\quad \operatorname{cosec}\theta = \dfrac{1}{\sin\theta}`, aa: "HL" },
      { name: "Pythagorean identities", tex: r`1 + \tan^2\theta = \sec^2\theta,\quad 1 + \cot^2\theta = \operatorname{cosec}^2\theta`, aa: "HL" },
      { name: "Compound angles", tex: r`\sin(A \pm B) = \sin A\cos B \pm \cos A\sin B,\quad \cos(A \pm B) = \cos A\cos B \mp \sin A\sin B`, aa: "HL" },
      { name: "Tangent of a compound angle", tex: r`\tan(A \pm B) = \dfrac{\tan A \pm \tan B}{1 \mp \tan A\tan B}`, aa: "HL" },
      { name: "Double angle for tangent", tex: r`\tan 2\theta = \dfrac{2\tan\theta}{1 - \tan^2\theta}`, aa: "HL" },
      { name: "Magnitude of a vector", tex: r`|\boldsymbol{v}| = \sqrt{v_1^2 + v_2^2 + v_3^2}`, aa: "HL", ai: "HL" },
      { name: "Scalar product", tex: r`\boldsymbol{v}\cdot\boldsymbol{w} = v_1w_1 + v_2w_2 + v_3w_3 = |\boldsymbol{v}||\boldsymbol{w}|\cos\theta`, aa: "HL", ai: "HL" },
      { name: "Angle between two vectors", tex: r`\cos\theta = \dfrac{v_1w_1 + v_2w_2 + v_3w_3}{|\boldsymbol{v}||\boldsymbol{w}|}`, aa: "HL", ai: "HL" },
      { name: "Vector equation of a line", tex: r`\boldsymbol{r} = \boldsymbol{a} + \lambda\boldsymbol{b}`, aa: "HL", ai: "HL" },
      { name: "Parametric form of a line", tex: r`x = x_0 + \lambda l,\quad y = y_0 + \lambda m,\quad z = z_0 + \lambda n`, aa: "HL", ai: "HL" },
      { name: "Cartesian equations of a line", tex: r`\dfrac{x - x_0}{l} = \dfrac{y - y_0}{m} = \dfrac{z - z_0}{n}`, aa: "HL" },
      { name: "Vector product", tex: r`\boldsymbol{v}\times\boldsymbol{w} = \begin{pmatrix} v_2w_3 - v_3w_2 \\ v_3w_1 - v_1w_3 \\ v_1w_2 - v_2w_1 \end{pmatrix},\quad |\boldsymbol{v}\times\boldsymbol{w}| = |\boldsymbol{v}||\boldsymbol{w}|\sin\theta`, aa: "HL", ai: "HL" },
      { name: "Area of a parallelogram", tex: r`A = |\boldsymbol{v}\times\boldsymbol{w}|`, aa: "HL", ai: "HL" },
      { name: "Equations of a plane", tex: r`\boldsymbol{r} = \boldsymbol{a} + \lambda\boldsymbol{b} + \mu\boldsymbol{c},\quad \boldsymbol{r}\cdot\boldsymbol{n} = \boldsymbol{a}\cdot\boldsymbol{n},\quad ax + by + cz = d`, aa: "HL" },
      { name: "Reflection in y = (tan θ)x", tex: r`\begin{pmatrix} \cos 2\theta & \sin 2\theta \\ \sin 2\theta & -\cos 2\theta \end{pmatrix}`, ai: "HL" },
      { name: "Stretch by scale factor k", tex: r`\begin{pmatrix} k & 0 \\ 0 & 1 \end{pmatrix} \ \text{(parallel to the x-axis)},\quad \begin{pmatrix} 1 & 0 \\ 0 & k \end{pmatrix} \ \text{(parallel to the y-axis)}`, ai: "HL" },
      { name: "Enlargement by scale factor k, centre O", tex: r`\begin{pmatrix} k & 0 \\ 0 & k \end{pmatrix}`, ai: "HL" },
      { name: "Rotation by θ anticlockwise about O", tex: r`\begin{pmatrix} \cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{pmatrix},\quad \theta > 0`, ai: "HL" },
      { name: "Rotation by θ clockwise about O", tex: r`\begin{pmatrix} \cos\theta & \sin\theta \\ -\sin\theta & \cos\theta \end{pmatrix},\quad \theta > 0`, ai: "HL" },
    ],
  },
  {
    title: "Statistics and probability",
    lines: [
      { name: "Interquartile range", tex: r`\text{IQR} = Q_3 - Q_1`, aa: "SL", ai: "SL" },
      { name: "Mean of a set of data", tex: r`\bar{x} = \dfrac{\sum_{i=1}^{k} f_i x_i}{n},\quad n = \sum_{i=1}^{k} f_i`, aa: "SL", ai: "SL" },
      { name: "Probability of an event", tex: r`P(A) = \dfrac{n(A)}{n(U)}`, aa: "SL", ai: "SL" },
      { name: "Complementary events", tex: r`P(A) + P(A') = 1`, aa: "SL", ai: "SL" },
      { name: "Combined events", tex: r`P(A \cup B) = P(A) + P(B) - P(A \cap B)`, aa: "SL", ai: "SL" },
      { name: "Mutually exclusive events", tex: r`P(A \cup B) = P(A) + P(B)`, aa: "SL", ai: "SL" },
      { name: "Conditional probability", tex: r`P(A \mid B) = \dfrac{P(A \cap B)}{P(B)}`, aa: "SL", ai: "SL" },
      { name: "Independent events", tex: r`P(A \cap B) = P(A)\,P(B)`, aa: "SL", ai: "SL" },
      { name: "Expected value of a discrete random variable", tex: r`E(X) = \sum x\,P(X = x)`, aa: "SL", ai: "SL" },
      { name: "Binomial distribution", tex: r`X \sim B(n, p):\quad E(X) = np,\quad \operatorname{Var}(X) = np(1 - p)`, aa: "SL", ai: "SL" },
      { name: "Standardised normal variable", tex: r`z = \dfrac{x - \mu}{\sigma}`, aa: "SL" },
      { name: "Bayes' theorem", tex: r`P(B \mid A) = \dfrac{P(B)P(A \mid B)}{P(B)P(A \mid B) + P(B')P(A \mid B')}`, aa: "HL" },
      { name: "Bayes' theorem, several outcomes", tex: r`P(B_i \mid A) = \dfrac{P(B_i)P(A \mid B_i)}{\sum_j P(B_j)P(A \mid B_j)}`, aa: "HL" },
      { name: "Population variance and standard deviation of data", tex: r`\sigma^2 = \dfrac{\sum_{i=1}^{k} f_i(x_i - \mu)^2}{n} = \dfrac{\sum_{i=1}^{k} f_i x_i^2}{n} - \mu^2,\quad \sigma = \sqrt{\dfrac{\sum_{i=1}^{k} f_i(x_i - \mu)^2}{n}}`, aa: "HL" },
      { name: "Variance", tex: r`\operatorname{Var}(X) = E\big[(X - \mu)^2\big] = E(X^2) - \big[E(X)\big]^2`, aa: "HL" },
      { name: "Variance of a discrete random variable", tex: r`\operatorname{Var}(X) = \sum (x - \mu)^2 P(X = x) = \sum x^2 P(X = x) - \mu^2`, aa: "HL" },
      { name: "Continuous random variable", tex: r`E(X) = \mu = \int x f(x)\,dx,\quad \operatorname{Var}(X) = \int (x - \mu)^2 f(x)\,dx = \int x^2 f(x)\,dx - \mu^2`, aa: "HL" },
      { name: "Linear transformation of a random variable", tex: r`E(aX + b) = aE(X) + b,\quad \operatorname{Var}(aX + b) = a^2\operatorname{Var}(X)`, aa: "HL", ai: "HL" },
      { name: "Linear combination of independent random variables", tex: r`E\Big(\sum a_iX_i\Big) = \sum a_iE(X_i),\quad \operatorname{Var}\Big(\sum a_iX_i\Big) = \sum a_i^2\operatorname{Var}(X_i)`, ai: "HL" },
      { name: "Unbiased estimate of the population variance", tex: r`s_{n-1}^2 = \dfrac{n}{n - 1}\,s_n^2`, ai: "HL" },
      { name: "Poisson distribution", tex: r`X \sim \text{Po}(m):\quad E(X) = m,\quad \operatorname{Var}(X) = m`, ai: "HL" },
      { name: "Transition matrices", tex: r`T^n\boldsymbol{s}_0 = \boldsymbol{s}_n,\quad \boldsymbol{s}_0 \text{ the initial state}`, ai: "HL" },
    ],
  },
  {
    title: "Calculus",
    lines: [
      { name: "Derivative of xⁿ", tex: r`f(x) = x^n \Rightarrow f'(x) = nx^{n-1}`, aa: "SL", ai: "SL" },
      { name: "Integral of xⁿ", tex: r`\int x^n\,dx = \dfrac{x^{n+1}}{n + 1} + C,\quad n \ne -1`, aa: "SL", ai: "SL" },
      { name: "Area between a curve and the x-axis", tex: r`A = \int_a^b |y|\,dx`, aa: "SL", ai: "SL" },
      { name: "Trapezoidal rule", tex: r`\int_a^b y\,dx \approx \dfrac{h}{2}\big[(y_0 + y_n) + 2(y_1 + y_2 + \cdots + y_{n-1})\big],\quad h = \dfrac{b - a}{n}`, ai: "SL" },
      { name: "Derivative from first principles", tex: r`f'(x) = \lim_{h \to 0} \dfrac{f(x + h) - f(x)}{h}`, aa: "HL" },
      { name: "Standard derivatives", tex: r`\dfrac{d}{dx}\sin x = \cos x,\quad \dfrac{d}{dx}\cos x = -\sin x,\quad \dfrac{d}{dx}e^x = e^x,\quad \dfrac{d}{dx}\ln x = \dfrac{1}{x}`, aa: "SL", ai: "HL" },
      { name: "Chain rule", tex: r`y = g(u),\ u = f(x) \Rightarrow \dfrac{dy}{dx} = \dfrac{dy}{du} \times \dfrac{du}{dx}`, aa: "SL", ai: "HL" },
      { name: "Product rule", tex: r`y = uv \Rightarrow \dfrac{dy}{dx} = u\dfrac{dv}{dx} + v\dfrac{du}{dx}`, aa: "SL", ai: "HL" },
      { name: "Quotient rule", tex: r`y = \dfrac{u}{v} \Rightarrow \dfrac{dy}{dx} = \dfrac{v\dfrac{du}{dx} - u\dfrac{dv}{dx}}{v^2}`, aa: "SL", ai: "HL" },
      { name: "Standard integrals", tex: r`\int \dfrac{1}{x}\,dx = \ln|x| + C,\quad \int \sin x\,dx = -\cos x + C,\quad \int \cos x\,dx = \sin x + C,\quad \int e^x\,dx = e^x + C`, aa: "SL", ai: "HL" },
      { name: "Kinematics", tex: r`a = \dfrac{dv}{dt} = \dfrac{d^2s}{dt^2},\quad \text{distance} = \int_{t_1}^{t_2} |v(t)|\,dt,\quad \text{displacement} = \int_{t_1}^{t_2} v(t)\,dt`, aa: "SL", ai: "HL" },
      { name: "Acceleration in terms of displacement", tex: r`a = v\dfrac{dv}{ds}`, ai: "HL" },
      { name: "Derivative of tan x", tex: r`\dfrac{d}{dx}\tan x = \sec^2 x = \dfrac{1}{\cos^2 x}`, aa: "HL", ai: "HL" },
      { name: "Integral of 1/cos² x", tex: r`\int \dfrac{1}{\cos^2 x}\,dx = \tan x + C`, ai: "HL" },
      { name: "Further derivatives", tex: r`\dfrac{d}{dx}\sec x = \sec x\tan x,\quad \dfrac{d}{dx}\operatorname{cosec} x = -\operatorname{cosec} x\cot x,\quad \dfrac{d}{dx}\cot x = -\operatorname{cosec}^2 x`, aa: "HL" },
      { name: "Exponentials and logarithms, any base", tex: r`\dfrac{d}{dx}a^x = a^x\ln a,\quad \dfrac{d}{dx}\log_a x = \dfrac{1}{x\ln a},\quad \int a^x\,dx = \dfrac{a^x}{\ln a} + C`, aa: "HL" },
      { name: "Inverse trigonometric functions", tex: r`\dfrac{d}{dx}\arcsin x = \dfrac{1}{\sqrt{1 - x^2}},\quad \dfrac{d}{dx}\arccos x = -\dfrac{1}{\sqrt{1 - x^2}},\quad \dfrac{d}{dx}\arctan x = \dfrac{1}{1 + x^2}`, aa: "HL" },
      { name: "Integrals giving inverse trigonometric functions", tex: r`\int \dfrac{dx}{\sqrt{a^2 - x^2}} = \arcsin\dfrac{x}{a} + C,\ |x| < a,\quad \int \dfrac{dx}{a^2 + x^2} = \dfrac{1}{a}\arctan\dfrac{x}{a} + C`, aa: "HL" },
      { name: "Integration by parts", tex: r`\int u\dfrac{dv}{dx}\,dx = uv - \int v\dfrac{du}{dx}\,dx`, aa: "HL" },
      { name: "Area between a curve and the y-axis", tex: r`A = \int_c^d |x|\,dy`, aa: "HL", ai: "HL" },
      { name: "Volume of revolution", tex: r`V = \int_a^b \pi y^2\,dx \ \text{(about the x-axis)},\quad V = \int_c^d \pi x^2\,dy \ \text{(about the y-axis)}`, aa: "HL", ai: "HL" },
      { name: "Euler's method", tex: r`y_{n+1} = y_n + h \times f(x_n, y_n),\quad x_{n+1} = x_n + h`, aa: "HL", ai: "HL" },
      { name: "Euler's method for coupled systems", tex: r`x_{n+1} = x_n + h f_1(x_n, y_n, t_n),\quad y_{n+1} = y_n + h f_2(x_n, y_n, t_n),\quad t_{n+1} = t_n + h`, ai: "HL" },
      { name: "Integrating factor for y′ + P(x)y = Q(x)", tex: r`e^{\int P(x)\,dx}`, aa: "HL" },
      { name: "Maclaurin series", tex: r`f(x) = f(0) + x f'(0) + \dfrac{x^2}{2!} f''(0) + \cdots`, aa: "HL" },
      { name: "Maclaurin series to know", tex: r`e^x = 1 + x + \dfrac{x^2}{2!} + \cdots,\quad \ln(1 + x) = x - \dfrac{x^2}{2} + \dfrac{x^3}{3} - \cdots,\quad \sin x = x - \dfrac{x^3}{3!} + \dfrac{x^5}{5!} - \cdots`, aa: "HL" },
      { name: "More Maclaurin series", tex: r`\cos x = 1 - \dfrac{x^2}{2!} + \dfrac{x^4}{4!} - \cdots,\quad \arctan x = x - \dfrac{x^3}{3} + \dfrac{x^5}{5} - \cdots`, aa: "HL" },
      { name: "Solution of coupled linear differential equations", tex: r`\boldsymbol{x} = Ae^{\lambda_1 t}\boldsymbol{p}_1 + Be^{\lambda_2 t}\boldsymbol{p}_2,\quad \lambda_i \text{ eigenvalues},\ \boldsymbol{p}_i \text{ eigenvectors}`, ai: "HL" },
    ],
  },
];

/**
 * The booklet for a course: MYP when there is no DP course, else that DP
 * course's lines in topic order, each marked HL when the course has it at HL only.
 */
export function formulaeFor(course: DpCourse | null): FormulaSection[] {
  if (!course) return MYP;
  const key = course === "AI" ? "ai" : "aa";
  return DP.map((s) => ({
    title: s.title,
    lines: s.lines.filter((l) => l[key]).map((l) => ({ name: l.name, tex: l.tex, hl: l[key] === "HL" })),
  })).filter((s) => s.lines.length > 0);
}

/** Search a booklet by section title or formula name; HL finds the HL lines. */
export function findFormulae(sections: FormulaSection[], find: string): FormulaSection[] {
  const term = find.trim().toLowerCase();
  if (!term) return sections;
  return sections
    .map((s) => ({
      ...s,
      lines: s.title.toLowerCase().includes(term) ? s.lines : s.lines.filter((l) => l.name.toLowerCase().includes(term) || (term === "hl" && l.hl)),
    }))
    .filter((s) => s.lines.length);
}

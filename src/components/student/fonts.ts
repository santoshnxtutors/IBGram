import { Bricolage_Grotesque } from "next/font/google";

/**
 * The student surface's display face (docs/designstudent.md §4.2).
 *
 * Bricolage Grotesque, for the page title, the next-class time and the Shelf
 * numbers only — everything else is Plus Jakarta Sans. Declared here and
 * applied by `StudentShell`, so only pages inside the student shell download
 * it; the public site and the tutor surface pay nothing.
 *
 * Variable (one file covers every weight), with the optical-size axis so the
 * 44px hero time and the 19px section headings each get the cut drawn for
 * their size.
 */
export const studentDisplay = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-student-display",
  display: "swap",
  axes: ["opsz"],
});

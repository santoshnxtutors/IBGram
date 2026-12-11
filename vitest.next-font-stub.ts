// `next/font/google` is a build-time transform: under vitest the import has no
// functions behind it, so any test that renders the student shell (which loads
// its display face) would fail at collection. Each loader returns the shape
// next/font does, with nothing in it.
const font = () => ({ className: "", variable: "", style: { fontFamily: "" } });

export const Bricolage_Grotesque = font;

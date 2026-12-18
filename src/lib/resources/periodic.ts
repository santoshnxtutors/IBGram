/**
 * The periodic table for the on-screen tools: atomic number, symbol, name,
 * relative atomic mass (to one decimal place; the mass number of the longest-
 * lived isotope, in brackets, for elements with no stable one), and where it
 * sits in the 18-column table. Lanthanoids and actinoids sit in rows 9 and 10.
 */

export type Category =
  | "alkali"
  | "alkaline-earth"
  | "transition"
  | "post-transition"
  | "metalloid"
  | "nonmetal"
  | "halogen"
  | "noble-gas"
  | "lanthanoid"
  | "actinoid";

export type Element = { z: number; symbol: string; name: string; mass: string; group: number | null; period: number; row: number; col: number; category: Category };

// z, symbol, name, mass, category
const RAW: [number, string, string, string, Category][] = [
  [1, "H", "Hydrogen", "1.0", "nonmetal"],
  [2, "He", "Helium", "4.0", "noble-gas"],
  [3, "Li", "Lithium", "6.9", "alkali"],
  [4, "Be", "Beryllium", "9.0", "alkaline-earth"],
  [5, "B", "Boron", "10.8", "metalloid"],
  [6, "C", "Carbon", "12.0", "nonmetal"],
  [7, "N", "Nitrogen", "14.0", "nonmetal"],
  [8, "O", "Oxygen", "16.0", "nonmetal"],
  [9, "F", "Fluorine", "19.0", "halogen"],
  [10, "Ne", "Neon", "20.2", "noble-gas"],
  [11, "Na", "Sodium", "23.0", "alkali"],
  [12, "Mg", "Magnesium", "24.3", "alkaline-earth"],
  [13, "Al", "Aluminium", "27.0", "post-transition"],
  [14, "Si", "Silicon", "28.1", "metalloid"],
  [15, "P", "Phosphorus", "31.0", "nonmetal"],
  [16, "S", "Sulfur", "32.1", "nonmetal"],
  [17, "Cl", "Chlorine", "35.5", "halogen"],
  [18, "Ar", "Argon", "39.9", "noble-gas"],
  [19, "K", "Potassium", "39.1", "alkali"],
  [20, "Ca", "Calcium", "40.1", "alkaline-earth"],
  [21, "Sc", "Scandium", "45.0", "transition"],
  [22, "Ti", "Titanium", "47.9", "transition"],
  [23, "V", "Vanadium", "50.9", "transition"],
  [24, "Cr", "Chromium", "52.0", "transition"],
  [25, "Mn", "Manganese", "54.9", "transition"],
  [26, "Fe", "Iron", "55.8", "transition"],
  [27, "Co", "Cobalt", "58.9", "transition"],
  [28, "Ni", "Nickel", "58.7", "transition"],
  [29, "Cu", "Copper", "63.5", "transition"],
  [30, "Zn", "Zinc", "65.4", "transition"],
  [31, "Ga", "Gallium", "69.7", "post-transition"],
  [32, "Ge", "Germanium", "72.6", "metalloid"],
  [33, "As", "Arsenic", "74.9", "metalloid"],
  [34, "Se", "Selenium", "79.0", "nonmetal"],
  [35, "Br", "Bromine", "79.9", "halogen"],
  [36, "Kr", "Krypton", "83.8", "noble-gas"],
  [37, "Rb", "Rubidium", "85.5", "alkali"],
  [38, "Sr", "Strontium", "87.6", "alkaline-earth"],
  [39, "Y", "Yttrium", "88.9", "transition"],
  [40, "Zr", "Zirconium", "91.2", "transition"],
  [41, "Nb", "Niobium", "92.9", "transition"],
  [42, "Mo", "Molybdenum", "96.0", "transition"],
  [43, "Tc", "Technetium", "(98)", "transition"],
  [44, "Ru", "Ruthenium", "101.1", "transition"],
  [45, "Rh", "Rhodium", "102.9", "transition"],
  [46, "Pd", "Palladium", "106.4", "transition"],
  [47, "Ag", "Silver", "107.9", "transition"],
  [48, "Cd", "Cadmium", "112.4", "transition"],
  [49, "In", "Indium", "114.8", "post-transition"],
  [50, "Sn", "Tin", "118.7", "post-transition"],
  [51, "Sb", "Antimony", "121.8", "metalloid"],
  [52, "Te", "Tellurium", "127.6", "metalloid"],
  [53, "I", "Iodine", "126.9", "halogen"],
  [54, "Xe", "Xenon", "131.3", "noble-gas"],
  [55, "Cs", "Caesium", "132.9", "alkali"],
  [56, "Ba", "Barium", "137.3", "alkaline-earth"],
  [57, "La", "Lanthanum", "138.9", "lanthanoid"],
  [58, "Ce", "Cerium", "140.1", "lanthanoid"],
  [59, "Pr", "Praseodymium", "140.9", "lanthanoid"],
  [60, "Nd", "Neodymium", "144.2", "lanthanoid"],
  [61, "Pm", "Promethium", "(145)", "lanthanoid"],
  [62, "Sm", "Samarium", "150.4", "lanthanoid"],
  [63, "Eu", "Europium", "152.0", "lanthanoid"],
  [64, "Gd", "Gadolinium", "157.3", "lanthanoid"],
  [65, "Tb", "Terbium", "158.9", "lanthanoid"],
  [66, "Dy", "Dysprosium", "162.5", "lanthanoid"],
  [67, "Ho", "Holmium", "164.9", "lanthanoid"],
  [68, "Er", "Erbium", "167.3", "lanthanoid"],
  [69, "Tm", "Thulium", "168.9", "lanthanoid"],
  [70, "Yb", "Ytterbium", "173.0", "lanthanoid"],
  [71, "Lu", "Lutetium", "175.0", "lanthanoid"],
  [72, "Hf", "Hafnium", "178.5", "transition"],
  [73, "Ta", "Tantalum", "180.9", "transition"],
  [74, "W", "Tungsten", "183.8", "transition"],
  [75, "Re", "Rhenium", "186.2", "transition"],
  [76, "Os", "Osmium", "190.2", "transition"],
  [77, "Ir", "Iridium", "192.2", "transition"],
  [78, "Pt", "Platinum", "195.1", "transition"],
  [79, "Au", "Gold", "197.0", "transition"],
  [80, "Hg", "Mercury", "200.6", "transition"],
  [81, "Tl", "Thallium", "204.4", "post-transition"],
  [82, "Pb", "Lead", "207.2", "post-transition"],
  [83, "Bi", "Bismuth", "209.0", "post-transition"],
  [84, "Po", "Polonium", "(209)", "post-transition"],
  [85, "At", "Astatine", "(210)", "halogen"],
  [86, "Rn", "Radon", "(222)", "noble-gas"],
  [87, "Fr", "Francium", "(223)", "alkali"],
  [88, "Ra", "Radium", "(226)", "alkaline-earth"],
  [89, "Ac", "Actinium", "(227)", "actinoid"],
  [90, "Th", "Thorium", "232.0", "actinoid"],
  [91, "Pa", "Protactinium", "231.0", "actinoid"],
  [92, "U", "Uranium", "238.0", "actinoid"],
  [93, "Np", "Neptunium", "(237)", "actinoid"],
  [94, "Pu", "Plutonium", "(244)", "actinoid"],
  [95, "Am", "Americium", "(243)", "actinoid"],
  [96, "Cm", "Curium", "(247)", "actinoid"],
  [97, "Bk", "Berkelium", "(247)", "actinoid"],
  [98, "Cf", "Californium", "(251)", "actinoid"],
  [99, "Es", "Einsteinium", "(252)", "actinoid"],
  [100, "Fm", "Fermium", "(257)", "actinoid"],
  [101, "Md", "Mendelevium", "(258)", "actinoid"],
  [102, "No", "Nobelium", "(259)", "actinoid"],
  [103, "Lr", "Lawrencium", "(262)", "actinoid"],
  [104, "Rf", "Rutherfordium", "(267)", "transition"],
  [105, "Db", "Dubnium", "(268)", "transition"],
  [106, "Sg", "Seaborgium", "(269)", "transition"],
  [107, "Bh", "Bohrium", "(270)", "transition"],
  [108, "Hs", "Hassium", "(269)", "transition"],
  [109, "Mt", "Meitnerium", "(278)", "transition"],
  [110, "Ds", "Darmstadtium", "(281)", "transition"],
  [111, "Rg", "Roentgenium", "(282)", "transition"],
  [112, "Cn", "Copernicium", "(285)", "transition"],
  [113, "Nh", "Nihonium", "(286)", "post-transition"],
  [114, "Fl", "Flerovium", "(289)", "post-transition"],
  [115, "Mc", "Moscovium", "(290)", "post-transition"],
  [116, "Lv", "Livermorium", "(293)", "post-transition"],
  [117, "Ts", "Tennessine", "(294)", "halogen"],
  [118, "Og", "Oganesson", "(294)", "noble-gas"],
];

/** Period and column of an element in the 18-column table, with the f-block lifted out into rows 9–10. */
function place(z: number): { period: number; group: number | null; row: number; col: number } {
  const starts = [1, 3, 11, 19, 37, 55, 87];
  let period = 1;
  for (let i = 0; i < starts.length; i++) if (z >= starts[i]) period = i + 1;
  if (z === 1) return { period, group: 1, row: 1, col: 1 };
  if (z === 2) return { period, group: 18, row: 1, col: 18 };
  const offset = z - starts[period - 1];
  if (period <= 3) {
    const group = offset < 2 ? offset + 1 : offset + 11;
    return { period, group, row: period, col: group };
  }
  if (period <= 5) {
    const group = offset + 1;
    return { period, group, row: period, col: group };
  }
  // Periods 6 and 7: s-block, then the 15 f-block elements (La–Lu, Ac–Lr), then groups 4–18.
  if (offset < 2) return { period, group: offset + 1, row: period, col: offset + 1 };
  if (offset < 17) return { period, group: null, row: period + 3, col: offset + 1 };
  const group = offset - 13;
  return { period, group, row: period, col: group };
}

export const ELEMENTS: Element[] = RAW.map(([z, symbol, name, mass, category]) => ({ z, symbol, name, mass, category, ...place(z) }));

export const CATEGORY_NAME: Record<Category, string> = {
  alkali: "Alkali metals",
  "alkaline-earth": "Alkaline earth metals",
  transition: "Transition metals",
  "post-transition": "Other metals",
  metalloid: "Metalloids",
  nonmetal: "Non-metals",
  halogen: "Halogens",
  "noble-gas": "Noble gases",
  lanthanoid: "Lanthanoids",
  actinoid: "Actinoids",
};

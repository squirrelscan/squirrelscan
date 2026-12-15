import type { TechBrand } from "./tech-icons.generated";

/**
 * Logos that simple-icons does not have, keyed by technology id (the same ids as TECH_BRANDS). Add an entry
 * `{ name?, path, hex }` (24x24 viewBox SVG path, brand colour as 6 hex digits darkened to 3:1 on white) and it is
 * used in place of the generic cube. Entries here win over the generated ones.
 */
export const EXTRA_TECH_LOGOS: Readonly<Record<string, Partial<TechBrand>>> =
  {};

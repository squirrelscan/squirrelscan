import { expect, test } from "bun:test";

import { categoryOf, withCategoryCopy } from "./rule-category-copy";

const PAGE = `| **Category** | [On-page SEO](/rules/onpage) |

### Disable all Core SEO rules

\`\`\`toml squirrel.toml
[rules]
disable = ["core/*"]
\`\`\`

Core SEO findings ship in every audit next to the performance, security and agent experience rules. See [x](https://x.test).

What the Core SEO section looks like on a real site.

Run \`squirrel audit https://nutshop.squirrelscan.com\` and open the Core SEO section of the report.
`;

test("the category boilerplate is written from the Category row", () => {
  const category = categoryOf(PAGE)!;
  expect(category).toEqual({ name: "On-page SEO", id: "onpage" });
  const out = withCategoryCopy(PAGE, category);
  expect(out).toContain("### Disable the whole On-page SEO category");
  expect(out).toContain('disable = ["onpage/*"]');
  expect(out).toContain("On-page SEO findings ship in every audit");
  expect(out).toContain("What the On-page SEO section looks like on a real site.");
  expect(out).toContain("open the On-page SEO section of the report.");
  expect(out).not.toContain("Core SEO");
  expect(withCategoryCopy(out, category)).toBe(out);
});

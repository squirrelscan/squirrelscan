// Docs URL generation

import { ruleDocsPath } from "@squirrelscan/core-contracts";

/** A rule's docs page, under its category. The rule's old `/rules/<id>` URL redirects here. */
export function getDocsUrl(ruleId: string): string {
  return `https://docs.squirrelscan.com/rules/${ruleDocsPath(ruleId)}`;
}

// Domain and email trust rules: SPF, DMARC, DKIM, MX, CAA, DNSSEC, HSTS preload.
// Rule ids use the `domain-trust/` prefix and `meta.category: "domain-trust"`. Add a rule here and its
// id to `RULES_BY_DISPLAY_CATEGORY` (core-contracts/src/rule-categories.ts) under `domain-trust`.
// `security/tls-certificate` is displayed in this category but keeps its id.

import type { Rule } from "../types";

export const rules: Rule[] = [];

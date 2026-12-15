// Domain and email trust rules: the DNS records and headers that decide who may send mail as the site's
// domain, who may issue its certificates, and whether browsers are told to only ever use HTTPS.

import type { Rule } from "../types";

import { caaRule } from "./caa";
import { dkimRule } from "./dkim";
import { dmarcRule } from "./dmarc";
import { dnssecRule } from "./dnssec";
import { hstsPreloadRule } from "./hsts-preload";
import { mxRule } from "./mx";
import { spfRule } from "./spf";

export const rules: Rule[] = [
  spfRule,
  dmarcRule,
  dkimRule,
  mxRule,
  caaRule,
  dnssecRule,
  hstsPreloadRule,
];

export {
  caaRule,
  dkimRule,
  dmarcRule,
  dnssecRule,
  hstsPreloadRule,
  mxRule,
  spfRule,
};

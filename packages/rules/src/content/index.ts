// Content rules - content quality checks

import type { Rule } from "../types";

import { articleLinksRule } from "./article-links";
import { authorInfoRule } from "./author-info";
import { brokenHtmlRule } from "./broken-html";
import { colorSprawlRule } from "./color-sprawl";
import { commonMisspellingsRule } from "./common-misspellings";
import { conversionPathRule } from "./conversion-path";
import { crossPageContradictionsRule } from "./cross-page-contradictions";
import { dateAgreementRule } from "./date-agreement";
import { devLeakageRule } from "./dev-leakage";
import { duplicateContentRule } from "./duplicate-content";
import { duplicateDescriptionRule } from "./duplicate-description";
import { duplicateTitleRule } from "./duplicate-title";
import { fontConsistencyRule } from "./font-consistency";
import { freshnessRule } from "./freshness";
import { h1TitleAlignmentRule } from "./h1-title-alignment";
import { headingHierarchyRule } from "./heading-hierarchy";
import { hiddenTextRule } from "./hidden-text";
import { keywordStuffingRule } from "./keyword-stuffing";
import { metaInBodyRule } from "./meta-in-body";
import { mimeTypeRule } from "./mime-type";
import { mojibakeRule } from "./mojibake";
import { nearDuplicateRule } from "./near-duplicate";
import { placeholderContactRule } from "./placeholder-contact";
import { placeholderMediaRule } from "./placeholder-media";
import { placeholderTextRule } from "./placeholder-text";
import { contentQualityRule } from "./quality";
import { readingLevelRule } from "./reading-level";
import { staleCopyrightRule } from "./stale-copyright";
import { staleDatedCopyRule } from "./stale-dated-copy";
import { terminologyConsistencyRule } from "./terminology-consistency";
import { thinVsSiteNormRule } from "./thin-vs-site-norm";
import { titlePatternOutlierRule } from "./title-pattern-outlier";
import { truncationArtifactsRule } from "./truncation-artifacts";
import { typographyRule } from "./typography";
import { unrenderedMarkupRule } from "./unrendered-markup";
import { voiceConsistencyRule } from "./voice-consistency";
import { wordCountRule } from "./word-count";

export const rules: Rule[] = [
  articleLinksRule,
  headingHierarchyRule,
  wordCountRule,
  contentQualityRule,
  duplicateTitleRule,
  duplicateContentRule,
  duplicateDescriptionRule,
  keywordStuffingRule,
  hiddenTextRule,
  brokenHtmlRule,
  readingLevelRule,
  freshnessRule,
  authorInfoRule,
  metaInBodyRule,
  mimeTypeRule,
  mojibakeRule,
  staleCopyrightRule,
  staleDatedCopyRule,
  thinVsSiteNormRule,
  titlePatternOutlierRule,
  truncationArtifactsRule,
  dateAgreementRule,
  placeholderTextRule,
  placeholderMediaRule,
  unrenderedMarkupRule,
  devLeakageRule,
  placeholderContactRule,
  commonMisspellingsRule,
  h1TitleAlignmentRule,
  voiceConsistencyRule,
  terminologyConsistencyRule,
  fontConsistencyRule,
  colorSprawlRule,
  typographyRule,
  nearDuplicateRule,
  conversionPathRule,
  crossPageContradictionsRule,
];

export {
  articleLinksRule,
  authorInfoRule,
  brokenHtmlRule,
  commonMisspellingsRule,
  contentQualityRule,
  conversionPathRule,
  crossPageContradictionsRule,
  dateAgreementRule,
  devLeakageRule,
  duplicateDescriptionRule,
  duplicateTitleRule,
  freshnessRule,
  h1TitleAlignmentRule,
  headingHierarchyRule,
  hiddenTextRule,
  keywordStuffingRule,
  metaInBodyRule,
  mimeTypeRule,
  mojibakeRule,
  placeholderContactRule,
  placeholderMediaRule,
  placeholderTextRule,
  readingLevelRule,
  staleCopyrightRule,
  staleDatedCopyRule,
  terminologyConsistencyRule,
  thinVsSiteNormRule,
  titlePatternOutlierRule,
  truncationArtifactsRule,
  typographyRule,
  unrenderedMarkupRule,
  nearDuplicateRule,
  voiceConsistencyRule,
  wordCountRule,
  fontConsistencyRule,
  colorSprawlRule,
};

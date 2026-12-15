// Security rules - security checks

import type { Rule } from "../types";

import { authEndpointDisclosureRule } from "./auth-endpoint-disclosure";
import { cardFieldsThirdPartyRule } from "./card-fields-third-party";
import { clientSideAuthzRule } from "./client-side-authz";
import { cookieFlagsRule } from "./cookie-flags";
import { cspRule } from "./csp";
import { cspBlocksOwnResourcesRule } from "./csp-blocks-own-resources";
import { cspViolationsRule } from "./csp-violations";
import { debugEndpointsRule } from "./debug-endpoints";
import { directoryListingRule } from "./directory-listing";
import { exposedActuatorRule } from "./exposed-actuator";
import { exposedBackupsRule } from "./exposed-backups";
import { exposedFilesRule } from "./exposed-files";
import { firebaseOpenRulesRule } from "./firebase-open-rules";
import { formCaptchaRule } from "./form-captcha";
import { formHttpsRule } from "./form-https";
import { getStateChangeRule } from "./get-state-change";
import { graphqlGetMutationsRule } from "./graphql-get-mutations";
import { graphqlIntrospectionRule } from "./graphql-introspection";
import { hstsRule } from "./hsts";
import { htmlCommentExposureRule } from "./html-comment-exposure";
import { httpMethodsRule } from "./http-methods";
import { httpToHttpsRule } from "./http-to-https";
import { httpsRule } from "./https";
import { infoDisclosureRule } from "./info-disclosure";
import { jsonSensitiveFieldsRule } from "./json-sensitive-fields";
import { leakedSecretsRule } from "./leaked-secrets";
import { mixedContentRule } from "./mixed-content";
import { newTabRule } from "./new-tab";
import { nextDataExposureRule } from "./next-data-exposure";
import { openRedirectRule } from "./open-redirect";
import { passwordFormGetRule } from "./password-form-get";
import { permissionsPolicyRule } from "./permissions-policy";
import { queryErrorFuzzRule } from "./query-error-fuzz";
import { referrerPolicyRule } from "./referrer-policy";
import { securityTxtRule } from "./security-txt";
import { sequentialResourceIdsRule } from "./sequential-resource-ids";
import { serializedAccountDataRule } from "./serialized-account-data";
import { sitemapSensitiveUrlsRule } from "./sitemap-sensitive-urls";
import { sriRule } from "./sri";
import { supabaseRlsRule } from "./supabase-rls";
import { thirdPartyCookiesRule } from "./third-party-cookies";
import { tlsCertificateRule } from "./tls-certificate";
import { tokenStorageRule } from "./token-storage";
import { unauthenticatedApiRule } from "./unauthenticated-api";
import { unpaginatedApiRule } from "./unpaginated-api";
import { urlSensitiveParamsRule } from "./url-sensitive-params";
import { versionDisclosureRule } from "./version-disclosure";
import { wordpressExposureRule } from "./wordpress-exposure";
import { xContentTypeRule } from "./x-content-type";
import { xFrameOptionsRule } from "./x-frame-options";

export const rules: Rule[] = [
  httpsRule,
  httpToHttpsRule,
  hstsRule,
  tlsCertificateRule,
  cspRule,
  cspBlocksOwnResourcesRule,
  cspViolationsRule,
  xFrameOptionsRule,
  xContentTypeRule,
  referrerPolicyRule,
  permissionsPolicyRule,
  mixedContentRule,
  formHttpsRule,
  formCaptchaRule,
  cardFieldsThirdPartyRule,
  newTabRule,
  passwordFormGetRule,
  urlSensitiveParamsRule,
  getStateChangeRule,
  leakedSecretsRule,
  htmlCommentExposureRule,
  tokenStorageRule,
  serializedAccountDataRule,
  thirdPartyCookiesRule,
  sriRule,
  sitemapSensitiveUrlsRule,
  cookieFlagsRule,
  graphqlIntrospectionRule,
  graphqlGetMutationsRule,
  unauthenticatedApiRule,
  unpaginatedApiRule,
  jsonSensitiveFieldsRule,
  nextDataExposureRule,
  exposedFilesRule,
  exposedBackupsRule,
  directoryListingRule,
  authEndpointDisclosureRule,
  openRedirectRule,
  clientSideAuthzRule,
  exposedActuatorRule,
  httpMethodsRule,
  debugEndpointsRule,
  supabaseRlsRule,
  firebaseOpenRulesRule,
  infoDisclosureRule,
  securityTxtRule,
  sequentialResourceIdsRule,
  versionDisclosureRule,
  queryErrorFuzzRule,
  wordpressExposureRule,
];

export {
  authEndpointDisclosureRule,
  cardFieldsThirdPartyRule,
  clientSideAuthzRule,
  cookieFlagsRule,
  cspBlocksOwnResourcesRule,
  cspRule,
  cspViolationsRule,
  directoryListingRule,
  debugEndpointsRule,
  exposedFilesRule,
  exposedActuatorRule,
  exposedBackupsRule,
  firebaseOpenRulesRule,
  formCaptchaRule,
  formHttpsRule,
  graphqlGetMutationsRule,
  graphqlIntrospectionRule,
  hstsRule,
  httpMethodsRule,
  httpToHttpsRule,
  httpsRule,
  jsonSensitiveFieldsRule,
  leakedSecretsRule,
  mixedContentRule,
  newTabRule,
  nextDataExposureRule,
  getStateChangeRule,
  openRedirectRule,
  passwordFormGetRule,
  permissionsPolicyRule,
  queryErrorFuzzRule,
  referrerPolicyRule,
  infoDisclosureRule,
  securityTxtRule,
  sequentialResourceIdsRule,
  serializedAccountDataRule,
  sriRule,
  sitemapSensitiveUrlsRule,
  supabaseRlsRule,
  thirdPartyCookiesRule,
  tlsCertificateRule,
  tokenStorageRule,
  unauthenticatedApiRule,
  unpaginatedApiRule,
  versionDisclosureRule,
  wordpressExposureRule,
  xContentTypeRule,
  xFrameOptionsRule,
};

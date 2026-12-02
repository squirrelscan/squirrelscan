# Release triage for v0.0.192-beta.0

Temporary file. Remove it before this PR merges. Snapshot taken 2026-12-01 against `main` at 2071bb1; updated 2026-12-02 after the land-first set merged (main at 1b9816e). No PR was merged, closed or commented on.

## Read this first

- **46 PRs are open, not 30.** The table covers all 46.
- **Three of the four NIK HOLD PRs are no longer open:** pub#2368 (merged 2026-11-29), pub#2403 (merged 2026-11-29) and pub#2355 (closed). Only pub#2412 is still open and is held. None of the four is recommended for landing.
- **State column.** `approved` is the review decision. No open PR has a recorded approval; pub#2357 carries the `ci:approved` label only. `blocked` means GitHub reports merge state BLOCKED (required checks or review missing). `conflicts` means merge state DIRTY. Check results on most PRs predate the move to merge-queue CI (CI no longer runs on pull requests), so a red check on an old PR is a prompt to re-verify, not proof of a defect.
- **Land-first set landed.** #2449, #2395, #2371, #2280 and #2269 are merged, along with the deps override #2465. Their `changelog.d/` fragments were assembled into the v0.0.192-beta.0 section and consumed, and this branch is merged up to `main`. The rows below keep the original recommendation for the record.
- **Follow-ups.** #2466 tracks a flaky test seen on the way in; #2464 tracks the dependency advisories that #2465 addressed. Neither blocks the release.

## Recommendations

Values: `land-before-release`, `needs-fix`, `defer`, `close-stale`.

| PR | Title | Author | State | Recommendation | Reason |
|---|---|---|---|---|---|
| #2462 | fix(rules): one-way same-language hreflang and cross-language entities (#2460) | longshore-nc9 | draft, mergeable, not approved | defer | Draft rule-logic fix, not ready for review; ship next release. |
| #2461 | fix(rules): compare terminology-consistency per page language | longshore-nc9 | draft, mergeable, not approved | defer | Draft, not ready; ship next release. |
| #2455 | test(rules): cover count-suffixed compound anchor in anchor-mismatch, document loanword limit | longshore-nc9 | draft, mergeable, not approved | defer | Test and docs only, nothing user-visible to release. |
| #2450 | fix(rules): report excluded EEAT candidate paths as not checked | longshore-nc9 | draft, mergeable, not approved | defer | Draft, 19 files; ship next release. |
| #2449 | fix(rules): exclude verbatim-repeated card microcopy from keyword-stuffing #2444 | longshore-nc9 | ready, mergeable, not approved | land-before-release | Ready false-positive fix, clean merge state, updated today. |
| #2435 | fix(audit-engine): cap the entity-map page index at a share of the byte cap | longshore-nc9 | draft, mergeable, blocked, not approved | defer | Draft follow-up to the publish-cap fix already in this release (#2430). |
| #2418 | chore(deps): Bump anthropics/claude-code-action from 1.0.271 to 1.0.289 | dependabot | mergeable, blocked, not approved | defer | Workflow-file bump; do not change CI during a release; merge after. |
| #2417 | chore(deps): Bump github/codeql-action/init from 4.39.3 to 4.39.4 | dependabot | mergeable, blocked, not approved | defer | Workflow-file bump; merge after the release. |
| #2416 | chore(deps): Bump github/codeql-action/analyze from 4.39.3 to 4.39.4 | dependabot | mergeable, blocked, not approved | defer | Workflow-file bump; merge after the release. |
| #2412 | ci(build): compile the CLI in CI with the release flags | longshore-nc9 | ready, mergeable, blocked, not approved | defer | NIK HOLD. Do not land. Its Turntable Compile CLI check also failed. |
| #2405 | feat(report): label a fix-once unit's page share and honour findingScope #1885 | longshore-nc9 | ready, mergeable, blocked, not approved | defer | 34 files touching report output, a CI check failed; body links an internal issue. |
| #2404 | feat(rules): declare checks for 31 perf rules #2349 | longshore-nc9 | draft, mergeable, blocked, not approved | defer | Draft metadata and docs tranche, no user-visible change. |
| #2399 | feat(rules): declare checks for 27 content rules, sixth tranche of #2218 #2346 | longshore-nc9 | ready, mergeable, blocked, not approved | needs-fix | CLI tests failed on its last run; re-run, then ship next release. |
| #2398 | feat(rules): declare checks for 30 a11y rules (frame-title to zoom-disabled), fifth tranche of #2218 | longshore-nc9 | draft, conflicts, not approved | needs-fix | Merge conflicts; rebase onto main. |
| #2395 | fix(audit-engine): always fetch assets through the tarpit-aware budget | longshore-nc9 | ready, mergeable, blocked, not approved | land-before-release | Small crawl-robustness fix for slow websites; needs a green merge-queue run. |
| #2394 | feat(rules): flag sensitive data in URL query parameters #2338 | longshore-nc9 | ready, conflicts, not approved | needs-fix | Conflicts, a failing DCO check and golden pins to move; new rule can wait. |
| #2392 | feat(rules): flag state-changing forms submitted by GET #2337 | longshore-nc9 | ready, conflicts, not approved | needs-fix | Conflicts and several failing checks; new rule can wait. |
| #2379 | docs(docs): fit page titles and descriptions to search limits #2378 | longshore-nc9 | ready, conflicts, not approved | needs-fix | Conflicts across about 267 docs files; rebase. Docs deploy from main, not tied to the CLI release. |
| #2371 | fix(threat-intel): failed feed pulls no longer count as consulted | longshore-nc9 | ready, mergeable, blocked, not approved | land-before-release | Small correctness fix for opt-in threat intel; needs a green merge-queue run. |
| #2367 | feat(rules): detect sensitive data in Next.js _next/data payloads #2324 | longshore-nc9 | ready, conflicts, not approved | needs-fix | Conflicts, 1,294 added lines and failing checks; new rule can wait. |
| #2365 | feat(rules): flag predictable sequential resource ids in API endpoints (advisory) #2322 | longshore-nc9 | ready, conflicts, not approved | needs-fix | Conflicts and several failing checks. |
| #2364 | feat(rules): detect serialized account records in framework data #2320 | longshore-nc9 | ready, conflicts, not approved | needs-fix | Conflicts and failing checks. |
| #2359 | refactor(rules): read page views in sitemap, hreflang and eeat site rules #2309 | longshore-nc9 | ready, mergeable, blocked, not approved | defer | 1,061-line refactor of site rules; too risky right before a release. |
| #2357 | ci(release): stage release.yml in Turntable's tag-first shape #2351 | longshore-nc9 | ready, mergeable, blocked, `ci:approved` label | needs-fix | DCO sign-off check fails. A maintainer must also move the staged workflow into `.github/workflows/`. Belongs to the signing move, not a blocker for this bump. |
| #2354 | docs(api): correct one-off run visibility and side effects | avaldivieso-meraki | ready, conflicts, not approved | close-stale | Already covered by merged #2372; conflicts. Thank the contributor when closing. |
| #2307 | feat(cli): render pages in a local Chrome over CDP with --render-cdp #2306 | nc9 | draft, mergeable, blocked, not approved | defer | Draft new CLI feature (1,403 lines); next release. |
| #2287 | feat(rules): crawl/custom-404 judges how a site answers a missing URL | nc9 | draft, conflicts, not approved | defer | Draft with conflicts; title carries an internal ref. |
| #2280 | fix(installer): add openssl on Alpine via sudo -n apk for non-root users #2279 | nc9 | ready, mergeable, blocked, not approved | needs-fix | Fixes the failing installer canary on Alpine, which the release install tests exercise, but its CLI tests failed. Re-run, then land before release. |
| #2275 | feat(rules): rendered reflow, text spacing and text resize checks | nc9 | ready, conflicts, not approved | needs-fix | Conflicts; cloud rule that depends on a render service change; title carries an internal ref. |
| #2269 | fix(crawler): fall back to the www/apex twin when the seed host serves a bot challenge #2257 | nc9 | ready, mergeable, blocked, not approved | land-before-release | Crawl fix in the same area as #2457 already in this release. |
| #2267 | feat(rules): security/card-fields-third-party flags card fields next to third-party scripts #2088 | nc9 | draft, conflicts, not approved | defer | Draft with conflicts; new rule. |
| #2266 | docs(rules): map Google spam policies to audit rules | nc9 | draft, conflicts, not approved | defer | Draft docs guide with conflicts; title carries an internal ref. |
| #2262 | feat(parser): content-language detection behind an interface | nc9 | ready, mergeable, blocked, not approved | defer | 1,997 added lines of new infrastructure with no user-visible change yet; next release. |
| #2194 | ci(tests): run only what the diff affects, one parallel matrix leg per test suite, full run on main #2180 | nc9 | draft, conflicts, not approved | close-stale | Superseded by merged #2451 (affected-tests selection on main). |
| #2192 | feat(rules): images/sitemap-missing flags a page whose main image is missing from its sitemap image entries #2093 | nc9 | draft, conflicts, not approved | defer | Draft with conflicts; new rule. |
| #2189 | build(ci): release quality gate reuses a green CI run of the same tree, else runs its checks in parallel #1824 | nc9 | draft, conflicts, not approved | close-stale | 11 days stale, conflicts; the release lane is moving to Turntable (#2357). Reopen if still wanted. |
| #2172 | ci(release): record the installer version next to install.sh/install.ps1 in R2 (#1871) | nc9 | ready, mergeable, blocked, not approved | defer | Edits release.yml, which is being reshaped for Turntable; decide with the release lane planning. |
| #2169 | fix(release): refuse to run release.yml from any ref but main (#1822) | nc9 | ready, mergeable, blocked, not approved | defer | Edits release.yml; fold into the Turntable release shape (#2357) instead of landing separately. |
| #2051 | feat(cli): squirrel mcp is a stdio front end for the hosted MCP, channel built in (#737) | nc9 | draft, conflicts, not approved | defer | Draft, 50 files and 6,281 deleted lines, conflicts; needs its own review. |
| #2028 | feat(rules): perf/unused-javascript and perf/long-tasks read a cloud runtime-perf signal | nc9 | draft, conflicts, not approved | defer | Draft cloud rules with conflicts; depends on a private service; title carries an internal ref. |
| #2022 | feat(rules): add integrity/link-scheme cloud rule | nc9 | draft, conflicts, not approved | defer | Draft cloud rule with conflicts; title carries an internal ref. |
| #1972 | feat(rules): add ax/agent-tasks scripted agent task checks | nc9 | draft, conflicts, not approved | defer | Draft with conflicts; runs were cancelled; title carries an internal ref. |
| #1964 | feat(rules): add content/cross-page-contradictions, an opt-in cloud LLM rule | nc9 | draft, conflicts, not approved | defer | Draft cloud LLM rule with conflicts; title carries an internal ref. |
| #1962 | feat(rules): content recommendations rule and cloud contract | nc9 | draft, conflicts, not approved | defer | Draft; its body says the cloud service and price sign-off are still needed. |
| #1908 | feat(cli): crash reports with a cli_ reference for the CLI and MCP server, proxied through the API | nc9 | draft, conflicts, not approved | defer | Draft; the API half is private and unfinished. |
| #1905 | feat(rules): non-scoring recommendation severity and scored content gap opportunities | nc9 | draft, conflicts, not approved | defer | Draft with conflicts; depends on cloud work. |

## Summary

| Recommendation | Count | PRs |
|---|---|---|
| land-before-release | 4 | #2449, #2395, #2371, #2269 (all landed) |
| needs-fix | 11 | #2399, #2398, #2394, #2392, #2379, #2367, #2365, #2364, #2357, #2280 (landed), #2275 |
| close-stale | 3 | #2354, #2194, #2189 |
| defer | 28 | everything else |

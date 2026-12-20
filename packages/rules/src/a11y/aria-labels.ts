// a11y/aria-labels - Interactive elements need accessible names

import { clampItemString } from "@squirrelscan/core-contracts/clamp";
import { CHECK_NOT_APPLICABLE_SKIP_REASON } from "@squirrelscan/core-contracts/resolution";
import { wcag } from "@squirrelscan/core-contracts/wcag";
import { hasAttrCI } from "@squirrelscan/utils";

import type { Rule, RuleContext, RuleResult, CheckResult } from "../types";

import {
  createStaticVisibility,
  sortUnnamedControls,
  unconfirmedRow,
} from "../shared/static-hidden";

export const ariaLabelsRule: Rule = {
  meta: {
    id: "a11y/aria-labels",
    name: "ARIA Labels",
    description: "Checks that interactive elements have accessible names",
    solution:
      "All interactive elements (buttons, links, inputs) need accessible names for screen readers. Use: visible text content, aria-label for icon-only buttons, aria-labelledby to reference existing text, or the title attribute as a fallback. Icon buttons especially need aria-label: <button aria-label='Close'>×</button>. Test with a screen reader or browser accessibility inspector. A button hidden by the hidden attribute, aria-hidden, a closed dialog or an inline style='display:none' is out of the accessibility tree and is not reported, but it needs a name before it is shown. A <style> rule squirrel can decide (a plain selector, no media query) counts too. Vendor-prefixed display values (-webkit-box, -webkit-flex, -ms-flexbox) are read as shown, including the old fallback chain that ends in display: flex. An attribute selector with an operator ([id$=x], [href^=x], [data-a*=x], [class~=x], [lang|=en]) reaches only elements that have the attribute and a value that could satisfy it. A control carrying a no-js class (itself or an ancestor other than <html>) on a page with an external stylesheet or @import is reported as unconfirmed, because the theme may hide it when JavaScript runs. A button a style may hide but squirrel cannot settle (a pseudo-class, a media query, a page that also loads an external stylesheet) is reported as unconfirmed. External stylesheets are not read, so a button hidden only by one is still reported.",
    category: "a11y",
    wcag: [wcag("4.1.2")],
    scope: "page",
    findingScope: "page",
    verdictScope: "page",
    severity: "error",
    weight: 6,
    // Check names by outcome class (#1741, #2218).
    checks: [
      { name: "aria-buttons", outcome: "problem" },
      { name: "aria-buttons-unconfirmed", outcome: "problem" },
      { name: "aria-svg", outcome: "problem" },
      { name: "aria-buttons", outcome: "skipped" },
      {
        name: "aria-buttons",
        outcome: "clean",
        clears: ["aria-buttons", "aria-buttons-unconfirmed"],
      },
    ],
  },

  run(ctx: RuleContext): RuleResult {
    const doc = ctx.parsed.document;
    if (!doc) return { checks: [] };
    const checks: CheckResult[] = [];

    // Check buttons without accessible names
    const buttons = doc.querySelectorAll("button, [role='button']");
    // pub#671: a control out of the accessibility tree is not reported.
    const visibility = createStaticVisibility({ ariaHidden: true });
    const unlabeled = sortUnnamedControls<string>(visibility);

    for (const button of buttons) {
      const text = (button.textContent || "").trim();
      const ariaLabel = button.getAttribute("aria-label");
      const ariaLabelledby = button.getAttribute("aria-labelledby");
      const title = button.getAttribute("title");

      // Check if button has an accessible name
      if (!text && !ariaLabel && !ariaLabelledby && !title) {
        // Check for image with alt inside
        const imgWithAlt = button.querySelector("img[alt]");
        const svgWithTitle = button.querySelector("svg title");
        if (!imgWithAlt && !svgWithTitle) {
          const id =
            button.getAttribute("id") ||
            button.getAttribute("class") ||
            "button";
          unlabeled.add(button, clampItemString(id, 30));
        }
      }
    }

    const unlabeledButtons = unlabeled.failures;
    if (unlabeledButtons.length > 0) {
      checks.push({
        name: "aria-buttons",
        status: "fail",
        message: `${unlabeledButtons.length} button(s) without accessible names`,
        items: unlabeledButtons.map((id) => ({ id })),
      });
    }
    if (unlabeled.unconfirmed.length > 0) {
      checks.push(
        unconfirmedRow(
          "aria-buttons",
          "button(s) without accessible names",
          unlabeled.unconfirmed
        )
      );
    }
    if (
      unlabeledButtons.length === 0 &&
      unlabeled.unconfirmed.length === 0 &&
      buttons.length > 0
    ) {
      checks.push({
        name: "aria-buttons",
        status: "pass",
        ...(unlabeled.hidden > 0
          ? {
              message:
                "All buttons in the accessibility tree have accessible names",
              details: {
                buttonsChecked: buttons.length,
                hiddenWithoutName: unlabeled.hidden,
              },
            }
          : {
              message: "All buttons have accessible names",
              details: { buttonsChecked: buttons.length },
            }),
      });
    }

    // Check for interactive SVGs without accessible names (case-insensitive for React SSR)
    const allSvgs = doc.querySelectorAll("svg");
    // Not one out of the accessibility tree (pub#671).
    const interactiveSvgs = Array.from(allSvgs).filter(
      (svg) =>
        (hasAttrCI(svg, "onclick") || hasAttrCI(svg, "tabindex")) &&
        visibility.visibility(svg).state !== "hidden"
    );
    const unlabeledSvgs: number = Array.from(interactiveSvgs).filter((svg) => {
      const ariaLabel = svg.getAttribute("aria-label");
      const ariaLabelledby = svg.getAttribute("aria-labelledby");
      const title = svg.querySelector("title");
      return !ariaLabel && !ariaLabelledby && !title;
    }).length;

    if (unlabeledSvgs > 0) {
      checks.push({
        name: "aria-svg",
        status: "warn",
        message: `${unlabeledSvgs} interactive SVG(s) without accessible names`,
      });
    }

    // #2350: every button yields a row above, so an empty list means the page has no button and no unnamed
    // interactive svg. Say the rule ran with a neutral not-applicable row instead of nothing.
    if (checks.length === 0) {
      checks.push({
        name: "aria-buttons",
        status: "skipped",
        skipReason: CHECK_NOT_APPLICABLE_SKIP_REASON,
        details: { foldKey: CHECK_NOT_APPLICABLE_SKIP_REASON },
        message: "No button in scope on this page",
      });
    }

    return { checks };
  },
};

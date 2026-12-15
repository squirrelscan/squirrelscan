.PHONY: validate dev build deploy

validate:
	bun x tangly check --strict
	bun scripts/check-links.ts
	bun scripts/glossary.ts --check
	bun scripts/rule-checks.ts --check && bun scripts/cloud-rules.ts --check
	bun scripts/rule-wcag.ts --check
	bun scripts/redirects.ts --check
	bun scripts/rule-category-copy.ts --check
	bun scripts/check-currency.ts
	bun scripts/check-frontmatter.ts
	bun test ./scripts/glossary.test.ts ./scripts/check-links.test.ts ./scripts/rule-wcag.test.ts ./scripts/cloud-rules.test.ts ./scripts/check-currency.test.ts ./scripts/check-frontmatter.test.ts ./scripts/agent-pill.test.ts

dev:
	bun x tangly dev

build:
	bun x tangly build

deploy:
	bun x tangly build && bun x wrangler deploy

import { PAGE_MAP_DUPLICATE, PAGE_MAP_MISSING } from "@squirrelscan/report";
import { FEEDBACK_CATEGORIES } from "@squirrelscan/utils/constants";

import type { Result } from "@/controllers/types";

import { AUDIT_LEVELS } from "@/cli/audit-level";
import { ENTITY_FORMATS } from "@/cli/commands/entities";
import { PAGES_FORMATS } from "@/cli/commands/pages";
import { OUTPUT_FORMATS } from "@/constants";
import { ok, err, commandError } from "@/controllers/types";
import { ENTITY_PROBLEMS } from "@/entities/filters";
import { TICKET_STATUSES, TICKET_TYPES } from "@/lib/support";
import { ACCEPTED_CATEGORY_CODES, GROUP_CODES } from "@/rules/categories";

// Display categories first, then the old names (still accepted as aliases).
const categoryValues = ACCEPTED_CATEGORY_CODES.join(" ");
const groupValues = GROUP_CODES.join(" ");
const entityFormatValues = ENTITY_FORMATS.join(" ");
const entityProblemValues = ENTITY_PROBLEMS.join(" ");
const pagesFormatValues = PAGES_FORMATS.join(" ");
const pagesMissingValues = PAGE_MAP_MISSING.join(" ");
const pagesDuplicateValues = PAGE_MAP_DUPLICATE.join(" ");
const formatValues = OUTPUT_FORMATS.join(" ");
const feedbackCategoryValues = FEEDBACK_CATEGORIES.join(" ");
const levelValues = AUDIT_LEVELS.join(" ");
const ticketTypeValues = TICKET_TYPES.join(" ");
const ticketStatusValues = TICKET_STATUSES.join(" ");

/** audit flags for bash completion, one per line so PRs adding a flag never conflict. */
const auditBashFlags = [
  "--max-pages",
  "-m",
  "--max-depth",
  "--concurrency",
  "--per-host",
  "--level",
  "--coverage",
  "-C",
  "--format",
  "-f",
  "--output",
  "-o",
  "--refresh",
  "-r",
  "--fresh-ua",
  "--store-scripts",
  "--no-store-scripts",
  "--content-store",
  "--incremental",
  "--no-incremental",
  "--resume",
  "--verbose",
  "-v",
  "--debug",
  "--trace",
  "--project-name",
  "-n",
  "--publish",
  "-p",
  "--no-publish",
  "--ephemeral",
  "--no-ephemeral",
  "--visibility",
  "--follow-redirect",
  "--no-follow-redirect",
  "--yes",
  "-y",
  "--render",
  "--render-mode",
  "--render-cdp",
  "--render-cdp-allow-remote",
  "--http",
  "--offline",
  "--external-links",
  "--no-external-links",
  "--no-internal-links",
  "--no-classifier",
  "--fail-on",
  "--header",
  "-H",
  "--header-host",
  "--bypass-cache",
  "--rule-include",
  "--rule-exclude",
  "--wcag-level",
  "--target-url",
  "--compare-url",
  "--disable-discovery-probes",
  "--discovery-probe-path",
  "--crawl-timeout",
  "--probe",
  "-P",
  "--passive",
  "--aggressive",
  "--probe-budget",
  "--pentest",
  "--summary",
  "--include-passed",
  "--help",
  "--include-info",
  "--include-pages",
  "--full-report",
  "--max-duration",
  "--no-ignore",
  "--urls-file",
  "--out-dir",
  "--retry-failed",
  "--restart",
  "--url-timeout",
  "--max-urls",
  "--allow-private-hosts",
].join(" ");

/** crawl flags for bash completion, one per line so PRs adding a flag never conflict. */
const crawlBashFlags = [
  "--max-pages",
  "-m",
  "--concurrency",
  "--per-host",
  "--level",
  "--coverage",
  "-C",
  "--refresh",
  "-r",
  "--fresh-ua",
  "--resume",
  "--disable-discovery-probes",
  "--discovery-probe-path",
  "--help",
].join(" ");

/** report flags for bash completion, one per line so PRs adding a flag never conflict. */
const reportBashFlags = [
  "--list",
  "-l",
  "--severity",
  "--category",
  "--group",
  "--format",
  "-f",
  "--diff",
  "--regression-since",
  "--allow-cross-site",
  "--output",
  "-o",
  "--input",
  "-i",
  "--publish",
  "-p",
  "--visibility",
  "--summary",
  "--include-passed",
  "--include-info",
  "--help",
  "--include-pages",
  "--full-report",
  "--wcag-checklist",
].join(" ");

export type Shell = "bash" | "zsh" | "fish";

/**
 * Generate shell completion script for the specified shell
 */
export function generateCompletion(shell: Shell): Result<string> {
  switch (shell) {
    case "bash":
      return ok(generateBashCompletion());
    case "zsh":
      return ok(generateZshCompletion());
    case "fish":
      return ok(generateFishCompletion());
    default:
      return err(commandError("INVALID_SHELL", `Unknown shell: ${shell}`));
  }
}

function generateBashCompletion(): string {
  return `# squirrel bash completion
# Add to ~/.bashrc: eval "$(squirrel self completion bash)"

_squirrel_completions() {
  local cur prev words cword
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"

  # Global options
  local global_opts="--config-file -c"

  # Top-level commands
  local commands="setup audit auth crawl ci credits analyze entities pages evidence init config report feedback support keys mcp channel self skills"

  # Auth subcommands
  local auth_commands="login logout status whoami"

  # Support subcommands
  local support_commands="new list view reply"

  # Keys subcommands
  local keys_commands="create list revoke"

  # Self subcommands
  local self_commands="disk install update completion doctor version settings uninstall"

  # Config subcommands
  local config_commands="show set path validate"

  # Settings subcommands
  local settings_commands="show set"

  # Settings keys
  local settings_keys="channel auto_update skills_auto_update update_check_interval_hours notifications telemetry tips"

  case "\${COMP_WORDS[1]}" in
    self)
      case "\${prev}" in
        self)
          COMPREPLY=( $(compgen -W "\${self_commands}" -- "\${cur}") )
          return 0
          ;;
        settings)
          COMPREPLY=( $(compgen -W "\${settings_commands}" -- "\${cur}") )
          return 0
          ;;
        completion)
          COMPREPLY=( $(compgen -W "bash zsh fish" -- "\${cur}") )
          return 0
          ;;
        update)
          COMPREPLY=( $(compgen -W "--check --dismiss --force" -- "\${cur}") )
          return 0
          ;;
        version)
          COMPREPLY=( $(compgen -W "--json" -- "\${cur}") )
          return 0
          ;;
        uninstall)
          COMPREPLY=( $(compgen -W "--purge --yes --force" -- "\${cur}") )
          return 0
          ;;
        install)
          COMPREPLY=( $(compgen -W "--bin-dir" -- "\${cur}") )
          return 0
          ;;
      esac
      # Handle settings set <key> completions
      if [[ "\${COMP_WORDS[2]}" == "settings" && "\${COMP_WORDS[3]}" == "set" ]]; then
        if [[ "\${COMP_CWORD}" == 4 ]]; then
          COMPREPLY=( $(compgen -W "\${settings_keys}" -- "\${cur}") )
          return 0
        elif [[ "\${COMP_CWORD}" == 5 && "\${COMP_WORDS[4]}" == "channel" ]]; then
          COMPREPLY=( $(compgen -W "stable beta" -- "\${cur}") )
          return 0
        elif [[ "\${COMP_CWORD}" == 5 ]]; then
          COMPREPLY=( $(compgen -W "true false" -- "\${cur}") )
          return 0
        elif [[ "\${cur}" == -* ]]; then
          COMPREPLY=( $(compgen -W "--local --user" -- "\${cur}") )
          return 0
        fi
      fi
      # Handle settings show options
      if [[ "\${COMP_WORDS[2]}" == "settings" && "\${COMP_WORDS[3]}" == "show" && "\${cur}" == -* ]]; then
        COMPREPLY=( $(compgen -W "--local --user" -- "\${cur}") )
        return 0
      fi
      ;;
    config)
      case "\${prev}" in
        config)
          COMPREPLY=( $(compgen -W "\${config_commands}" -- "\${cur}") )
          return 0
          ;;
      esac
      ;;
    skills)
      case "\${prev}" in
        skills)
          COMPREPLY=( $(compgen -W "list install update status uninstall" -- "\${cur}") )
          return 0
          ;;
        --agent)
          COMPREPLY=( $(compgen -W "claude agents all" -- "\${cur}") )
          return 0
          ;;
      esac
      case "\${COMP_WORDS[2]}" in
        install)
          COMPREPLY=( $(compgen -W "squirrelscan audit-website --all --agent --project --dry-run" -- "\${cur}") )
          ;;
        update)
          COMPREPLY=( $(compgen -W "squirrelscan audit-website --all --check --force --dry-run --json" -- "\${cur}") )
          ;;
        list|status)
          COMPREPLY=( $(compgen -W "--json" -- "\${cur}") )
          ;;
        uninstall)
          COMPREPLY=( $(compgen -W "squirrelscan audit-website --agent --project" -- "\${cur}") )
          ;;
      esac
      return 0
      ;;
    auth)
      case "\${prev}" in
        auth)
          COMPREPLY=( $(compgen -W "\${auth_commands}" -- "\${cur}") )
          return 0
          ;;
        login)
          COMPREPLY=( $(compgen -W "--device-name -d" -- "\${cur}") )
          return 0
          ;;
        status|whoami)
          COMPREPLY=( $(compgen -W "--json" -- "\${cur}") )
          return 0
          ;;
      esac
      ;;
    support)
      case "\${prev}" in
        support)
          COMPREPLY=( $(compgen -W "\${support_commands}" -- "\${cur}") )
          return 0
          ;;
        --type)
          COMPREPLY=( $(compgen -W "${ticketTypeValues}" -- "\${cur}") )
          return 0
          ;;
        --status)
          COMPREPLY=( $(compgen -W "${ticketStatusValues}" -- "\${cur}") )
          return 0
          ;;
        --subject|-s|--message|-m|--run-id|--rule-id|--report-id|--limit)
          return 0
          ;;
      esac
      case "\${COMP_WORDS[2]}" in
        new)
          COMPREPLY=( $(compgen -W "--type --subject -s --message -m --run-id --rule-id --report-id --attach-doctor --json" -- "\${cur}") )
          ;;
        list)
          COMPREPLY=( $(compgen -W "--status --limit --json" -- "\${cur}") )
          ;;
        view)
          COMPREPLY=( $(compgen -W "--markdown --json" -- "\${cur}") )
          ;;
        reply)
          COMPREPLY=( $(compgen -W "--message -m --json" -- "\${cur}") )
          ;;
      esac
      return 0
      ;;
    keys)
      case "\${prev}" in
        keys)
          COMPREPLY=( $(compgen -W "\${keys_commands}" -- "\${cur}") )
          return 0
          ;;
        create)
          COMPREPLY=( $(compgen -W "--name --org --scopes --expires-days --shell --json" -- "\${cur}") )
          return 0
          ;;
        list)
          COMPREPLY=( $(compgen -W "--org --json" -- "\${cur}") )
          return 0
          ;;
        revoke)
          COMPREPLY=( $(compgen -W "--org --force --json" -- "\${cur}") )
          return 0
          ;;
      esac
      ;;
    channel)
      COMPREPLY=( $(compgen -W "--interval --categories" -- "\${cur}") )
      return 0
      ;;
    audit)
      case "\${prev}" in
        --level|--coverage|-C)
          COMPREPLY=( $(compgen -W "${levelValues}" -- "\${cur}") )
          return 0
          ;;
        --visibility)
          COMPREPLY=( $(compgen -W "public unlisted private" -- "\${cur}") )
          return 0
          ;;
        --render-mode)
          COMPREPLY=( $(compgen -W "off auto all" -- "\${cur}") )
          return 0
          ;;
        --probe|-P)
          COMPREPLY=( $(compgen -W "passive active aggressive" -- "\${cur}") )
          return 0
          ;;
        --wcag-level)
          COMPREPLY=( $(compgen -W "A AA AAA" -- "\${cur}") )
          return 0
          ;;
        --format|-f)
          COMPREPLY=( $(compgen -W "${formatValues}" -- "\${cur}") )
          return 0
          ;;
      esac
      COMPREPLY=( $(compgen -W "${auditBashFlags}" -- "\${cur}") )
      return 0
      ;;
    entities)
      COMPREPLY=( $(compgen -W "--list -l --crawl --type --page --problem --format -f --output -o --input -i --diff --help" -- "\${cur}") )
      return 0
      ;;
    evidence)
      COMPREPLY=( $(compgen -W "export verify replay --crawl --output -o --shareable --json --help" -- "\${cur}") )
      return 0
      ;;
    pages)
      case "\${prev}" in
        --format|-f)
          COMPREPLY=( $(compgen -W "${pagesFormatValues}" -- "\${cur}") )
          return 0
          ;;
        --missing)
          COMPREPLY=( $(compgen -W "${pagesMissingValues}" -- "\${cur}") )
          return 0
          ;;
        --duplicate)
          COMPREPLY=( $(compgen -W "${pagesDuplicateValues}" -- "\${cur}") )
          return 0
          ;;
      esac
      COMPREPLY=( $(compgen -W "--crawl --diff --format -f --output -o --missing --duplicate --too-long --orphan --section --page --help" -- "\${cur}") )
      return 0
      ;;
    crawl)
      case "\${prev}" in
        --level|--coverage|-C)
          COMPREPLY=( $(compgen -W "${levelValues}" -- "\${cur}") )
          return 0
          ;;
      esac
      COMPREPLY=( $(compgen -W "${crawlBashFlags}" -- "\${cur}") )
      return 0
      ;;
    ci)
      case "\${prev}" in
        --fail-on-new)
          COMPREPLY=( $(compgen -W "error warning info" -- "\${cur}") )
          return 0
          ;;
      esac
      COMPREPLY=( $(compgen -W "--website --fail-on-new --max-pages --timeout --json --help" -- "\${cur}") )
      return 0
      ;;
    credits)
      COMPREPLY=( $(compgen -W "--json --upgrade --help" -- "\${cur}") )
      return 0
      ;;
    analyze)
      COMPREPLY=( $(compgen -W "--id --help" -- "\${cur}") )
      return 0
      ;;
    setup)
      COMPREPLY=( $(compgen -W "--yes -y --dry-run --help" -- "\${cur}") )
      return 0
      ;;
    init)
      COMPREPLY=( $(compgen -W "--force --project-name -n --help" -- "\${cur}") )
      return 0
      ;;
    report)
      case "\${prev}" in
        --category)
          COMPREPLY=( $(compgen -W "${categoryValues}" -- "\${cur}") )
          return 0
          ;;
        --group)
          COMPREPLY=( $(compgen -W "${groupValues}" -- "\${cur}") )
          return 0
          ;;
        --severity)
          COMPREPLY=( $(compgen -W "error warning all" -- "\${cur}") )
          return 0
          ;;
        --format|-f)
          COMPREPLY=( $(compgen -W "${formatValues}" -- "\${cur}") )
          return 0
          ;;
        --visibility)
          COMPREPLY=( $(compgen -W "public unlisted private" -- "\${cur}") )
          return 0
          ;;
        --wcag-checklist)
          COMPREPLY=( $(compgen -W "markdown csv" -- "\${cur}") )
          return 0
          ;;
      esac
      COMPREPLY=( $(compgen -W "${reportBashFlags}" -- "\${cur}") )
      return 0
      ;;
    feedback)
      case "\${prev}" in
        --category)
          COMPREPLY=( $(compgen -W "${feedbackCategoryValues}" -- "\${cur}") )
          return 0
          ;;
        --message|-m|--email|--run-id|--website-id)
          return 0
          ;;
      esac
      COMPREPLY=( $(compgen -W "--message -m --category --email --run-id --website-id --json --help" -- "\${cur}") )
      return 0
      ;;
    *)
      if [[ "\${cur}" == -* ]]; then
        COMPREPLY=( $(compgen -W "\${global_opts}" -- "\${cur}") )
      else
        COMPREPLY=( $(compgen -W "\${commands}" -- "\${cur}") )
      fi
      return 0
      ;;
  esac
}

complete -F _squirrel_completions squirrel
`;
}

function generateZshCompletion(): string {
  return `#compdef squirrel
# squirrel zsh completion
# Add to ~/.zshrc: eval "$(squirrel self completion zsh)"

_squirrel() {
  local -a commands self_commands config_commands global_opts

  global_opts=(
    '(-c --config-file)'{-c,--config-file}'[Path to config file]:file:_files -g "*.toml"'
  )

  commands=(
    'setup:Sign in, install the agent skills and pick your defaults'
    'audit:Run audit on a URL'
    'auth:Authentication commands'
    'crawl:Crawl a website (no analysis)'
    'ci:Audit a deployed URL in the cloud and fail on new findings'
    'credits:Show cloud credit balance and pricing'
    'analyze:Run audit rules on stored crawl'
    'pages:List the pages of a stored audit as a table'
    'evidence:Export, verify and replay an audit evidence bundle'
    'init:Initialize squirrel.toml'
    'config:Manage configuration'
    'report:Generate report from audit results'
    'feedback:Send feedback to the team'
    'support:Open and follow support tickets'
    'keys:Manage org API keys'
    'mcp:Run the local MCP server (stdio)'
    'channel:Run the Claude Code channel (stdio)'
    'self:Self-management commands'
    'skills:Manage agent skills'
  )

  auth_commands=(
    'login:Authenticate with squirrelscan'
    'logout:Sign out and revoke token'
    'status:Show authentication status'
    'whoami:Show the active credential (source, scopes, org)'
  )

  support_commands=(
    'new:Open a support ticket'
    'list:List your support tickets'
    'view:Show a ticket thread and mark it read'
    'reply:Add a message to a ticket'
  )

  keys_commands=(
    'create:Mint an org API key for headless / CI use'
    'list:List org API keys'
    'revoke:Revoke an org API key by prefix or id'
  )

  self_commands=(
    'disk:Report what ~/.squirrel is using'
    'install:Bootstrap local installation'
    'update:Check and apply updates'
    'completion:Generate shell completions'
    'doctor:Run health checks'
    'version:Show version information'
    'settings:Manage CLI settings'
    'uninstall:Remove squirrel from the system'
  )

  settings_commands=(
    'show:Show current settings'
    'set:Set a settings value'
  )

  config_commands=(
    'show:Display current configuration'
    'set:Update a configuration value'
    'path:Show config file location'
    'validate:Validate config file'
  )

  skills_commands=(
    'list:List every skill in the catalog and where it is installed'
    'install:Install squirrelscan skills for coding agents'
    'update:Update the installed squirrelscan skills'
    'status:Show installed skill versions and locations'
    'uninstall:Remove the skills squirrelscan installed'
  )

  _arguments -C \\
    \${global_opts} \\
    '1: :->command' \\
    '*:: :->args'

  case $state in
    command)
      _describe 'command' commands
      ;;
    args)
      case $words[1] in
        self)
          case $words[2] in
            completion)
              _values 'shell' 'bash' 'zsh' 'fish'
              ;;
            update)
              _arguments \\
                '--check[Only check for updates]' \\
                '--dismiss[Dismiss update notification]' \\
                '--force[Update even if not a managed install]'
              ;;
            version)
              _arguments '--json[Output as JSON]'
              ;;
            settings)
              case $words[3] in
                show)
                  _arguments \\
                    '--local[Show only local project settings]' \\
                    '--user[Show only user settings]'
                  ;;
                set)
                  _arguments \\
                    '1:key:(channel auto_update skills_auto_update update_check_interval_hours notifications telemetry tips)' \\
                    '2:value:' \\
                    '--local[Set in local project settings]' \\
                    '--user[Set in user settings]'
                  ;;
                *)
                  _describe 'settings command' settings_commands
                  ;;
              esac
              ;;
            uninstall)
              _arguments \\
                '--purge[Also remove settings, credentials, audit data and the cache]' \\
                '--yes[Skip the confirmation prompt]' \\
                '--force[Same as --yes]'
              ;;
            install)
              _arguments \\
                '--bin-dir[Custom bin directory for symlink]:directory:_files -/'
              ;;
            *)
              _describe 'self command' self_commands
              ;;
          esac
          ;;
        config)
          _describe 'config command' config_commands
          ;;
        skills)
          case $words[2] in
            install)
              _arguments \\
                '*--agent[Agent to install for]:agent:(claude agents all)' \\
                '--project[Install into this repo]' \\
                '--dry-run[Show what would change]' \\
                '--all[Install every skill in the catalog]' \\
                '*:skill:(squirrelscan audit-website)'
              ;;
            update)
              _arguments \\
                '--check[Only report; exit 1 when an update is available]' \\
                '--force[Also replace locally edited files]' \\
                '--dry-run[Show what would change]' \\
                '--all[Also install catalog skills not installed yet]' \\
                '--json[Output JSON]' \\
                '*:skill:(squirrelscan audit-website)'
              ;;
            list|status)
              _arguments '--json[Output JSON]'
              ;;
            uninstall)
              _arguments \\
                '*--agent[Agent to remove from]:agent:(claude agents all)' \\
                '--project[Remove from this repo]' \\
                '*:skill:(squirrelscan audit-website)'
              ;;
            *)
              _describe 'skills command' skills_commands
              ;;
          esac
          ;;
        auth)
          case $words[2] in
            login)
              _arguments \\
                '(-d --device-name)'{-d,--device-name}'[Name for this device]:name'
              ;;
            status|whoami)
              _arguments '--json[Output as JSON]'
              ;;
            *)
              _describe 'auth command' auth_commands
              ;;
          esac
          ;;
        channel)
          _arguments \\
            '--interval[Seconds between polls of the cloud feed]:seconds' \\
            '--categories[Comma-separated categories to deliver]:categories'
          ;;
        support)
          case $words[2] in
            new)
              _arguments \\
                '--type[Ticket type]:type:(${ticketTypeValues})' \\
                '(-s --subject)'{-s,--subject}'[Short summary]:subject:' \\
                '(-m --message)'{-m,--message}'[What happened]:message:' \\
                '--run-id[Audit run the ticket is about]:run-id:' \\
                '--rule-id[Rule the ticket is about]:rule-id:' \\
                '--report-id[Report the ticket is about]:report-id:' \\
                '--attach-doctor[Attach self doctor output as diagnostics]' \\
                '--json[Print the result as JSON]'
              ;;
            list)
              _arguments \\
                '--status[Only tickets in this status]:status:(${ticketStatusValues})' \\
                '--limit[How many tickets to show]:limit:' \\
                '--json[Output as JSON]'
              ;;
            view)
              _arguments \\
                '1:ticket ref:' \\
                '--markdown[Print the thread as markdown]' \\
                '--json[Output as JSON]'
              ;;
            reply)
              _arguments \\
                '1:ticket ref:' \\
                '(-m --message)'{-m,--message}'[Your message]:message:' \\
                '--json[Print the result as JSON]'
              ;;
            *)
              _describe 'support command' support_commands
              ;;
          esac
          ;;
        keys)
          case $words[2] in
            create)
              _arguments \\
                '--name[Key name]:name' \\
                '--org[Organization slug or id to mint for]:org' \\
                '--scopes[Comma-separated scopes]:scopes' \\
                '--expires-days[Days until expiry]:days' \\
                '--shell[Append the export line to your shell rc file]' \\
                '--json[Output as JSON]'
              ;;
            list)
              _arguments \\
                '--org[Only show keys for this organization slug or id]:org' \\
                '--json[Output as JSON]'
              ;;
            revoke)
              _arguments \\
                '1:key prefix or id:' \\
                '--org[Only search this organization slug or id]:org' \\
                '--force[Skip confirmation prompt]' \\
                '--json[Output as JSON]'
              ;;
            *)
              _describe 'keys command' keys_commands
              ;;
          esac
          ;;
        audit)
          _arguments \\
            '1:url:_urls' \\
            '(-m --max-pages)'{-m,--max-pages}'[Maximum pages to crawl]:number' \\
            '--max-depth[Maximum crawl depth from the seed]:number' \\
            '--max-duration[Wall-clock budget for the whole audit, in seconds]:seconds' \\
            '--crawl-timeout[Crawl-phase wall-clock backstop, in seconds]:seconds' \\
            '--concurrency[Global crawl worker pool size]:number' \\
            '--per-host[Max concurrent requests per host]:number' \\
            '(-C --coverage --level)--level[Audit level]:level:(${levelValues})' \\
            '(-C --coverage --level)'{-C,--coverage}'[Audit level (old name for --level)]:level:(${levelValues})' \\
            '(-f --format)'{-f,--format}'[Output format]:format:(${formatValues})' \\
            '(-o --output)'{-o,--output}'[Output file path]:file:_files' \\
            '(-r --refresh)'{-r,--refresh}'[Ignore cache, fetch all pages fresh]' \\
            '--fresh-ua[Re-roll the pinned random user-agent]' \\
            '--store-scripts[Keep fetched first-party scripts in the content store]' \\
            '--no-store-scripts[Turn [storage] store_scripts off for this run]' \\
            '--incremental[Re-scan only changed pages via conditional GET (default on)]' \\
            '--content-store[Use this content store file (default is shared by every project)]:file:_files' \\
            '--no-incremental[Fetch every page in full, disabling conditional GET]' \\
            '--resume[Resume interrupted crawl]' \\
            '(-v --verbose)'{-v,--verbose}'[Verbose output]' \\
            '--debug[Enable debug logging]' \\
            '--trace[Enable performance tracing]' \\
            '(-n --project-name)'{-n,--project-name}'[Project name (overrides config and prompts)]:name' \\
            '(-p --publish)'{-p,--publish}'[Publish to a shareable report link (default when signed in)]' \\
            '--no-publish[Skip auto-publishing this run]' \\
            '--ephemeral[Use cloud features for this run only: no dashboard site, no schedule, no publish]' \\
            '--no-ephemeral[Override [cloud] ephemeral = true for this run]' \\
            '--no-ignore[Run without applying the [[ignore]] entries in squirrel.toml]' \\
            '--urls-file[Batch mode: audit every URL in this file (- for stdin)]:file:_files' \\
            '--out-dir[Batch mode: directory for the reports and results.jsonl]:dir:_files -/' \\
            '--retry-failed[Batch mode: run the URLs that failed earlier again]' \\
            '--restart[Batch mode: move the old results.jsonl aside and start over]' \\
            '--url-timeout[Batch mode: hard time limit per URL, in seconds]:seconds' \\
            '--max-urls[Batch mode: most URLs in the file]:count' \\
            '--allow-private-hosts[Batch mode: audit loopback and private hosts]' \\
            '--visibility[Visibility for published reports]:visibility:(public unlisted private)' \\
            '--follow-redirect[Audit where the start URL redirects when that is another site]' \\
            '--no-follow-redirect[Turn [crawler] follow_redirect off for this run]' \\
            '(-y --yes)'{-y,--yes}'[Skip confirmation prompts]' \\
            '--render[Force cloud rendering; your machine still fetches the site]' \\
            '--render-mode[Render strategy; your machine still fetches the site]:mode:(off auto all)' \\
            '--render-cdp[Render pages in a Chrome you run, over the DevTools Protocol]:endpoint:' \\
            '--render-cdp-allow-remote[Allow --render-cdp to name a browser that is not on this machine]' \\
            '--http[Force plain HTTP fetch for this run]' \\
            '--offline[Run offline: no cloud, publishing, telemetry, or requests to other sites (does not imply --passive)]' \\
            '--external-links[Check links to other sites this run, at any level]' \\
            '--no-external-links[Do not check links to other sites this run]' \\
            '--no-internal-links[Do not status-check unfetched internal link targets]' \\
            '--no-classifier[Do not run the page classifier (markup-only link sections)]' \\
            '*--fail-on[Exit 2 when a threshold trips (e.g. score<90, severity>=error)]:expr' \\
            '*'{-H,--header}'[Custom HTTP header on every crawl request, format "Name: Value" (repeatable)]:header' \\
            '--bypass-cache[Send Cache-Control: no-cache on page fetches]' \\
            '*--header-host[Host that also gets the custom headers on page and asset requests (repeatable)]:host' \\
            '*--target-url[Audit exactly this URL and nothing else (repeatable)]:url' \\
            '*--compare-url[With --target-url, also fetch this URL as the comparison set (repeatable)]:url' \\
            '*--rule-include[Only run these rule categories or rules]:pattern' \\
            '*--rule-exclude[Skip these rule categories or rules]:pattern' \\
            '--wcag-level[Only run accessibility rules mapped to a WCAG criterion at or below this level]:level:(A AA AAA)' \\
            '--disable-discovery-probes[Skip the pre-crawl discovery probes (llms.txt, well-known files, swagger.json)]' \\
            '*--discovery-probe-path[Only send the discovery probe for this path (repeatable)]:path' \\
            '(-P --probe)'{-P,--probe}'[Probing intensity]:level:(passive active aggressive)' \\
            '--passive[Probing intensity passive: no probe rules]' \\
            '--aggressive[Probing intensity aggressive: loud probes, can trip a WAF]' \\
            '--probe-budget[Wall-clock cap for all probing (e.g. 30s)]:duration' \\
            '--pentest[Shorthand for --level full --probe aggressive]' \\
            '--summary[Print score, category breakdown, and issue counts only]' \\
            '--include-passed[Also list the rules that passed]' \\
            '--include-info[Also list info checks in the llm format]' \\
            '--full-report[Build the whole report body for a very large crawl]' \\
            '--include-pages[JSON only: list every crawled page with its status and rule count]'
          ;;
        entities)
          _arguments \\
            '1:entity:' \\
            '(-l --list)'{-l,--list}'[List stored audits and their entity counts]' \\
            '--crawl[Crawl ID to read]:id' \\
            '*--type[Only entities of these @types]:type' \\
            '*--page[Only entities declared on pages matching this URL or prefix]:page' \\
            '*--problem[Only entities with these problems]:problem:(${entityProblemValues})' \\
            '(-f --format)'{-f,--format}'[Output format]:format:(${entityFormatValues})' \\
            '(-o --output)'{-o,--output}'[Write to a file instead of stdout]:file:_files' \\
            '*'{-i,--input}'[Read an exported entity map JSON]:file:_files' \\
            '--diff[Compare two audits]'
          ;;
        evidence)
          _arguments \\
            '1:action:(export verify replay)' \\
            '--crawl[Audit id or prefix to export]:id' \\
            '(-o --output)'{-o,--output}'[Directory to write the bundle to]:dir:_files -/' \\
            '--shareable[Redact credentials, cookies and sensitive URL parameters]' \\
            '--json[replay: print the full result as JSON]'
          ;;
        pages)
          _arguments \\
            '*--crawl[Crawl ID to read (twice with --diff)]:id' \\
            '--diff[Compare two audits: pages added, removed and changed]' \\
            '(-f --format)'{-f,--format}'[Output format]:format:(${pagesFormatValues})' \\
            '(-o --output)'{-o,--output}'[Write to a file instead of stdout]:file:_files' \\
            '*--missing[Only pages missing a title, description, h1 or schema]:field:(${pagesMissingValues})' \\
            '*--duplicate[Only pages the audit flags as duplicates]:field:(${pagesDuplicateValues})' \\
            '--too-long[Only pages with a title over 75 or a description over 160 characters]' \\
            '--orphan[Only pages the audit flags as orphans]' \\
            '--section[Only pages under this URL path]:path' \\
            '*--page[Only pages whose URL contains this text]:text'
          ;;
        crawl)
          _arguments \\
            '1:url:_urls' \\
            '(-m --max-pages)'{-m,--max-pages}'[Maximum pages to crawl]:number' \\
            '--concurrency[Global crawl worker pool size]:number' \\
            '--per-host[Max concurrent requests per host]:number' \\
            '(-C --coverage --level)--level[Audit level]:level:(${levelValues})' \\
            '(-C --coverage --level)'{-C,--coverage}'[Audit level (old name for --level)]:level:(${levelValues})' \\
            '(-r --refresh)'{-r,--refresh}'[Ignore cache, fetch all pages fresh]' \\
            '--fresh-ua[Re-roll the pinned random user-agent]' \\
            '--resume[Resume interrupted crawl]' \\
            '--disable-discovery-probes[Skip the pre-crawl discovery probes for this run]' \\
            '*--discovery-probe-path[Only send the discovery probe for this path (repeatable)]:path'
          ;;
        ci)
          _arguments \\
            '1:url:_urls' \\
            '--website[Website id the audit belongs to]:website-id:' \\
            '--fail-on-new[Fail on new findings at or above this severity]:severity:(error warning info)' \\
            '--max-pages[Page limit for the cloud audit]:number' \\
            '--timeout[Minutes to wait for the audit]:minutes' \\
            '--json[Print the result as JSON]'
          ;;
        credits)
          _arguments \\
            '--json[Output as JSON]' \\
            '--upgrade[Open the upgrade page in your browser]'
          ;;
        analyze)
          _arguments \\
            '--id[Crawl ID to analyze]:crawl-id:'
          ;;
        feedback)
          _arguments \\
            '(-m --message)'{-m,--message}'[Feedback text; sends without prompting]:text:' \\
            '--category[Feedback category]:category:(${feedbackCategoryValues})' \\
            '--email[Email the team can reply to]:email:' \\
            '--run-id[Audit run the feedback is about]:run-id:' \\
            '--website-id[Website the feedback is about]:website-id:' \\
            '--json[Print the result as JSON]'
          ;;
        setup)
          _arguments \\
            '(-y --yes)'{-y,--yes}'[Accept every default without asking]' \\
            '--dry-run[Show what setup would do without changing anything]'
          ;;
        init)
          _arguments \\
            '--force[Overwrite existing config]' \\
            '(-n --project-name)'{-n,--project-name}'[Project name]:name'
          ;;
        report)
          _arguments \\
            '1:audit id (UUID or prefix) or domain:' \\
            '(-l --list)'{-l,--list}'[List recent audits]' \\
            '--severity[Filter by severity]:severity:(error warning all)' \\
            '--category[Filter by categories]:category:(${categoryValues})' \\
            '--group[Filter by rule groups]:group:(${groupValues})' \\
            '(-f --format)'{-f,--format}'[Output format]:format:(${formatValues})' \\
            '--diff[Compare against baseline audit]:audit-id:' \\
            '--regression-since[Compare against baseline and show regressions]:audit-id:' \\
            '--allow-cross-site[Allow diff across different base URLs]' \\
            '(-o --output)'{-o,--output}'[Output file path]:file:_files' \\
            '(-i --input)'{-i,--input}'[Load from JSON file]:file:_files -g "*.json"' \\
            '(-p --publish)'{-p,--publish}'[Publish to a shareable report link]' \\
            '--visibility[Visibility when publishing]:visibility:(public unlisted private)' \\
            '--summary[Print score, category breakdown, and issue counts only]' \\
            '--include-passed[Also list the rules that passed]' \\
            '--wcag-checklist[Print only the accessibility checklist]::format:(markdown csv)' \\
            '--include-info[Also list info checks in the llm format]' \\
            '--full-report[Build the whole report body for a very large crawl]' \\
            '--include-pages[JSON only: list every crawled page with its status and rule count]'
          ;;
      esac
      ;;
  esac
}

compdef _squirrel squirrel
`;
}

function generateFishCompletion(): string {
  return `# squirrel fish completion
# Add to ~/.config/fish/completions/squirrel.fish

# Disable file completion by default
complete -c squirrel -f

# Global options (apply to all commands)
complete -c squirrel -s c -l config-file -d "Path to config file" -r

# Top-level commands
complete -c squirrel -n "__fish_use_subcommand" -a setup -d "Sign in, install the agent skills and pick your defaults"
complete -c squirrel -n "__fish_use_subcommand" -a audit -d "Run audit on a URL"
complete -c squirrel -n "__fish_use_subcommand" -a auth -d "Authentication commands"
complete -c squirrel -n "__fish_use_subcommand" -a crawl -d "Crawl a website (no analysis)"
complete -c squirrel -n "__fish_use_subcommand" -a ci -d "Audit a deployed URL in the cloud and fail on new findings"
complete -c squirrel -n "__fish_use_subcommand" -a credits -d "Show cloud credit balance and pricing"
complete -c squirrel -n "__fish_use_subcommand" -a analyze -d "Run audit rules on stored crawl"
complete -c squirrel -n "__fish_use_subcommand" -a pages -d "List the pages of a stored audit as a table"
complete -c squirrel -n "__fish_use_subcommand" -a evidence -d "Export, verify and replay an audit evidence bundle"
complete -c squirrel -n "__fish_seen_subcommand_from evidence" -a "export verify replay"
complete -c squirrel -n "__fish_seen_subcommand_from evidence" -l crawl -d "Audit id or prefix to export"
complete -c squirrel -n "__fish_seen_subcommand_from evidence" -s o -l output -d "Directory to write the bundle to"
complete -c squirrel -n "__fish_seen_subcommand_from evidence" -l shareable -d "Redact credentials, cookies and sensitive URL parameters"
complete -c squirrel -n "__fish_seen_subcommand_from evidence" -l json -d "replay: print the full result as JSON"
complete -c squirrel -n "__fish_use_subcommand" -a init -d "Initialize squirrel.toml"
complete -c squirrel -n "__fish_use_subcommand" -a config -d "Manage configuration"
complete -c squirrel -n "__fish_use_subcommand" -a report -d "Generate report from audit results"
complete -c squirrel -n "__fish_use_subcommand" -a feedback -d "Send feedback to the team"
complete -c squirrel -n "__fish_use_subcommand" -a support -d "Open and follow support tickets"
complete -c squirrel -n "__fish_use_subcommand" -a keys -d "Manage org API keys"
complete -c squirrel -n "__fish_use_subcommand" -a mcp -d "Run the local MCP server (stdio)"
complete -c squirrel -n "__fish_use_subcommand" -a channel -d "Run the Claude Code channel (stdio)"
complete -c squirrel -n "__fish_use_subcommand" -a self -d "Self-management commands"
complete -c squirrel -n "__fish_use_subcommand" -a skills -d "Manage agent skills"

# Auth subcommands
complete -c squirrel -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status whoami" -a login -d "Authenticate with squirrelscan"
complete -c squirrel -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status whoami" -a logout -d "Sign out and revoke token"
complete -c squirrel -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status whoami" -a status -d "Show authentication status"
complete -c squirrel -n "__fish_seen_subcommand_from auth; and not __fish_seen_subcommand_from login logout status whoami" -a whoami -d "Show the active credential (source, scopes, org)"

# Auth login options
complete -c squirrel -n "__fish_seen_subcommand_from auth; and __fish_seen_subcommand_from login" -s d -l device-name -d "Name for this device"

# Auth status options
complete -c squirrel -n "__fish_seen_subcommand_from auth; and __fish_seen_subcommand_from status whoami" -l json -d "Output as JSON"

# Keys subcommands
complete -c squirrel -n "__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from new list view reply" -a new -d "Open a support ticket"
complete -c squirrel -n "__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from new list view reply" -a list -d "List your support tickets"
complete -c squirrel -n "__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from new list view reply" -a view -d "Show a ticket thread and mark it read"
complete -c squirrel -n "__fish_seen_subcommand_from support; and not __fish_seen_subcommand_from new list view reply" -a reply -d "Add a message to a ticket"
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new" -l type -d "Ticket type" -xa "${ticketTypeValues}"
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new" -s s -l subject -d "Short summary" -x
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new reply" -s m -l message -d "Message text" -x
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new" -l run-id -d "Audit run the ticket is about" -x
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new" -l rule-id -d "Rule the ticket is about" -x
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new" -l report-id -d "Report the ticket is about" -x
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new" -l attach-doctor -d "Attach self doctor output as diagnostics"
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from list" -l status -d "Only tickets in this status" -xa "${ticketStatusValues}"
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from list" -l limit -d "How many tickets to show" -x
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from view" -l markdown -d "Print the thread as markdown"
complete -c squirrel -n "__fish_seen_subcommand_from support; and __fish_seen_subcommand_from new list view reply" -l json -d "Output as JSON"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and not __fish_seen_subcommand_from create list revoke" -a create -d "Mint an org API key for headless / CI use"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and not __fish_seen_subcommand_from create list revoke" -a list -d "List org API keys"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and not __fish_seen_subcommand_from create list revoke" -a revoke -d "Revoke an org API key by prefix or id"

# Keys create options
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from create" -l name -d "Key name"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from create" -l org -d "Organization slug or id to mint for"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from list revoke" -l org -d "Organization slug or id to limit to"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from create" -l scopes -d "Comma-separated scopes"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from create" -l expires-days -d "Days until expiry"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from create" -l shell -d "Append the export line to your shell rc file"
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from create list revoke" -l json -d "Output as JSON"

# Channel options
complete -c squirrel -n "__fish_seen_subcommand_from channel" -l interval -d "Seconds between polls of the cloud feed"
complete -c squirrel -n "__fish_seen_subcommand_from channel" -l categories -d "Comma-separated categories to deliver"

# Keys revoke options
complete -c squirrel -n "__fish_seen_subcommand_from keys; and __fish_seen_subcommand_from revoke" -l force -d "Skip confirmation prompt"

# Self subcommands
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a disk -d "Report what ~/.squirrel is using"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a install -d "Bootstrap local installation"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a update -d "Check and apply updates"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a completion -d "Generate shell completions"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a doctor -d "Run health checks"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a version -d "Show version information"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings auth uninstall" -a settings -d "Manage CLI settings"
complete -c squirrel -n "__fish_seen_subcommand_from self; and not __fish_seen_subcommand_from disk install update completion doctor version settings uninstall" -a uninstall -d "Remove squirrel from the system"

# Shell completion options
complete -c squirrel -n "__fish_seen_subcommand_from completion" -a "bash zsh fish" -d "Shell type"

# Skills subcommands
complete -c squirrel -n "__fish_seen_subcommand_from skills; and not __fish_seen_subcommand_from list install update status uninstall" -a list -d "List every skill in the catalog and where it is installed"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and not __fish_seen_subcommand_from list install update status uninstall" -a install -d "Install squirrelscan skills for coding agents"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and not __fish_seen_subcommand_from list install update status uninstall" -a update -d "Update the installed squirrelscan skills"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and not __fish_seen_subcommand_from list install update status uninstall" -a status -d "Show installed skill versions and locations"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and not __fish_seen_subcommand_from list install update status uninstall" -a uninstall -d "Remove the skills squirrelscan installed"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from install uninstall" -l agent -d "Agent: claude, agents or all" -xa "claude agents all"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from install uninstall" -l project -d "This repo's .claude/skills and .agents/skills"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from install update" -l all -d "Install catalog skills: every one (install) or those not installed yet (update)"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from install update" -l dry-run -d "Show what would change, write nothing"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from update" -l check -d "Only report; exit 1 when an update is available"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from update" -l force -d "Also replace locally edited files (backed up first)"
complete -c squirrel -n "__fish_seen_subcommand_from skills; and __fish_seen_subcommand_from list update status" -l json -d "Output JSON"

# Setup options
complete -c squirrel -n "__fish_seen_subcommand_from setup" -s y -l yes -d "Accept every default without asking"
complete -c squirrel -n "__fish_seen_subcommand_from setup" -l dry-run -d "Show what setup would do without changing anything"

# Feedback options
complete -c squirrel -n "__fish_seen_subcommand_from feedback" -s m -l message -d "Feedback text; sends without prompting" -x
complete -c squirrel -n "__fish_seen_subcommand_from feedback" -l category -d "Feedback category" -xa "${feedbackCategoryValues}"
complete -c squirrel -n "__fish_seen_subcommand_from feedback" -l email -d "Email the team can reply to" -x
complete -c squirrel -n "__fish_seen_subcommand_from feedback" -l run-id -d "Audit run the feedback is about" -x
complete -c squirrel -n "__fish_seen_subcommand_from feedback" -l website-id -d "Website the feedback is about" -x
complete -c squirrel -n "__fish_seen_subcommand_from feedback" -l json -d "Print the result as JSON"

# Update options
complete -c squirrel -n "__fish_seen_subcommand_from update" -l check -d "Only check for updates"
complete -c squirrel -n "__fish_seen_subcommand_from update" -l dismiss -d "Dismiss update notification"
complete -c squirrel -n "__fish_seen_subcommand_from update" -l force -d "Update even if not a managed install"

# Version options
complete -c squirrel -n "__fish_seen_subcommand_from version" -l json -d "Output as JSON"

# Settings subcommands
complete -c squirrel -n "__fish_seen_subcommand_from settings; and not __fish_seen_subcommand_from show set" -a show -d "Show current settings"
complete -c squirrel -n "__fish_seen_subcommand_from settings; and not __fish_seen_subcommand_from show set" -a set -d "Set a settings value"

# Settings show options
complete -c squirrel -n "__fish_seen_subcommand_from settings; and __fish_seen_subcommand_from show" -l local -d "Show only local project settings"
complete -c squirrel -n "__fish_seen_subcommand_from settings; and __fish_seen_subcommand_from show" -l user -d "Show only user settings"

# Settings set options
complete -c squirrel -n "__fish_seen_subcommand_from settings; and __fish_seen_subcommand_from set" -a "channel auto_update skills_auto_update update_check_interval_hours notifications telemetry tips" -d "Setting key"
complete -c squirrel -n "__fish_seen_subcommand_from settings; and __fish_seen_subcommand_from set" -l local -d "Set in local project settings"
complete -c squirrel -n "__fish_seen_subcommand_from settings; and __fish_seen_subcommand_from set" -l user -d "Set in user settings"

# Uninstall options
complete -c squirrel -n "__fish_seen_subcommand_from self; and __fish_seen_subcommand_from uninstall" -l purge -d "Also remove settings, credentials, audit data and the cache"
complete -c squirrel -n "__fish_seen_subcommand_from self; and __fish_seen_subcommand_from uninstall" -l yes -d "Skip the confirmation prompt"
complete -c squirrel -n "__fish_seen_subcommand_from self; and __fish_seen_subcommand_from uninstall" -l force -d "Same as --yes"

# Install options
complete -c squirrel -n "__fish_seen_subcommand_from install" -l bin-dir -d "Custom bin directory for symlink"

# Config subcommands
complete -c squirrel -n "__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from show set path validate" -a show -d "Display current configuration"
complete -c squirrel -n "__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from show set path validate" -a set -d "Update a configuration value"
complete -c squirrel -n "__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from show set path validate" -a path -d "Show config file location"
complete -c squirrel -n "__fish_seen_subcommand_from config; and not __fish_seen_subcommand_from show set path validate" -a validate -d "Validate config file"

# Config set options
complete -c squirrel -n "__fish_seen_subcommand_from config; and __fish_seen_subcommand_from set" -l dry-run -d "Preview change without writing"

# Audit options
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s m -l max-pages -d "Maximum pages to crawl"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l max-depth -d "Maximum crawl depth from the seed"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l max-duration -d "Wall-clock budget for the whole audit, in seconds"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l urls-file -r -d "Batch mode: audit every URL in this file"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l out-dir -r -d "Batch mode: directory for reports and results.jsonl"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l retry-failed -d "Batch mode: run failed URLs again"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l restart -d "Batch mode: start the results file over"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l url-timeout -r -d "Batch mode: time limit per URL, in seconds"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l max-urls -r -d "Batch mode: most URLs in the file"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l allow-private-hosts -d "Batch mode: audit loopback and private hosts"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l crawl-timeout -d "Crawl-phase wall-clock backstop, in seconds"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l concurrency -d "Global crawl worker pool size"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l per-host -d "Max concurrent requests per host"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l level -a "${levelValues}" -d "Audit level"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s C -l coverage -a "${levelValues}" -d "Audit level (old name for --level)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s f -l format -a "${formatValues}" -d "Output format"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s o -l output -d "Output file path"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s r -l refresh -d "Ignore cache, fetch all pages fresh"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l fresh-ua -d "Re-roll the pinned random user-agent"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l store-scripts -d "Keep fetched first-party scripts in the content store"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-store-scripts -d "Turn [storage] store_scripts off for this run"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l incremental -d "Re-scan only changed pages via conditional GET (default on)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l content-store -r -d "Use this content store file (default is shared by every project)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-incremental -d "Fetch every page in full, disabling conditional GET"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l resume -d "Resume interrupted crawl"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s v -l verbose -d "Verbose output"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l debug -d "Enable debug logging"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l trace -d "Enable performance tracing"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s n -l project-name -d "Project name (overrides config and prompts)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s p -l publish -d "Publish to a shareable report link (default when signed in)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-publish -d "Skip auto-publishing this run"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l ephemeral -d "Use cloud features for this run only: no dashboard site, no schedule, no publish"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-ephemeral -d "Override [cloud] ephemeral = true for this run"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-ignore -d "Run without applying the [[ignore]] entries in squirrel.toml"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l visibility -a "public unlisted private" -d "Visibility for published reports"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l follow-redirect -d "Audit where the start URL redirects when that is another site"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-follow-redirect -d "Turn [crawler] follow_redirect off for this run"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s y -l yes -d "Skip confirmation prompts (cloud credit spend)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l render -d "Force cloud rendering; your machine still fetches the site"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l render-mode -a "off auto all" -d "Render strategy; your machine still fetches the site"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l render-cdp -r -d "Render pages in a Chrome you run, over the DevTools Protocol"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l render-cdp-allow-remote -d "Allow --render-cdp to name a browser that is not on this machine"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l http -d "Force plain HTTP fetch for this run"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l offline -d "Run offline: no cloud, publishing, telemetry, or requests to other sites (does not imply --passive)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l external-links -d "Check links to other sites this run, at any level"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-external-links -d "Do not check links to other sites this run"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-internal-links -d "Do not status-check unfetched internal link targets"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l no-classifier -d "Do not run the page classifier (markup-only link sections)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l fail-on -d "Exit 2 when a threshold trips (e.g. score<90, severity>=error)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s H -l header -d "Custom HTTP header on every crawl request, format \\"Name: Value\\" (repeatable)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l bypass-cache -d "Send Cache-Control: no-cache on page fetches"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l header-host -d "Host that also gets the custom headers on page and asset requests (repeatable)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l target-url -r -d "Audit exactly this URL and nothing else (repeatable)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l compare-url -r -d "With --target-url, also fetch this URL as the comparison set (repeatable)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l rule-include -d "Only run these rule categories or rules"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l rule-exclude -d "Skip these rule categories or rules"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l wcag-level -x -a "A AA AAA" -d "Only run accessibility rules mapped to a WCAG criterion at or below this level"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l disable-discovery-probes -d "Skip the pre-crawl discovery probes (llms.txt, well-known files, swagger.json)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l discovery-probe-path -r -d "Only send the discovery probe for this path (repeatable)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -s P -l probe -a "passive active aggressive" -d "Probing intensity"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l passive -d "Probing intensity passive: no probe rules"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l aggressive -d "Probing intensity aggressive: loud probes, can trip a WAF"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l probe-budget -d "Wall-clock cap for all probing (e.g. 30s)"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l pentest -d "Shorthand for --level full --probe aggressive"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l summary -d "Print score, category breakdown, and issue counts only"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l include-passed -d "Also list the rules that passed"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l include-info -d "Also list info checks in the llm format"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l full-report -d "Build the whole report body for a very large crawl"
complete -c squirrel -n "__fish_seen_subcommand_from audit" -l include-pages -d "JSON only: list every crawled page with its status and rule count"

# Entities options
complete -c squirrel -n "__fish_seen_subcommand_from entities" -s l -l list -d "List stored audits and their entity counts"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -l crawl -d "Crawl ID to read"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -l type -d "Only entities of these @types"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -l page -d "Only entities declared on pages matching this URL or prefix"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -l problem -x -a "${entityProblemValues}" -d "Only entities with these problems"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -s f -l format -x -a "${entityFormatValues}" -d "Output format"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -s o -l output -d "Write to a file instead of stdout"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -s i -l input -d "Read an exported entity map JSON"
complete -c squirrel -n "__fish_seen_subcommand_from entities" -l diff -d "Compare two audits"

# Pages options
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l crawl -d "Crawl ID to read (twice with --diff)"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l diff -d "Compare two audits: pages added, removed and changed"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -s f -l format -x -a "${pagesFormatValues}" -d "Output format"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -s o -l output -d "Write to a file instead of stdout"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l missing -x -a "${pagesMissingValues}" -d "Only pages missing a title, description, h1 or schema"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l duplicate -x -a "${pagesDuplicateValues}" -d "Only pages the audit flags as duplicates"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l too-long -d "Only pages with a title over 75 or a description over 160 characters"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l orphan -d "Only pages the audit flags as orphans"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l section -d "Only pages under this URL path"
complete -c squirrel -n "__fish_seen_subcommand_from pages" -l page -d "Only pages whose URL contains this text"

# Ci options
complete -c squirrel -n "__fish_seen_subcommand_from ci" -l website -x -d "Website id the audit belongs to"
complete -c squirrel -n "__fish_seen_subcommand_from ci" -l fail-on-new -x -a "error warning info" -d "Fail on new findings at or above this severity"
complete -c squirrel -n "__fish_seen_subcommand_from ci" -l max-pages -x -d "Page limit for the cloud audit"
complete -c squirrel -n "__fish_seen_subcommand_from ci" -l timeout -x -d "Minutes to wait for the audit"
complete -c squirrel -n "__fish_seen_subcommand_from ci" -l json -d "Print the result as JSON"

# Credits options
complete -c squirrel -n "__fish_seen_subcommand_from credits" -l json -d "Output as JSON"
complete -c squirrel -n "__fish_seen_subcommand_from credits" -l upgrade -d "Open the upgrade page in your browser"

# Crawl options
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -s m -l max-pages -d "Maximum pages to crawl"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l concurrency -d "Global crawl worker pool size"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l per-host -d "Max concurrent requests per host"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l level -a "${levelValues}" -d "Audit level"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -s C -l coverage -a "${levelValues}" -d "Audit level (old name for --level)"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -s r -l refresh -d "Ignore cache, fetch all pages fresh"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l fresh-ua -d "Re-roll the pinned random user-agent"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l resume -d "Resume interrupted crawl"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l disable-discovery-probes -d "Skip the pre-crawl discovery probes for this run"
complete -c squirrel -n "__fish_seen_subcommand_from crawl" -l discovery-probe-path -r -d "Only send the discovery probe for this path (repeatable)"

# Analyze options
complete -c squirrel -n "__fish_seen_subcommand_from analyze" -l id -d "Crawl ID to analyze"

# Init options
complete -c squirrel -n "__fish_seen_subcommand_from init" -l force -d "Overwrite existing config"
complete -c squirrel -n "__fish_seen_subcommand_from init" -s n -l project-name -d "Project name"

# Report options
complete -c squirrel -n "__fish_seen_subcommand_from report" -s l -l list -d "List recent audits"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l severity -a "error warning all" -d "Filter by severity"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l category -a "${categoryValues}" -d "Filter by categories (comma-separated)"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l group -a "${groupValues}" -d "Filter by rule groups (comma-separated)"
complete -c squirrel -n "__fish_seen_subcommand_from report" -s f -l format -a "${formatValues}" -d "Output format"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l diff -d "Compare against baseline audit"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l regression-since -d "Compare against baseline and show regressions"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l allow-cross-site -d "Allow diff across different base URLs"
complete -c squirrel -n "__fish_seen_subcommand_from report" -s o -l output -d "Output file path"
complete -c squirrel -n "__fish_seen_subcommand_from report" -s i -l input -d "Load from JSON file"
complete -c squirrel -n "__fish_seen_subcommand_from report" -s p -l publish -d "Publish to a shareable report link"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l visibility -a "public unlisted private" -d "Visibility when publishing"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l summary -d "Print score, category breakdown, and issue counts only"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l include-passed -d "Also list the rules that passed"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l wcag-checklist -a "markdown csv" -d "Print only the accessibility checklist"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l include-info -d "Also list info checks in the llm format"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l full-report -d "Build the whole report body for a very large crawl"
complete -c squirrel -n "__fish_seen_subcommand_from report" -l include-pages -d "JSON only: list every crawled page with its status and rule count"
`;
}

/**
 * Get installation instructions for a shell
 */
export function getInstallInstructions(shell: Shell): string {
  switch (shell) {
    case "bash":
      return `# Add to ~/.bashrc:
eval "$(squirrel self completion bash)"

# Or save to a file:
squirrel self completion bash > ~/.local/share/bash-completion/completions/squirrel`;

    case "zsh":
      return `# Add to ~/.zshrc:
eval "$(squirrel self completion zsh)"

# Or save to a file (ensure fpath includes this directory):
squirrel self completion zsh > ~/.zfunc/_squirrel`;

    case "fish":
      return `# Save to fish completions directory:
squirrel self completion fish > ~/.config/fish/completions/squirrel.fish`;
  }
}

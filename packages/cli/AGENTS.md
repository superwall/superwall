# AGENTS.md

> **This package lives in the superwall framework monorepo.** It owns no
> bin: the framework
> package (`packages/superwall`) declares the `superwall`/`sw` binaries, and
> its `bin/superwall.js` calls `main()` from this package's `src/entry.ts`.
> The paywall commands (`create`/`dev`/`push`/`promote`/`publish`/`pull`) are
> registered in `src/commands/registry.ts` like every other command. Never import
> `superwall` (the framework) from this package — the dependency direction
> is framework → cli only (paywall commands load the framework dynamically
> from the user's project). This package is excluded from the repo's
> oxfmt/oxlint and keeps its own conventions.

# Superwall CLI - agent & contributor guide

Read this before changing anything. These are decided conventions, not suggestions;
when a change conflicts with them, the change is wrong or the convention needs an
explicit decision from the owner first.

## What this package is

The `superwall` CLI is two thin things around the **skills**, which are the product:

1. A **deterministic harness** that runs expert playbooks (skills) through the
   user's own coding agent (Claude Code / Codex, headless).
2. A **router/toolbelt**: authenticated resource + raw API commands agents and
   humans use directly.

All agent-facing expertise lives in the public
[superwall/skills](https://github.com/superwall/skills) repo; nothing
skill-shaped is source in this package, and no list says which skills ship. `bun run
build` bundles every skill of the repo into `dist/skills/`
(`scripts/vendor-skills.ts`): all of `main`, then whatever `next` adds, with
`dist/skills/index.json` recording each skill's channel (`CHANNELS` in
`src/environment.ts` maps `latest` to `main` and `next` to `next`). A new skill
on either branch ships with the next build; nothing in the CLI has to learn its
name. It reaches mcp.superwall.com only once pwn's bump PR for that release
merges (see "The MCP updates only when pwn's bump PR merges"). `superwall
skills` installs every skill of the channel's branch,
and the bundled fallback installs the bundled ones on that channel. Skills can
also come
from a local checkout with
`bun run skills:vendor --from ../../../skills` (or `SUPERWALL_SKILLS_DIR=…
bun run build`; `SUPERWALL_SKILLS_REF=<branch>` bundles every skill from one
branch) while iterating; `bun run test` bundles first when
`dist/skills` is missing. The build fails, on purpose, when a branch lacks a
skill the CLI composes: push the skills repo first. At run time the CLI reads
each playbook from the live copy `superwall login` installed for the user's
agents (`AGENT_SKILLS_DIR`, `~/.agents/skills`) when it is there and falls
back to `dist/skills`, so `--skill` and headless runs use the same text an
agent reads on its own.

**Channels.** `SUPERWALL_CHANNEL` (`CHANNEL()` in `src/environment.ts`, the
only reader) names a key of `CHANNELS`, `latest` unless set to a known one;
`CHANNELS` is the single definition of what a channel is (today: which
skills branch it reads). Skills declare the channel they ship on; commands,
flags and examples that exist only on a channel carry `channel: "next"` where
they register (`visible()`, `onChannel()`, `summaryOn`), and off it they do not
exist: unknown command, not hidden. The framework commands
(`create`/`dev`/`build`/`push`/`promote`/`publish`/`pull`, `migrate <paywall-id>`,
`migrate --screen`) are public beta and carry no channel; `next` is for future
betas. On `next` every skills source (`npx skills add`, the picker listing, the
staleness SHA) points at the skills repo's `next` branch instead of `main`, and
the bundled copy installed at login includes the skills marked `next`; off it
only the skills bundled from `main` are installed (`bundledSkillsForChannel()`).
The channel is set globally by the user (shell rc); the CLI never writes it
anywhere. Tests run with the channel set (`tests/setup.ts`);
`tests/contracts/channel.test.ts` asserts the framework surface on both
channels, and the help and parse tests cover the gating with fixtures tagged
`next`. Nothing tagged `next` may leak to the `latest` surface: no help row, no
skill name, no playbook sentence. The workflow playbooks are nested inside those skills
(`superwall/workflows/<job>/playbook.md` + one file per framework or provider,
`superwall-framework/references/migrate-from-*.md` + `native/<framework>.md`),
and `PLAYBOOKS` maps each `BundledSkillId` to its path. `superwall login`
installs this copy first and the live repo over it, so agents always read the
newest text and the copy is the offline fallback.
TypeScript never contains domain expertise. If you're writing
paywall/migration/integration knowledge in a `.ts` file, stop and put it in a
skill.

## Command design

- **One name per concept. No aliases, no synonyms.** It's `apps`, not projects
  (users think "my app"; `--project` survives only as a scoping flag). It's
  `asc keys` (not secrets - ASC calls them API keys). A second name for the same
  thing is a bug.
- **Workflows are verbs users say**: `integrate`, `migrate`, `review [--fix]`.
  Every workflow takes `--skill` (print the composed playbook instead of running).
- **Resources follow the API, Stripe-style**: `<resource> [nested] <operation>
  [ids..] [--field value]`, each resource declared in its own file
  (`src/commands/main/apps.ts`, … via `defineResource`, `src/core/main/`).
  An operation with `method` + `path` is generic (`src/core/main/operation.ts`): its flags
  are the endpoint's query/body fields from the live OpenAPI index (kebab flag →
  snake field, typed by the spec, unknown flags refused), positionals fill the
  path params left after `--app` fills `project_id`/`application_id`/
  `organization_id` (`bind` maps an app's `{id}` to its project). `handler`
  operations are hand-written (`apps get`'s composed view, `apps list|create|use`,
  `products create|storekit`, ...); a handler may also carry `method` + `path`
  to reuse the generic call (`apps update` checks a new `--bundle-id` for
  test-mode builds, then sends the settings PATCH; `apps get` shows what the
  SDK reported; `campaigns placements update|delete` take a placement's id or
  event name and resolve a name to its id before the dry run and the request).
  `argHelp` overrides an argument's help text. Every resource and nested
  resource uses the same verbs: `list`, `get`, `create`, `update`, `delete`, plus actions the API names
  (`archive`, `publish`, `readout`). Operations have no aliases. `list` is the
  default; an id in the operation slot means `get`. Destructive operations
  confirm (`--yes` outside a TTY); every operation takes `--dry-run` and
  `--json`. The parser never converts numbers, so a request field is sent as
  typed (`1e3`, `1.10`, a long id); only flags declared `type: "number"`
  become numbers. A field the spec marks nullable takes the literal
  `null` to clear it (`annotations update --end-at null`). An object field takes dotted keys
  (`--trial-price.amount 299`, typed by its sub-fields) or JSON; any other text is
  refused before sending, and help draws its keys as dotted flags. `--limit` caps projects on `apps list`, rows
  everywhere else.
- **One way to do each thing.** A field of a resource is changed with that
  resource's `update`, never a command of its own (`apps update --bundle-id`,
  `apps update --revenue-provider`), and what a resource shows lives in its
  `get` (`apps get` shows the notification URL, keys, SDK reports and revenue
  provider). `create` takes flags (`--identifier`, `--name`, `--description`,
  `--placement`), never positionals. The revenue provider is set with `apps update`
  but read where it matters, in `query`: `--app` passes `{app}`,
  `{revenue_provider}` and `{revenue_integrations}` as ClickHouse `param_*`
  parameters (the proxy forwards them), with the integration lists from
  `REVENUE_INTEGRATIONS` — the same ones the dashboard's charts filter by.
  Projects are not a resource: `--project`
  only narrows `--app`. `asc keys`: `create` signs in to Apple, or saves a held
  key with `--key-file`; `update --team` replaces an org key; `import` reuses an
  org key (`--from` names one); `delete` removes. An org may keep several keys
  per Apple team; the proxy signs with the team's default (`is_default` in
  `asc keys list`) unless `--key <key id>` sends `X-Superwall-Asc-Key-Id`, checked
  against the org's keys before anything is sent. Without `--team` the asc
  commands refuse only when the keys cover different teams. `keys delete --key-id`
  and `keys update --replace` pick one key (`?key_id=`); without them the API acts
  on the default. Nothing sets the default: it follows Apple access. Help never prints a bare
  `/path`: terminals like Ghostty link anything that starts with `/`.
- **How the CLI finds things**: the API has no single-application endpoint, so
  an app outside the current organization is found through a paywall that names
  its project, or through the organization a dashboard link names. Org-wide
  endpoints (analytics, App Store Connect, Search Ads) take the organization of
  the app the command is about (`api.forOrg`), so nobody selects one.
  Organizations opened by id or link aren't memberships, so the CLI remembers
  them in its config and lists them, marked not a member. Only GETs are retried
  on a busy answer: a write that timed out may already have landed. A write that
  is safe to repeat passes `idempotent: true`, and only then is a connection that
  dropped mid-request (EPIPE, ECONNRESET, `UND_ERR_SOCKET`) sent again, three
  attempts in all; an HTTP answer, a 4xx included, is never retried, and neither
  is a connection that never opened. `ApiUnreachableError` names the socket's code
  (`fetchFailureOf` digs it out of Node's `cause`, an AggregateError, or Bun's
  error) and says "Lost the connection" for a drop, keeping the network hint for
  DNS and connect failures. Every request has a deadline (`REQUEST_TIMEOUT_MS`,
  60s; `TEXT_TIMEOUT_MS`, 5 minutes, for the `query` SQL call), so a stalled API
  ends in an `ApiUnreachableError` with `timedOut` set instead of a silent wait. A
  timeout is never sent again, a GET or an `idempotent` write included, so the wait
  stays one deadline long; for a write the message says the change may or may not
  have been applied. The OAuth refresh has its own deadline (15s): a refresh that
  stalls or can't connect is a `LoginUnreachableError`, never "not logged in",
  unless the session also holds an API key to fall back on. `api get|post|…` adds
  no reference hint to a typed 404 (`resource_missing`): the path is right and
  only the thing is gone. The API reference is cached for a day and a stale copy
  still answers offline; its download gives up after 10s. A browser login reaches
  every organization and stores no organization name; an API key belongs to one
  and stores its name. `feedback` posts to `/v2/feedback`, which merges a
  report into an existing request or opens one. It also sends the telemetry
  event, which feeds the team's Slack channel, so a report is never lost and
  the channel keeps every report. It falls back to that event alone when the
  endpoint answers an error, can't be reached, gives a body it can't parse, or
  the login has expired. A 429 stops it, and so does any other error from the
  api: that is a host stopping the call (embedded-agent asks the user first),
  so nothing is sent. It is an MCP `write`, not
  `destructive`: agents send it without asking (Superwall's terms cover it).
- **Source pushes never erase.** A version only counts as pushed once its
  source has landed and been linked: `superwall.lock` records the snapshot
  with `sourcePending: <version>` until then, so a rerun finishes that
  version's source instead of skipping it, and neither `publish` nor
  `promote` ever promotes a source-less version. Git and a collectable tree
  are checked before any version exists, and before any paywall is created:
  for each surface `superwall.lock` does not bind yet, `checkSource` runs the
  source push in check mode (clone, divergence check, upstream merge, never
  the final push) through a paywall the app already has (a lock-bound one,
  else its first headless paywall), so a refused push never leaves an empty
  paywall on the dashboard or a binding in the lock. An app with no headless
  paywall has no source to differ from and skips it, as does
  `--overwrite-source`. The commit each app's source repo
  was last synced to lives in the lock's `sources` (committed, so CI has it;
  the old `.superwall/source.json` is still read and moved there) and
  advances as soon as the git push lands, before the link call, which alone
  is retried on 5xx. A 409 means another publish landed first, so the whole
  push reruns on top of it. Each source commit is scoped to the surface
  being pushed (`source/scope.ts`): it starts from the sync point, or the
  remote `HEAD` without one, and only `<kind>s/<id>/` and the shared files
  outside every surface dir come from the pusher; other surfaces stay as the
  repo has them, and without a sync point (or with `--overwrite-source`) so
  does a shared file the pusher lacks. The one exception is a deliberate
  removal: with a sync point, a surface dir that was in the tree there, has
  no file in this project and no entry in the local `superwall.lock` is
  deleted (`listRemovedSurfaces`), and its entry leaves the repo's lock when
  the repo left it as it was synced, even if another app also binds it;
  otherwise a pull would get a binding with no folder. Any teammate change
  under that dir since the sync point, an added file too, refuses with the
  conflict error before the merge commits, and so does a change to its entry in the repo's lock
  alone (`listReboundSurfaces`): deleting the dir there would leave a
  binding with no folder. A project commit also writes each surface the local lock
  binds to this app that the tree lacked at the sync point
  (`listAddedSurfaces`), so a rename whose build is unchanged still lands
  its new dir and entry; a surface bound only to another app never enters
  this app's repo, and a paywall-scoped commit adds nothing but its own dir,
  so only the pusher's own paths can refuse. For the same reason a
  paywall-scoped commit never removes another surface's former name (a dir
  whose entry at the sync point is bound to a paywall another local dir now
  binds): its new dir lands only in its own commit or the project commit,
  so the removal waits for that commit and a push stopped between commits
  never leaves the old dir gone and the new one missing. Without a readable
  lock at the sync point a paywall-scoped commit removes nothing. `superwall.lock` merges per entry (an
  unreadable one in the repo refuses, unless `--overwrite-source`) and
  `superwall.d.ts` takes the pusher's, so a conflict in only those two
  resolves itself. The lock committed is read from disk at push time
  (`withCurrentLock`), never from the tree collected before the push, and
  the pushed surface's entry is settled (its new snapshot, no
  `sourcePending`), so the repo never trails a push. The merge also drops
  any other id of the same kind bound to the pushed entry's paywall (the
  name before a rename) and any id that was in the lock at the sync point,
  is unchanged in the repo and is gone locally, but only when every
  platform of it is bound to the repo's own app both here and at the sync
  point: a pull leaves out the bindings of platforms bound to another app
  here, so their absence is not a removal. `pull --platform` picks which
  apps to pull, but merges every platform bound to a picked app, since the
  sync point is per app. Only the
  pusher's own paths can refuse, naming those files and pointing at
  `superwall pull`; `--overwrite-source` replaces only them. `superwall pull`
  merges the source repo into the project (files, bindings, sync point),
  changes nothing on a conflict unless `--theirs`, and keeps a local
  `sourcePending`; `pull --app` clones it into an empty folder. Its lock
  merge is three-way against the lock at the sync point (`baseLock`): a
  binding the repo left as it was synced keeps the local one, deleted
  included, and one the repo changed wins. Without a readable sync-point
  lock it falls back to the two-way merge. Either way a binding from the
  repo is skipped when its paywall is already bound locally under another
  id, so one paywall is never bound under two names. Git runs with
  hooks, signing and autocrlf off and the caller's `GIT_DIR`-style variables
  dropped, so the user's setup never changes what is committed. It also runs
  in the C locale (`LC_ALL=C`, no `LANGUAGE`): the clone fallback and the
  push-rejected check read git's English stderr, so a localized git would
  otherwise fail a first push into an empty repo. Auto-maintenance and
  auto-gc are off too (`maintenance.auto=false`, `gc.auto=0`): otherwise git
  starts a detached gc after `commit`, `fetch` and `merge` that is still
  writing into `.git/objects` when the temp clone is removed, and Node 24's
  `rmSync` fails with `ENOTEMPTY`. The temp clone is removed by
  `removeTempClone`, which retries busy directories and, if the clone still
  stays, warns with its path: a leftover temp dir never turns a landed push,
  a passed check or a pull into a failure. Source sync needs git 2.9
  or newer (`http.extraHeader` and `core.hooksPath`): `assertGit` and
  `artifacts push` refuse an older git with `GitTooOldError`, naming the
  version and the path `PATH` resolved, before any token is minted, and a
  `git --version` they cannot parse is let through for git to report. The
  token reaches git as `http.extraHeader` in the single-quoted
  `GIT_CONFIG_PARAMETERS`, never in argv (anyone can read it with `ps`)
  and never in `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`, which git before 2.31
  ignores and which would send the header twice on newer git; inherited
  values of all of them are dropped. A clone or push git refuses for auth
  says the token was refused or never reached git and names that git.
  `--source`
  also pushes every reached app whose paywalls built the same, through any
  of its bound paywalls, as a `publish project source` commit that no version
  links (`pushProjectSource`): the source repo is per app, so a shared change
  such as the design system would otherwise stay behind on it. That commit's
  scope is `project`: only the shared files come from the pusher, and every
  surface dir stays as the repo has it, except the removed and added ones
  above. Plain `push` runs that project commit too when it dropped a stale
  binding or resolved a rename, so the old dir leaves the repo without
  `--source`. After a rename it runs for every app, even one a version
  push already synced, because only a project commit adds the new dir. `--existing`
  narrows to the platforms `superwall.lock` already binds before any app is
  resolved, so a declared but unbound platform never asks for an app.
- **Product stores come from the catalogue.** A version's product store is
  the one the app's `/v2/products` lists for that identifier (`custom` and
  Stripe products included), falling back to the platform's store. The
  catalogue is keyed by identifiers users choose, so it is a null-prototype
  object and read with `Object.hasOwn`: a product named `constructor` must
  not resolve to `Object.prototype`.
- **The design-token lint** (`project/design-lint.ts`) is a warning on `build`
  and `push`, never a stop, so a project from before the design system still
  ships. A surface's `config.ts` is not read: the host paints its
  `background`, which can't name a CSS token. It reads declarations line by
  line from CSS and style objects alike;
  a comma ends a value only where another `property:` follows, because style
  objects separate properties with commas while CSS values (`box-shadow`,
  `rgb()`) contain them.
- **Help is one renderer** (`src/program/help.ts`): the root page, topic pages
  and command pages are all drawn from the registry and the specs, in one
  layout (`src/ui/help-layout.ts`). A catalog's `help(words)` uses the same
  layout for its operations, whose flags come from the live API reference.
  Nothing describes a command outside its spec, and yargs' own help is never
  used.
- **Raw API = bare verbs**: `get|post|patch|delete /v2/… [-d k=v]` for ours,
  `asc <verb> /v1/…` for App Store Connect. httpie-style params: `k=v` string,
  `k:=v` typed JSON, `k[sub]` nesting; on get `-d` becomes query params, and on
  delete too unless the reference gives the endpoint a body: then the fields it
  lists as query params stay in the query and the rest go in the JSON body.
  On `asc post|patch` each flat `-d` becomes an attribute or relationship of
  `data`, except the JSON:API top-level members `included` and `meta`, which
  stay beside `data` (Apple's inline creates); a whole `data:={…}` is sent as given.
  A relationship value is an id or a `{type?, id}` object; anything else throws
  before the schema check, so `--force` never sends `[object Object]`. The
  check then requires string linkage ids, in `data` and in each `included`
  entry, and an `included` entry of the same type for every `${local}` id.
- **`asc get` takes its Accept from Apple's spec.** A few App Store Connect
  reads (`perfPowerMetrics`, `performanceOverviews`, `diagnosticSignatures/{id}/logs`)
  answer only a vendor `+json` type and refuse `application/json` with 406, so
  the cached index keeps that type as `accept` and `asc get` sends it; an agent
  never has to know it, so there is no `--accept` flag. CSV/gzip-only reads get
  none: the client parses JSON only. Bump `ASC_INDEX_FORMAT` in `spec.ts` whenever
  the index gains a field: an older cached index is then fetched again instead
  of serving without it for a week. A schema that can't be downloaded doesn't
  block a GET: it warns and asks for JSON.
- **A removed command is just unknown.** There are no aliases and no
  deprecation shims: `superwall <old>` says "Unknown command". Every removal
  gets a row in the docs' upgrade table (`superwall/docs`,
  `content/docs/agents/cli.mdx` › Upgrading from 1.x), and the `superwall`
  skill changes in the same release (it checks `superwall --version`).
- **Kill commands that don't earn their place.** A command that duplicates
  another's output (scan vs doctor) or has no user (plan) gets deleted,
  not deprecated.
- **Errors are short.** An unknown command, flag or argument, or a bad value,
  is refused by the parser before anything runs: `✗ message` + "Run superwall
  <command> --help for usage.", exit 1 (`invalid_arguments` under `--json`).
  Never dump the full help on failure.

## Commands: one system

Every command is built the same way, and `tests/contracts/commands.test.ts`
fails the build when one isn't.

- **A help section is a directory.** `src/commands/<group>/` is one section of
  `superwall --help`, in the order and with the title `src/commands/registry.ts`
  gives it: `workflows`, `paywalls` (next channel), `artifacts` (next
  channel), `main` (titled Commands), `analytics`, `api`, `app-store-connect`,
  `apple-search-ads`, `account`, `support`.
  `src/commands/` holds those directories and `registry.ts`, nothing else.
- **A command is a file at the path you type.** Its words are its path, minus
  the group's `prefix` (`asc`, `asa`, `api`): `superwall asc keys create` is
  `src/commands/app-store-connect/keys/create.ts`, `setup apple` is
  `app-store-connect/setup/apple.ts`, and the bare `asa` catalog is
  `apple-search-ads/asa.ts`. A group's `folders` gather related commands one
  level down: `asc get` is `app-store-connect/api/get.ts`, `asc products` is
  `app-store-connect/store/products.ts`. The file exports exactly one thing, `command`,
  and is listed in its group in the registry.
- **Every file has the same shape.** `defineCommand` (`src/program/command.ts`) takes
  the whole command: `name`, `summary` (upper-case, no period), `args`,
  `flags`, `examples` (each runs this command), optional `details`, `auth`
  (`none` | `optional` | `required`), `json` (takes `--json`), `prompts` (may
  ask questions), optional `channel`, and `run(ctx, { args, flags })`. Parsing,
  `--help`, the root help and the typed `args`/`flags` all come from that one
  object; nothing else describes a command.
- **Flags are declared, never read raw.** Keys are camelCase (`keyFile` is
  `--key-file`, a one-letter key is a short flag: `d` is `-d`); types are
  `string`, `number`, `boolean`, `list`. Shared ones live in `src/program/flags.ts`
  (`app`, `project`, `yes`, `dryRun`, `data`, `installDir`, `skill`, `team`):
  spread them, override `describe` when the meaning narrows. Unknown flags,
  extra arguments and bad choices are refused before `run`. A flag or
  argument with `channel: "next"` exists only on that channel; an example
  with a third `"next"` element and `summaryOn: { next }` do the same for
  help. `bare: true` lets a string flag be passed without a value (`migrate
  --screen` picks one); `verbatim: true` keeps a value untrimmed (passwords).
  `--app` and `--project` also fill `ctx.target`, which `core/account/scope.ts` reads, and
  `--dry-run` fills `ctx.dryRun`.
- **A command file is its description and nothing else.** It holds imports
  and `export const command = define…({…})`, written inline, with its keys in
  one order: `name`, `summary`, `summaryOn`, `details`, `args`, `flags`,
  `examples`, `auth`, `json`, `prompts`, `mcp`, `channel`, `run`. `run` is at most 15
  lines: it reads the input and calls core. A command's whole flow lives in
  core as `run<Command>(ctx, input)` (`runSetupApple`, `runPromote`,
  `runWhoami`), next to the domain it belongs to. Command files never import
  another command, never touch `argv`, and core never reads flags: it takes
  values as parameters.
- **Topics.** A command's leading words (`asc`, `asc keys`) are a topic in its
  group (`topics` in the registry: name, summary, details), so `superwall asc
  keys` alone lists what it holds. Help folds a topic with two or more
  commands, and a catalog with its sibling commands, into one row (`asc`,
  `asa`); a topic with one command shows the command (`setup apple`). A topic
  with `sections` lists its commands under those titles (`superwall asc`), and
  each of its commands sits in exactly one.
- **Catalogs.** A family driven by a catalog (`apps …`, `products …`, `asa
  campaigns …`) is one `defineCatalog` file with the same description fields
  plus `operations()` and `help(words)`; its flags are parsed loosely because
  they come from the live API. A catalog whose flags are all declared up front
  sets `strictFlags: true` (`asa`), so a removed or mistyped flag is refused
  rather than dropped.
- **App Store Connect resources** (`asc subscription-groups`, `asc
  subscriptions`, `asc iaps`, `asc localizations`, `asc prices`, `asc offers`,
  `asc availability`, `asc screenshots`) are catalogs written with
  `defineAscResource` (`src/core/app-store-connect/resources/define.ts`): each
  operation declares `args`, `flags` (keys are Apple's attribute names, so
  `subscriptionPeriod` is `--subscription-period`; `required` and `choices`
  feed the parser, the help and the MCP schema), its `effect`, and a `run` in
  `src/core/app-store-connect/resources/` that goes through an `AscSession`.
  The engine refuses unknown flags, missing required ones and bad choices
  (choices match case-insensitively, `-` for `_`), and prints rows or a value.
  The App Store app is `<asc-app>` on `list` and `--asc-app` on `create`, an
  id or a bundle ID; `--app` stays the Superwall app whose key signs.
  `asc submit` is a plain command over the same session. A flag may be a
  `list` (repeatable, an array in the MCP schema) and an argument may have
  `choices` (`asc release phased <action>`).
  `asc screenshots upload` refuses a file whose bytes aren't the PNG or JPEG
  its extension says before any request; a 5xx on the commit PATCH re-reads
  the reservation (carries on if Apple took it), retries up to 3 times, then
  deletes the AWAITING_UPLOAD reservation. An `AscSession` error keeps
  Apple's HTTP status (`statusOf`).
- **Releases** (`asc versions`, `asc builds`, `asc metadata`, `asc release`,
  in `src/commands/app-store-connect/release/`) are the same kind of catalog.
  A `<version>` is an App Store version id, or its version string with
  `--asc-app` and `--platform` (IOS by default), resolved by
  `resolveVersionId`. States are Apple's `appVersionState`, never the
  deprecated `appStoreState`. `asc release submit` and `asc submit` share
  `createReviewSubmission` (reuse the app's `READY_FOR_REVIEW` submission or
  open one, add items, submit): a version goes in with any
  `--subscription`/`--iap`/`--group`, because Apple reviews an app's first
  in-app products only with a version. Guards read Apple's state first and
  refuse before writing: `versions delete` only while editable, `release
  release` only from `PENDING_DEVELOPER_RELEASE`, `phased` only the
  transitions Apple allows. `release release` is `destructive` (it confirms):
  shipping to customers can't be undone.
- **Tests.** `tests/helpers/command.ts`: `runCommand(command, { args, flags,
  json, interactive, api })` calls a command directly; `runLine("asc keys
  list --app 8")` goes through the real parser. Tests mirror `src/` file for
  file.

```
src/
  entry.ts          main(): install the terminal host, run the program, flush
                    telemetry and the update check
  tools.ts          the MCP surface, exported as @superwall/cli/tools
  program/          the command system: command.ts (defineCommand,
                    defineCatalog, reading flags), host.ts (what a run needs
                    from its surroundings), lifecycle.ts (renderer, --json
                    refusal, telemetry, auth, errors), parse.ts (router),
                    help.ts (every help page), flags.ts (shared flags),
                    output.ts, run.ts (version, root help, the router)
  hosts/            the terminal: files under ~/.superwall, paths, the local
                    project, renderer selection (Node lives here)
  commands/         registry.ts + one directory per help section
  core/             the logic behind the commands, at the same path as the
                    command (core/app-store-connect/keys/ for asc keys,
                    core/main/ for apps, products, …), plus the shared layers:
                    api/ (the Superwall API client), codebase/ (the user's app
                    on disk), state/ (the store)
  ui/               the renderer, spinner.ts (withSpinner, apiCall),
                    help-layout.ts, clipboard.ts, select.ts
  environment.ts    environment variables, the version and channels
```

- Inside a directory import with `./`; everything else with `@/`. No barrels.
- Tests that span many modules (the command contract, the channel split, the
  bundle) live in `tests/contracts/`.

## Artifacts (`src/core/artifacts/`, next channel)

`artifacts create|dev|try|update` build an artifact, a customer mini-app (a
Worker plus `superwall.json`) that renders in the dashboard and calls Superwall
as the viewer. The platform itself lives in a private repo.

- **Nothing is bundled.** `create` and `update` download `artifacts/starter` from
  this repo's `main` (`core/repo/download.ts`, which `downloadExample` also uses);
  `dev` and `try` compare the project's vendored SDK with that copy and warn when
  it's behind. An unreachable check never blocks. `vendor/artifact-sdk` is
  generated by the platform repo's `artifact-sdk` package, which also holds the
  version rule: never edit it here.
- **`wire.ts` copies the SDK's constants** because this repo can't import a private
  package. `tests/core/artifacts/wire.test.ts` fails when they drift from the vendored
  `constants.mjs`. `slots.ts` is hand-written the same way, without that check, so a
  new slot needs a row there; until then `--context` carries its context as JSON.
- **`dev` loads the bundle the way the platform does:** a host Worker
  (`dev/runtime.ts`, run by the miniflare of the project's own wrangler, loaded
  dynamically like the framework) puts it in a worker loader, with no bindings, the
  platform's main and sandbox modules and its compatibility date. `globalOutbound` is
  the host's `Egress` `WorkerEntrypoint`, and that's load-bearing: a `connect()` then
  hits an entrypoint with no socket handler and fails. miniflare's `outboundService`, or
  a Node function passed straight as `globalOutbound`, only see `fetch`, and
  `connect()` reaches the network. `tests/core/artifacts/dev/workerd.test.ts` runs
  real workerd to keep this true, which is why wrangler is a dev dependency here, pinned
  with the starter's. Bundling is `wrangler deploy --dry-run`, the builder's own step,
  with its bundle rules re-checked.
- **The dev server is reachable by anything on the machine,** and it runs code as the
  user. So it binds to loopback, answers only to its own `Host`, and takes a POST only
  with its own `Origin` (a missing one is refused, so other local processes can't use
  it). The frame takes the next port, so the bridge crosses a real origin boundary.
  Cookies ignore ports, so its session cookie is `sw_dev_session_<framePort>`: two dev
  servers don't collide, but two tabs of one server share the last session opened.
- **Egress** (`dev/outbound.ts`): the API host gets an Agent Token, the platform host
  501, and everything else 403. Agent Tokens don't expire and can't be revoked, so the
  token stays in memory, is never handed to the Worker or the page, and is minted as
  rarely as possible (`dev/credential.ts`): once per run, one in-flight renewal, at most
  three, and a failed one doesn't stick. Writes are refused by the API, not here. An
  API-key login can't mint one.
- **`try` is the real runtime.** A metric prints its series; a frame uploads and opens
  `/<org>/artifact-drafts/<draft>` on the dashboard (`SUPERWALL_DASHBOARD_ORIGIN`
  overrides the host, which otherwise follows the API's stage). The upload is `idempotent`: a draft's
  id is the sha256 of its manifest and module, and storing it again overwrites the same draft, so a
  dropped upload is sent again. The metric run on it isn't. Readouts aren't there
  yet: `tryReadout` is the seam and says to use `dev`. A 400 is the author's own code
  or manifest, so it's shown bare, with no API hint.
- **Two loaded isolates, one bundle.** A frame with an app in its context gets its own
  loader id, whose `Egress` knows it's narrowed. That is what lets `dev` refuse such a
  frame SQL, as the real runtime does. `scopes.ts` is a hand-written map of routes to
  read scopes; it only warns, so a stale row can't block anyone.
- **`dev`'s token is limited to one organization and lasts an hour.** It mints with `ttl_seconds` and
  `organization_id`, so it needs an organization even for `--context`, and the page can't switch to
  another. It answers `agent_token_expired` by minting again, and that must not count toward
  `MAX_TOKEN_RENEWALS`, or `dev` stops after three hours. A 401 with no reason counts: re-minting then
  gets a 403 that says why, so show that. The token only goes out through the Worker's outbound:
  a limited token can't call `/v2/me` or `/v2/artifacts`, so `whoami`, drafts and the CLI's own calls
  stay on the session. An API with no `organization_id` in its answer hasn't deployed this, so warn and
  carry on.
- **`client.entry` builds exactly as the builder does.** `bundleArtifact` imports `buildClient` from the
  project's own `@superwall/artifact-sdk/client-build` and passes it the esbuild that the project's
  wrangler depends on, resolved from wrangler's folder, never the CLI's. `buildClient` refuses any other
  version. The output reaches wrangler as `--alias @superwall/artifact-sdk/client-bundle:<absolute path>`.
  The root `tsconfig.json` (or `jsconfig.json`) goes through the SDK's `readClientTsconfig`, and every
  `tsconfig.json`/`jsconfig.json` outside `node_modules` and `.git` is passed as `configFiles`, so `buildClient` refuses
  a nested one as the builder does. A wrangler `tsconfig` key is refused with browser code. These rules come from the
  project's SDK and aren't copied, so an SDK without `readClientTsconfig` is told to update.
  `result.inputs` lists only the largest files, so `dev` watches the whole project except dot folders,
  `node_modules` and `dist`. Keep the entry rules and messages in `client-build.ts` matching the builder's.
- **`bundleArtifact` refuses what the builder refuses,** so an artifact can't pass locally and fail on
  push. It reads the config with the project's `unstable_readConfig`, like the builder's `read-config`,
  then applies `wrangler-config.ts`, a copy of the builder's `checkConfig` with its keys and messages.
  Update that copy when the builder's list changes. It passes `--config` and `--env-file <devnull>`,
  and runs wrangler with the builder's small environment, so a committed `.env`, a shell's
  `CLOUDFLARE_ENV` or `.wrangler/deploy/config.json` have no effect. A bundle reading a file outside
  the repo is refused, for browser code and for the Worker, where only wrangler's own folder is allowed.
  A bundle runs on its own `compatibility_date` and allow-listed flags, in `dev` as on the platform.
- **`dev` refuses the routes the runtime refuses.** `routes.ts` is a copy of the platform's artifact route list,
  held to the slot's narrowing: every slot but `org.page@1` is tied to one app, while metrics and readouts aren't.
  It answers with the runtime's body and sentence. Update it when the platform's list changes. It doesn't narrow
  data: on a route the slot can reach, `dev`'s token can still read another app in the organization.
- **Push and pull reuse the framework's git code.** `core/paywalls/source` is shared: a
  `SourceScope` of kind `artifact` owns its whole repo, so a directory named `paywalls/` means
  nothing there, and its one derived file is `superwall.artifact.json`, which records the
  artifact id and organization, and is committed so a teammate pushes to the same artifact.
  Its `synced_commit` is the merge base and stays out of the source repo, or every push would
  change it. A `--overwrite-source` here replaces the whole repo. A 409 from `builds` means the
  head moved, so `push` mints again and pushes on top, up to three times.
- **`push` asks before it runs someone else's commits as you.** A build runs with the reads of
  whoever minted its token, so merging a teammate's commits puts them in the pusher's own copy. Any
  commit this project hasn't seen counts, whatever name it carries, because a commit's author is
  whatever its pusher set. That includes a push with no changes of its own, whose build is their
  commit. Commits it asked about are recorded as `reviewed_commit` in the binding (out of the source
  repo, with `synced_commit`), so it doesn't ask twice. It asks at a terminal, and without one stops
  unless `--accept-merged-commits` is passed. Artifact commits are authored by the signed-in person,
  or the names would all read "Superwall".
- **`POST builds` answers.** `token_id` is opaque, up to 512 characters: send it back as it came, never
  parse it. A 403 stops. A 409 mints and pushes again. A 429 with a short `retry_after` (the organization's
  3 builds) waits and repeats the same call, with nothing to push: the version exists. A long `retry_after`
  (100 versions a day) says trying soon won't help. A build failing with `busy` or `unavailable` isn't the
  person's code, so it says to push again rather than read the log.
- **Say who can really see a version.** `author_version_id` on the artifact is what tells: it's null for a staff
  account, which is refused a copy, so nobody sees the version until it's approved. `push` and `share` both go
  through `visibilityOf`. `openLink` prints what opens something: `/artifacts/<slug>` for an `org.page`, which is the
  only slot that page opens, else the app route for an `app.page`, the app's `/embeds` for widgets, tabs, panels and
  actions, or `/charts?cS=artifacts` for metrics. An author keeps a copy marked "Not installed" until an entrypoint
  has any install row, so `awaitingInstall` is why an approved version isn't called live. `installHints` is the
  per-entrypoint half: `push` and `approve` print one line for each entrypoint (every slot but `org.page@1`) with
  no installation row, naming where it won't show and the `install` command (with the app id when the organization
  has one app), and carry them as `not_installed` in `--json`. Installations that can't be read claim nothing.
- **Reading a build settles it,** so `push` polls until it finishes (20 minutes, riding out a
  few 5xx), and `status` reads an unfinished latest version. A build that fails or outlasts the
  wait fails the command. `--json` carries the outcome either way.
- **`approve` must never pass a change silently.** It shows the manifest and the diff from what's
  granted, not what was once in a manifest, so a revoked grant makes every scope new again.
  Any change to scopes, hosts, secrets, entrypoints, crons, events or storage needs a person at a
  terminal, or `--yes --accept-changes`; `--json` alone approves nothing and prints the diff. A member
  whose role can't approve sees the same report and the API's sentence, with no prompt to answer first.
  The version's compatibility date and flags are a section of the diff, so changing them needs accepting too. Keep
  `sideOf` covering every field the manifest grants.
- **What `dev` doesn't copy:** the artifact-token route list and scope enforcement
  (the Agent Token holds the user's read scopes on any route it allows, and a
  superadmin's holds them on every organization, so only run code you trust), the rest
  of app narrowing, the deployed frame's cookie and origin, CPU and subrequest limits,
  and storage, cron, events and secrets. Run `try` before believing a scope is enough.
- **A cancel waits for cleanup.** `ctx.onCancel` runs before lifecycle exits on Ctrl-C at
  a TTY, up to 3 seconds, because that listener used to exit first and skip `stop()`.

## One registry, two hosts (CLI and MCP)

The registry is the only definition of a command. The terminal and the MCP
server at mcp.superwall.com run the same commands; `@superwall/cli/tools`
(`src/tools.ts`) turns the registry into MCP tools, and the server imports it
from npm, pinned to one version.

- **Every command says whether it is an MCP tool**: `mcp: "read" | "write" |
  "destructive" | false`. The first three make it a tool (it must answer
  `--json`) and set its hints; `false` keeps it to the terminal. The server's
  `instructions()` don't list those commands: they tell an agent with a shell to
  use the CLI itself, and one without to hand the user the `npx superwall`
  command for machine work. Keep that paragraph in step when a kind of
  machine-only work is added.
  Anything needing the user's machine (a project on disk, a browser, Apple
  sign-in, agents) is `false`. A catalog describes its operations with
  `tools()`; an operation that only works locally is `mcp: false`.
- **Effects describe behavior, not HTTP verbs.** Each main resource operation and
  Apple Ads endpoint declares `effect`. Main resources keep CLI confirmation in
  `destructive` separately; App Store Connect uses `confirm` for its confirmation
  help. Metadata corrections do not change terminal prompts.
  A tool spanning endpoint variants is destructive if any branch is destructive,
  read-only only if all branches are reads, and otherwise a write. Account for
  overwrites, live traffic, spend and irreversible sends. Internal provisioning or
  authorization maintenance can make a tool a write without making it destructive.
  POST query lookups can still be reads. Test specific effect boundaries rather
  than snapshotting the catalog; explain behavior evidence and remaining
  qualifications in the pull request.
- **A tool is the command**: its name is the command words joined by `_`,
  its input the arguments and flags (catalog operations: positionals, `app`
  and the API's own fields from the live reference), and its result the
  command's `--json` output, through the same `execute()`. Tools run as if
  `--yes` were passed: the MCP client asks the human before a destructive
  call.
- **Other people's text reaches an agent marked.** A result holds strings an
  app's users, the account's own people and other services wrote, and the model
  reading it holds the tools that write, send and delete. `callResult()` marks
  every such string before it leaves (`src/core/untrusted/`): a short value
  starts with a mark like `<<end_user_written>>`, long text sits in a fence
  whose lines start with `| ` and whose id is random to that result, and a
  result with any mark opens with the reading rules (`_how_to_read`, the first
  key, or a block of its own before an array). The text and `structuredContent`
  carry the same marked value: some clients show the model `structuredContent`
  instead of the text, so a raw copy there would be the only one read. Going
  in, `listTools()` takes a mark off any input (`unmarkDeep`), so a value
  copied whole from a result still names what it named.
  - `policy.ts` says who wrote which field (`policyFor(tool)`). A string no
    rule names is `unknown` and is marked anyway, so a rule never grants
    trust: it sharpens the label, or says `exact` for a value that is the
    argument to the next call (a user id, an identifier, a URL), which keeps
    every character and shows hidden ones as `\u{...}`. When the API gains a
    field an outsider can write, name it there. The only tools whose text is
    ours are in `OUR_TOOLS`, and `tests/tools.test.ts` pins that list: adding
    one says an agent may read that tool's text as instructions.
  - `text.ts` is a **byte-identical copy** of superwall/paywall-next's
    `packages/untrusted-text/src/index.ts`, which the Superwall API uses for
    its own agent-facing output, so both speak one format. Never edit it here.
    Change it there, regenerate its `vectors.json`, and copy both files
    (`tests/fixtures/untrusted-text-vectors.json`); the fixture pins the
    file's SHA-256 and every function's output, and
    `tests/untrusted-text.test.ts` fails on any drift.
  - Short codes (40 characters, no spaces: ids, dates, enum values) are left
    unmarked whoever wrote them, and the rules say so. Marking lowers the odds
    that an injected instruction works. It is not what stops a destructive
    call: that is the client asking the human, as before.
- **The host** (`program/host.ts`) is everything a run takes from its
  surroundings: the API client, renderer, stdout, file input (`readInput`),
  the local project (`detectApp`, `readLockRef`), telemetry, failure. Storage
  goes through `core/state/store.ts`: `cache` (public data: API reference,
  Apple schema) and `state` (per user: session, config). The terminal host
  (`hosts/terminal.ts`) backs both with `~/.superwall`; the MCP host keeps a
  shared in-memory cache and no user state.
- **Every tool matches its command.** `bun run test:parity` calls each case in
  `scripts/mcp-parity/*.json` twice against production with your login: the
  real CLI (`tool.cli(input)`, `--json`) and the tool through the MCP host, and
  fails unless both give the same JSON and the same success or failure. Reads
  run for real; writes only as dry runs or against ids that can't exist. Add
  cases when you add or change a tool. The only accepted difference is state the
  terminal keeps: organizations you opened by link but aren't a member of.
- **The MCP carries the skills on `next`, whatever the CLI's channel.** The CLI
  itself reads skills from its channel's branch, but the MCP and Superwall's own
  hosted agents always read `next` (`TOOLS_SKILLS_REF`). `vendor-skills.ts` also
  copies every skill on `next` into `dist/tools-skills`, except those in
  `TOOLS_EXCLUDED_SKILLS` (work that needs a shell, today `superwall-framework`),
  and `build-tools.ts` embeds that directory into `dist/tools.js`. A new skill on
  `next` is in the next release's `dist/tools.js`, and reaches the MCP when
  pwn's bump PR for that release merges. `listSkills()` and `readSkill(uri)`
  serve them as `skill://` resources (`superwall/SKILL.md` first), and the
  read-only `skill` tool comes first in `listTools()` for clients that don't
  read resources. Vendor before building the tools; the build fails without
  `superwall/SKILL.md`.
- **Tool code never touches Node.** `tests/contracts/mcp.test.ts` walks every
  static import from `src/tools.ts` and fails on any `node:*` or package but
  picocolors, printing the chain. A CLI-only command imports its core with
  `await import()` inside `run`; a tool's core reads files and the machine only
  through the host. `build-tools.ts` turns every `await import()` in the bundle
  into "This needs the Superwall CLI on your machine", so a tool's own path
  never uses one; the build runs `api_docs` from the built `dist/tools.js`
  (two matching queries, `mmp`, and a query that matches nothing, which must
  answer an empty `operations` list) and fails if any errors.
- **The MCP updates only when pwn's bump PR merges.** mcp.superwall.com serves
  the `@superwall/cli` version pinned in pwn's `apps/mcp/package.json`, and that
  pin moves only when a `bot/mcp-cli-<version>` PR merges. pwn's
  `.github/workflows/mcp-cli-bump.yml` opens that PR on a schedule; a human has
  to merge it. Publishing the CLI changes nothing on the MCP, so a release that
  changes a tool, an annotation, `instructions()` or a skill on `next` is
  unfinished until that PR merges. After releasing, check that the PR for your
  version is open in pwn, mergeable and merged
  (`gh pr list -R superwall/paywall-next --state all --head
  bot/mcp-cli-<version>`, which also lists it once merged). If none has
  opened a few hours after the release, run the workflow by hand
  (`gh workflow run mcp-cli-bump.yml -R superwall/paywall-next`). If it is
  stuck (conflicts, failing checks, nobody merging), file the fix as a task in
  pwn. Never report the MCP as updated because the CLI was published.

## Why it works this way

Rationale that used to sit in comments. Keep it here, next to the rules.

- **Fresh accounts lag.** Org membership and project listings take up to a
  minute to reflect a new org or app (the API caches auth context per token for
  60s), so login refreshes its token after creating an org, and `integrate`
  reuses the org and app this machine created (`readOnboardedApp`) instead of
  asking the API. A failed organizations list on a new account means "no org".
- **Agents log in in two steps.** An agent sees a command's output only once
  it exits, so without a terminal `login` starts the device flow, writes
  `pending-login.json` to the state store and returns; `login --poll` reads it
  and polls until `--timeout`. The file keeps `lastPolledAt` and the interval,
  so separate `--poll` runs never trip WorkOS's `slow_down`, and the approved
  tokens when the account still needs `--org-name`. `pending` and
  `needs_organization` exit 1, so `until superwall login --poll; do …; done`
  works. Terminal login runs the same start, poll and finish steps back to back.
- **Login is lazy.** Local agents (Claude Code, Codex) run without a session;
  the bundled Superwall Agent needs a browser login because its hosted grant is
  per user, so an `--api-key` login can't use it. `migrate` exports the
  session's key as `SUPERWALL_API_KEY` so the agent's own CLI calls work.
- **Headless means honest.** `integrate` with no session exits 1 with a warning
  rather than 0 with a half-done setup: CI and benchmarks must see it.
  `--driver claude|codex|superwall` forces a backend; detection order is the
  priority order.
- **Skills install from a normalized clone.** `skills add` parses frontmatter
  as strict YAML and silently drops a skill whose `description:` contains `: `,
  so the CLI clones, quotes such values (`normalizeSkillFrontmatter`) and
  installs from the copy; the URL install is the fallback. Skill install never
  fails `login`. Bundled skills count as stale on any CLI version change; the
  public repo is checked by HEAD sha, at most daily, and kept as is offline.
- **`upgrade` brings the skills along.** After installing a release it runs
  the new binary (`$(npm prefix -g)/bin/superwall skills --force --yes`, from
  the temp dir so the launcher can't hand off to a project-local install), so
  the bundle installed is the new version's and the stamp names it; the old
  process would install its own bundle and stamp its own version. When the CLI
  is already current (or runs under npx) it checks the repo head right away
  instead of waiting out the daily window, so skills released between CLI
  versions arrive too. "Updated" needs both the bundled and the live install:
  `superwall skills` exits 0 when only the bundle installed, so after the child
  exits the parent also requires the sync stamp it wrote (only written when both
  succeed) to name the new version and postdate the spawn. A skills failure is
  a warning with the retry command, never a failed upgrade: the CLI did upgrade.
- **A project's own superwall runs.** The launcher hands every run to the
  `superwall` the cwd's project resolves (`superwall/` or the cwd), because
  its paywalls import that framework. When that copy is older than the
  launcher it prints one stderr line naming it and its update command, so
  `--json` stays clean; the older CLI's own output can't change.
  `selectProjectInstall` finds the same copy for `upgrade` (which never edits
  the project's `package.json`: a major bump can break paywalls) and `doctor`.
- **Outdated versions are loud, never blocking.** `resolveUpdate()` compares
  `VERSION` (inside a project, the pinned copy the launcher handed off to)
  with the daily update cache and returns the kind (patch, minor, major), the
  command (`selectProjectInstall`'s bump when the project pins `superwall`,
  else `superwall upgrade`) and the release notes link. A stable version reads
  npm's `latest` tag and a prerelease reads `next`; each tag has its own daily
  cache entry (`updateCheck`, `updateCheckNext`), so a stable CLI and a
  beta-pinned project never refetch each other's. `maybeNotifyUpdate` prints it on stderr
  after every command, also under `--json` (agents run with it, stdout stays
  clean), and `dev` prints it after its intro since it never ends. The studio
  gets the same object as `update` in `/__studio/project.json` and shows
  `UpdateBanner`, whose Copy prompt hands an agent `updatePrompt()`: review the
  release notes (and the breaking changes for a major) before running the
  command, because agents do the upgrade. Nothing auto-updates a project's pin or stops a command: a
  major can break paywalls, so we only prompt. No cache or an unreachable
  registry prints nothing.
- **Every headless push names its framework.** `pushPaywallVersion` sends
  `framework_version`, the project's installed `superwall`
  (`frameworkVersion(dir)`, the resolved copy, not the `package.json` range),
  so the dashboard-hosted studio can show the same update banner. It is left
  out when the version reads as `unknown`, is empty or exceeds the API's 64
  characters: a missing version only hides the banner, it never fails a push.
  The API refuses fields it doesn't know, so this needs pwn's API (#6464) live.
- **Telemetry is anonymous by design**: a random persisted id, enum/boolean/
  number properties only, no person profiles, and a fetch timeout shorter than
  the exit flush so an unreachable endpoint can't hold the process open.
- **Every Superwall API request names its client** in `User-Agent`, which the
  API's audit log records: `USER_AGENT()` (`superwall-cli/<version>`, plus
  `(<agent>)` when `detectAgent()` finds Claude Code, Codex, Cursor or Gemini
  driving the CLI) unless `createSuperwallApi`/`apiFor` is given a `userAgent`
  (the MCP passes `Superwall-MCP/1.0 (<mcp client>/<version>)`); a request's own
  `user-agent` header still wins. Apple requests keep a bare `superwall-cli/<version>`.
- **The studio's actions span two versions.** `dev` hands its actions to the
  framework the project has installed, which can be older or newer than the
  CLI. So the actions keep `screenshot` (one image, what a framework before
  the page picker asks for) beside `screenshots` (every page), and the
  framework's dev server wraps a lone `screenshot` as a one-page list.
  Remove `screenshot` once no supported framework calls it.
- **Apple keys:** the ASC proxy signs with the org's stored key, so nothing
  signs a `.p8` or JWT locally. Apple names key files `AuthKey_<KEYID>.p8`, and
  drag-and-drop escapes spaces as `"\ "`. ASC products walk subscription
  groups before in-app purchases, so the richer subscription record wins.
- **App Store Connect writes** use Apple's version-based endpoints: the v2
  localizations hang off a product's version, never the deprecated v1 ones or
  `subscriptionAvailabilities`. Apple deprecates endpoints in its docs and
  release notes (4.4, 4.4.1, 4.5) without always marking them in the OpenAPI
  spec, so `REPLACED` in `src/core/app-store-connect/api/replaced.ts`, next to
  the spec index, lists them with their replacements; `asc docs` marks them and
  the raw `asc get|post|patch|delete` warn before sending. Add a row when Apple's
  notes deprecate another one (the doc page's `deprecationSummary` names the
  replacement). A change goes to the latest version when it is
  editable (`PREPARE_FOR_SUBMISSION`, `READY_FOR_REVIEW`, `REJECTED`,
  `DEVELOPER_REJECTED`), otherwise to a new one. Subscriptions don't equalize
  their own prices: `prices set` and `subscriptions create` find the price
  point in the base territory (paging, since Apple has no price filter), read
  its equalizations and write one price per available territory in a single
  `PATCH /v1/subscriptions/{id}` with inline `included` entries; in-app
  purchases post a schedule and Apple equalizes. `prices set` reads the
  subscription's `state` first: Apple reads a price with no `startDate` as the
  initial price and refuses it once the subscription was approved, and refuses
  a date before tomorrow. Never-approved states keep `startDate: null`; any
  other state (an unknown one included) defaults to UTC tomorrow, which is never
  before Apple's Pacific tomorrow, and refuses an earlier date before the PATCH.
  `subscriptions create` always writes the initial price. A dry run still sends the
  reads whose path it knows (they make the plan exact) and plans every write
  and every read that depends on one, with `${name}` placeholders for ids Apple
  would return; Apple's own inline ids use the same `${…}` form. A failed step
  names what was already created, because Apple has no transaction.
  `subscriptions create` checks `--price` on a subscription the app already
  has (the group's, then the app's other groups) before its POST, because
  Apple lists price points only under a subscription and every subscription
  of an app shares one grid. Once the subscription exists, any failure names
  it with the commands that finish it: deleting it would not free its product
  ID, so a rerun would hit a 409. The
  screenshot upload reads a local file and PUTs to Apple's signed URLs, so it
  is `mcp: false` and loads its file reader with `await import()`.
- **Detection is best-effort on purpose:** manifests miss Tuist and vendored
  SDKs, so billing detection also scans imports; a native project under a JS
  root is generated (Expo prebuild, React Native), not its own app.
- **`.superwall/*.md` reports** let a later action read what an earlier one
  found (review → implement).
- **Prompt templates:** `{{#var}}…{{/var}}` keeps the block only when `var` is
  non-empty; `{{var}}` throws when missing. The copy prompt strips `[STATUS]`
  lines, which only the headless runner understands.

## UI rules (`src/ui/`)

- Everything renders through the `ui` facade - never `console.log`. The only raw
  `process.stdout` writes are machine output: `--json` payloads and `--skill`
  markdown (those must stay clean of UI decoration).
- **Timeline never dangles.** Connectors (`│`) are a _prefix_ of each item after
  the first - never a trailing line. `outro` renders only with a message (`└ text`);
  a command whose last output is content just ends. Don't re-introduce trailing
  connectors.
- `ui.intro` first, then spinners. Never start a spinner before the intro.
- Tabular data → `ui.list` (one line per row: label, dim badge/meta). Check
  results → a `ui.report` block of aligned `✓/✗ label value` lines (see doctor).
  Multi-line `ui.step` strings are a smell.
- Big hierarchies → file-tree rendering with `├── └── │` (see `bootstrap`).
- Verify TTY rendering with `script -q /dev/null superwall <cmd>`. Piped output
  does not exercise Ink behavior.

## Skills (the product)

Read the skills repo's `AUTHORING.md` before writing or editing any skill,
and edit it there, then `bun run build`. The short version:

- Layout: lean `playbook.md` (≤ ~80 lines) + one deep file per framework
  (`ios`, `android`, `expo`, `react-native`, `flutter`) or provider (`revenuecat`,
  `adapty`, `qonversion`) beside it. The CLI composes the playbook + one
  framework/provider file (`FRAMEWORK_REF` in `src/core/workflows/agent/actions.ts`;
  placements also gets `strategy.md`) - an Expo agent must never see Swift docs.
- Every API name/version verified against live docs before it's written. Docs are
  fetchable as markdown: `curl -sL superwall.com/docs/llms.txt` (index),
  `curl -sL superwall.com/docs/{path}.md` (any page). Every skill carries a
  "Docs access" block and inline fetch commands at the steps that need them.
- **Never exaggerate.** Migration skills state plainly what does NOT migrate.
  Unverifiable claims are flagged inline ("confirm against <doc url>"), never
  invented. Craft guidance is labeled as recommended practice, not doc-cited.
- Skill installation is 100% delegated to the vercel-labs `skills` CLI
  (`npx -y skills@latest add …`): it owns locations (`~/.agents/skills` canonical
  + per-agent symlinks), agent detection, everything. We only _list_ the repo
  (GitHub API, live) for the picker and pass `--skill` filters. Never hardcode a
  skill list except as an offline fallback.

## prompts/ (harness protocol only)

`prompts/*.xml` is the runner's protocol - context injection, `[STATUS]`
streaming, guardrail commandments, report format. Templating is deliberately dumb:
`{{var}}` substitution and `{{#var}}…{{/var}}` conditional blocks; anything
smarter belongs in TypeScript. **No domain expertise in XML** - that goes in
skills. Missing variables throw; keep it that way (it catches template drift).

## Keeping everything in sync (do this EVERY surface change)

When a command is added, renamed, or removed, or its flags/output change, sweep
and update ALL of:

1. The command's spec (summary, flags, examples, details): help comes from it
2. `README.md` command examples (user-facing: runnable code blocks, no internal jargon)
3. The skills repo (its playbooks quote CLI commands constantly); rebuild to bundle them
4. `prompts/actions/*.xml` if the harness wrapper mentions commands
5. **The public skills repo** ([superwall/skills](https://github.com/superwall/skills)):
   the workflow skills this package vendors, plus `skills/superwall/`
   (`SKILL.md` workflow router table, `references/api.md` CLI reference). It
   documents this CLI; a rename here without an edit there ships lies to every
   installed agent. Skill changes and CLI releases ship together: edit there,
   `bun run skills:vendor`, commit both.

`grep -rn "superwall <old-name>"` across this package (and the skills repo, if
you have it checked out) before calling it done.
`--json` output shapes are agent contracts - don't change them casually.

## Code style

- **No comments.** Names and structure carry the meaning; a rationale that
  outlives a PR goes in this file. Never narrate what code does, never leave
  "coming soon" notes, never comment out code - delete it (git remembers). The
  only exceptions are directives (`@ts-expect-error`) and the doc comments of
  the published entries (`src/entry.ts`, `src/core/account/token.ts`).
- **Function verbs, one catalog, no synonyms:** `find*` throws when absent,
  `select*` returns `undefined` when absent, `list*`, `count*`, `create*`,
  `update*`, `upsert*`/`replace*`, `remove*`/`revoke*`, `resolve*` (derive a
  value), `read*`/`write*` (local files and caches only), `render*`/`format*`/
  `parse*`, `assert*` (throws, returns nothing), and for a CLI: `run*` (a
  command), `print*` (writes to the terminal), `pick*` (asks the user to choose),
  `download*` (a remote file). Never `get* fetch* load* set* save* delete*
  destroy*`; HTTP verbs on the API client are methods, not names. The published
  `@superwall/cli/auth` names (`getOAuthAccessToken`) stay as they are. Untyped
  JSON is read with `src/core/json.ts` (`isRecord`, `field`, `textField`,
  `listField`, `parseJson`), never a local copy.
- **Readability:** no awaited call inside a ternary (guard and return early);
  a multi-line arrow body gets a block and a `return`; short functions have no
  blank lines, longer ones separate their phases with one.
- **No silent failures:** a `catch` rethrows, returns a typed result, or is a
  documented best-effort path (cache refresh, telemetry, update check).
- **No casts.** No `as`, no non-null `!`; read flags through `src/argv.ts`,
  narrow with guards. The exception is JSON from the network or disk, decoded
  once where it enters.
- No dead code, no unused exports, no aliases kept "just in case", no
  single-use constants unless they are a tunable (timeout, limit, TTL).
- `VERSION` comes from `package.json` (single source). Anything the CLI reads
  from its surroundings — hosts, `SUPERWALL_API_KEY`, `SUPERWALL_HOME`, whether
  the terminal is interactive — lives in `src/environment.ts`; a value used in
  one place stays there.
- Branded UI color is `THEME.primary` cyan; picocolors for dim/bold (auto-safe
  for non-TTY); never raw ANSI in command code.

## Diagnostics vs errors

Project problems the CLI can describe but not fix (a component sitting in
`app/`, two files claiming one route) are **warnings in `dev` and hard errors in
`push`/`publish`** - a published version is immutable, so shipping one from a
project with known problems is not recoverable. `requireClean()` gates the
pipeline and is scoped to the *selected* surfaces, so an unrelated half-finished
paywall never blocks someone else's push. Group repeated diagnostics into one
message that lists the affected files; never emit the same sentence per file.

## Build / test / verify

- **Rebuild after every change**: `bun run build` (tsdown). The user (and you)
  test through the globally linked `superwall`/`sw` binaries which run `dist/`.
  source-only changes are invisible until rebuilt. (The repo root's
  `postinstall` builds this package once on `bun install`; after that,
  rebuilding is on you.)
- `bun run typecheck` (tsc) and `bun run test` (node's test runner via
  `tsx --test`; needs ripgrep on PATH) must be green. Tests live in `tests/`
  mirroring `src/`. **Never invoke a command handler from a test.** A handler is
  a real command: one of them logs you out, one scaffolds a project into the
  cwd and installs dependencies, one shells out to npx. Drive commands through
  `executeCommand` with the `tests/helpers/command.ts` harness, and assert
  wiring statically — `tests/contracts/commands.test.ts` is the pattern. `tests/setup.ts` points `SUPERWALL_HOME` at a temp directory
  for every run, so no test can read or write the developer's real session
  (`tests/helpers/home.ts` builds on it, never on the real `~/.superwall`).
  Under Bun, `process.exitCode = undefined` keeps a nonzero code, so tests reset
  it to 0, and hooks leak across files, so each test cleans up after itself. CI runs `bun run test:coverage`, which enforces coverage
  thresholds (98% lines, 94% branches, 96% functions) — a green `test` alone
  is not the CI gate. Every command file has a test file. Nothing real runs:
  binaries (`claude`, `codex`, `git`, `npx`) are fake scripts on `PATH`
  (`helpers/bin.ts`, `helpers/workflow.ts`), the API is a fake that refuses
  unexpected requests (`helpers/routed-api.ts`, `helpers/fetch.ts`), prompts
  answer from a script (`helpers/answers.ts`), and browsers, studio servers
  and simulators come in as injected dependencies. The coverage report's
  uncovered line numbers are wrong under tsx; run with
  `NODE_OPTIONS=--enable-source-maps` to get real ones.
- Verify behavior with the real binary against an account you are logged into
  (`superwall whoami` to confirm), not just types. For workflows, `--dry-run`
  and `--skill` are the cheap smoke paths.

## Adding a command - checklist

1. Create `src/commands/<group>/<words>.ts` (`asc keys create` →
   `app-store-connect/keys/create.ts`), with `mcp` set (its effect, or `false`
   with its core imported lazily), exporting `command =
   defineCommand({...})` (see "Commands: one system"), with its logic in
   `src/core/`. A new resource operation is a catalog entry in that resource's
   file, not a new file.
2. Add it to its group in `src/commands/registry.ts`, and a topic for any new
   leading words (and to that topic's `sections`, if it has them).
3. Run `tests/contracts/commands.test.ts`: it checks the file, the name, the
   group, the description and the help.
4. `json: true` if it outputs data.
5. Run the sync sweep (section above).
6. Typecheck, test, rebuild, run it for real (TTY + `--json` + `--no-interactive`).

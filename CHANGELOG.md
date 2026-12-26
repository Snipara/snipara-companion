# Changelog

Release notes for `snipara-companion`, newest first.

## 9.4.9

- A key that can read a project but cannot write to it no longer breaks git hooks: `collaboration claim` skips the hosted lease and exits 0. The server still evaluates `collaboration guard` and stores no guard event, so a teammate's blocking lease still fails it. `collaboration release` reports the refusal and exits 2.
- Hooks installed with 9.4.8 or older abort the commit for a read-only key once the hosted API enforces write access. Upgrading fixes it, or set `SNIPARA_COLLABORATION_GUARD=0` for one command.

## 9.4.8

- Pass the original lot with `validation verify --scope` to check a scoped run. Older receipts remain readable without that option.
- A scoped gate checks the coordination directory before launch. Use a separate writable directory for a read-only snapshot.
- `validation cases` reconciles test profiles against an inventory. `validation manifest` summarizes the evidence and explains reuse mismatches. Sandbox still decides reuse. A reused response to `--no-reuse` now fails.
- Failure diagnostics distinguish command errors from missing artifacts or other collection errors when the receipt provides enough information.

## 9.4.7

What a reviewer needs, from what the repository already holds (sprints of 2026-12-15, after a study of pull requests that merged in minutes with nobody reading them):

- `verdict --markdown` prints a reviewer block for a pull request: the verdict and what is missing for `verified`, the checks recorded for this tree, the findings of the separate review (most severe first, 10 at most), the last collaboration guard when it was not clear, and the changed symbols that files outside the diff call, with file and line. No model is called. It posts nothing: pipe it to `gh pr comment <number> --body-file -`. The repository root is written `.` and the home directory `~`.
- The collaboration guard keeps up to 20 of its conflicts (resource, reason, recommended action) in `lastGuard.conflicts` of `.snipara/collaboration/session.json`. The hooks discard the guard's output, so only a decision and a count were left.
- The local code graph has Python calls. `CALLS` edges are extracted for `.py` and `.pyi` files (0 before), a Python symbol keeps its own line and kind (every top-level function after a blank line was a "method" one line too high), symbols are qualified by their owners (`Ledger.post`), and imports carry their bindings, parenthesised lists included. It is still regular expressions, not a parser: calls inside f-strings are missed. Existing overlays are rebuilt (extractor version 5).

Review cost:

- `review` and `verdict` compare with the nearest of the remote default branch, `origin/main`, `origin/master` and `origin/dev` (the one `HEAD` is fewest commits ahead of), instead of the remote default branch alone. A branch cut from `dev` while the default branch is `main` was reviewed together with everything `dev` held ahead of `main`.
- `review` does not run the reviewer when a check recorded for this tree failed (exit 3, no receipt; `--force` reviews it as it is), nor on an empty diff (a passing receipt with reviewer `none (empty diff)`).
- The reviewer brief says to start from the diff, to open another file only to settle a suspicion the diff raises, and not to redo the recorded checks.

Login:

- `login`, and `init` without a key, no longer fail with a 404 when no `--api-url` is given: the device flow is sent to the web origin that matches the API URL (`SNIPARA_DASHBOARD_URL` or `SNIPARA_WEB_URL` still win).
- After a login, a `server_url` that is not a public address is refused and the API origin is saved instead. The configuration could hold a private container address.
- The device URL is opened without a shell, and only when it is `http` or `https`.
- `SNIPARA_COMPANION_NPM_TIMEOUT_MS` (100 to 30000 ms, default 1800) raises the cap of the npm version probe.

## 9.4.6

Collaboration guard, from a managed workflow that blocked its own push (dogfood, 2026-12-04):

- In a linked git worktree, the `pre-commit` and `pre-push` hooks resolve the checkout root again. Git gives such a hook `GIT_DIR` without `GIT_WORK_TREE`, and the hook runs Companion from `packages/cli` (`pnpm --filter … exec`), so Git took that folder for the work tree: every tracked file read as deleted (865 guard resources for a 65-file push) and the per-worktree actor id was the hash of the wrong folder, so the leases `workflow start` had claimed in that worktree came back as another actor's `advisory_lease` conflicts. The same command run by hand was CLEAR.
- `--ack-review-only` (and `SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY=1`) is no longer defeated by a conflict whose own decision is `WATCH`: only the conflicts that ask for a review decide, and each of them must be review-only (`sibling_worktree_overlap`, `decision_consistency_review`, `stale_session_overlap`, `stale_lease_overlap`). A lease someone else holds that needs a review, an acknowledgement or blocks still fails.
- On the first push of a branch (no upstream yet) the `pre-push` profile reads the files of every commit no remote has (`git log HEAD --not --remotes`), not only those of the last commit.

## 9.4.5

Feedback from the Vutler sessions on 9.4.4 (2026-12-02), workflow and efficiency:

- The `maxInputTokens` efficiency limit counts uncached input plus a tenth of cached input (about what cache reads cost). It used to count every cached token: sessions were stopped at `phase-start` with 8.4 M input of which 99.5 % cached, and a fresh thread after 40 responses. Stop messages and `workflow efficiency` print the raw, cached and weighted figures; `maxUncachedInputTokens` is unchanged.
- `--outcome` accepts only `completed`, `partial`, `blocked` or `abandoned` on `workflow phase-commit`, `workflow task-commit`, `final-commit` and `task-commit`, and lists them when another value is given. A free sentence used to mark the phase `blocked` without saying so. A blocked task that has attempts left prints the exact `task-retry <phase> <task> -r "..."` command.
- `-s/--summary` is optional on `phase-commit` (default `<phase title>: <outcome>`) and `final-commit` (default `<workflow goal>: <outcome>`).
- `workflow start --help` and the "Add files to phases or tasks" advice show the plan JSON with `files` on a phase and a task.
- `init` also adds `**/.snipara/receipts/` (review and check receipts) to `.gitignore`. They showed as untracked in every session, and one was committed by mistake.
- `workflow phase-start` gives hosted recall the phase's task titles and files as its `task` (the query stays the phase title, which the judge answers best), and leaves out a served memory whose source paths share no file or parent folder with the phase's files; it says how many it left out, and a memory left out is not counted as served to the phase in its memory feedback. Sessions were served memories about another project's storage or rehearsal.
- `workflow phase-commit` is faster: it no longer runs the memory guard's recalls, which could not block there (no intent or destructive action is proposed), and it sends the journal checkpoint, the judgment close and the memory feedback at the same time. Sessions saw 14 to 19 s.
- The weighted input figure is a whole number (cached input divided by 10, rounded up), so the limit and the printed figure agree; an empty `--summary` or goal falls back to the default text.

Review and verdict:

- `review` compares with the merge-base of the remote default branch (`origin/HEAD`, else `origin/main`, `origin/master`, `origin/dev`), never a stale local `main`, and prints the base on its first line. A worktree 143 commits behind reviewed a 2 M-character diff that held other pull requests. When HEAD is already in the default branch it reviews `HEAD^1..HEAD`.
- `review --files <paths...>` and `--exclude <paths...>` review part of the range; `--max-diff-chars` (default 60 000, at most 400 000) sets the cut. A cut review reads `partial (diff cut at N of M characters)` and lists the files not seen in full, never plain `pass`; `--json` carries `truncated`, `coveredFiles` and `unreviewedFiles`. A pass with open findings reads `pass with findings (1 major, ...)`.
- One review receipt per tree and range (base plus `--files`/`--exclude`), with the files it covered and a hash of each file's diff. A second review of the same tree no longer replaces the first one and its findings.
- `verdict` counts coverage file by file against the default base: covered on this tree, carried over from an older review because that file's diff is unchanged, or not covered (`use review --files`). A narrow `--base` no longer makes the whole branch `verified`. The newest review that covers a file decides it, so a fixed file stops carrying an old blocker once it is reviewed again; on an unchanged tree every finding still counts. A blocker that names no file (or a file outside the diff), and a `blockers` verdict with no located finding, stay with a carried review until a newer review covers its files, so merging the default branch cannot clear them. It says that only blocker findings block `verified`.
- On a tree with uncommitted changes, `verdict` gives one reason and names the modified files, instead of three causes.
- A Sandbox `validation run` that passes on a clean commit records a check receipt (under `.snipara/validation/companion-checks/`), so it counts in `verdict` without `record-check`.
- `record-check` names its file with a slug and a hash of the check name; a long name failed with `ENAMETOOLONG`.
- `workflow phase-start` and `workflow resume` say when review or check receipts are stale for the current tree (for example after merging the default branch), how many files keep their review coverage, and what to run. Only `verdict` said so before.

Collaboration:

- Each git worktree has its own collaboration actor. When the actor comes from the shared config's `sessionId`, Companion adds a hash of the worktree (`<sessionId>:wt-<hash>`); `--actor-id` and `SNIPARA_AGENT_ID` still win. All worktree sessions used to carry the same actor, so the guard ignored each other's leases and answered CLEAR on files two PRs really changed. The first collab command in each worktree (`start`, `claim`, `guard`, `watch` or `release`, and `workflow start` or its release) releases the hosted leases recorded there under the old shared actor, once; a lease whose release fails stays active, and the message gives the `collab release --lease-id` command for it. Heartbeat and release of such a lease use its old owner from any worktree.
- `collab claim` applies `--actor` and `--branch` on every claim (the branch defaults to the worktree's current branch). They were ignored once a work session existed.
- Claims are smaller: a symbol is claimed only when its lines overlap the file's changes against the merge base with the remote default branch (or its uncommitted changes), each symbol once in its original case, and no blanket module symbol. Manual claims expire after 4 hours unless `--ttl-seconds` is given (they had no expiry). The claim prints how many files, symbols and surfaces it holds. 17 files used to become 294 resources and 375 leases. An untracked file counts as changed throughout; the changed lines of all files come from one `git diff`.
- `collab guard` checks the other worktrees of the repository: a file that one of them changes (uncommitted, or committed on a live branch: not yet in the default branch, upstream not deleted, a commit in the last 3 days) is reported as `sibling_worktree_overlap`, naming the worktree and branch. It is a `REVIEW_REQUIRED` warning: it fails the guard only with `--enforce`, and `--ack-review-only` accepts it after a look. It works without a remote default branch (uncommitted files only), skips bare and prunable worktrees, does not depend on Git's message language, and recognizes its own worktree through a symlinked path.

## 9.4.4

Feedback from the CRM questions sprint (2026-12-02):

- A `partial` outcome no longer reads as `blocked`. `task-commit --outcome partial` keeps the phase in progress and the workflow active; `phase-commit --outcome partial` marks the phase `partial`, moves on to the next phase, and counts as closed for the phases and tasks that depend on it. `phase-start <id>` reopens it. Before, both set the phase and the whole workflow to `blocked`, and the next phase was the partial one again. `blocked` is unchanged.
- `workflow task-commit <phase> <task> --done-by "<session, branch or PR>"` records a pending or blocked task that another session did, without starting it here (which needed its context receipt). The reference is kept on the task (`doneBy`) and in the memory summary. Without `--done-by`, the refusal of a task that is not in progress now names the option.
- `config --json` prints the configuration as JSON and exits 0; the API key is reported as set or not, never printed. It used to exit 1 on the unknown `--json`, which looked like a broken configuration.
- `workflow start` prints each kind of plan advice (such as "Add simple tasks to phases") once per repository; `--json` and `--detail` still carry the whole list. The record is `.snipara/workflow/plan-advice-seen.json`.
- A `partial` task can be resumed. When a phase has no other task left to start, `phase-start <id>` sets its partial tasks back to `pending` (the partial attempt stays in `attemptHistory`) and starts the next one, context tasks included; `task-retry` accepts a partial task too and resets the task itself, not its declared recovery task. A task that used all its attempts stays `partial` (still closed for its dependents), and `phase-start` says so. Before, a partial task with a context request could not be started again.
- A task closed with `--done-by` no longer stops `phase-commit` and `final-commit`, which asked it for a local context receipt that only the other session had. The exemption holds only while the task is closed: `task-retry`, `phase-start` reopening a partial task, and a local `task-commit` clear `doneBy`, so a new attempt needs its own context receipt.

## 9.4.3

- `init` also adds `validation/` (Sandbox validation receipts), `producer-loop/`, `code-overlay/` and `code-impact/` to `.gitignore`, each as `**/.snipara/<folder>/`. Companion writes them too, and they showed up untracked in the Vutler worktrees (76 validation files, 52 producer-loop files). `.snipara/project` (the project binding) and `.snipara/plans/` stay committable.

## 9.4.2

- `init` adds Companion's local state folders to `.gitignore`, next to `/.snipara/companion/`: `workflow/`, `collaboration/`, `context-pack/`, `team-sync/`, `activity/` and `stuck-guard/`, each as `**/.snipara/<folder>/` so the copies that hooks create in a subfolder are covered too. Before, a `git add .` put them in a commit (first seen in a FacturaDirecta session). Lines already present are kept, nothing is added when `.snipara/` is already ignored, and a second run changes nothing.

## 9.4.1

- When hosted search abstains, `workflow task-start` (and `phase-start`, which starts the next task) still stops with no change to the workflow state, but the error now names the task, its context query and the server's diagnostics (status, `no_supporting_source`, judge minimum and best probability), and says how to go on: remove `contextRequest` from the task or narrow its query. The message keeps its first words, so existing matches still work.
- A task with no `title`, `name` or `action` takes its title from its own `query`, `goal` or `description` (whitespace collapsed, 80 characters at most) instead of `Task 1, 2, 3`. A string task keeps its own text as its title.

## 9.4.0

- `workflow phase-commit` no longer reports a skipped feedback send as if nothing reached hosted memory. The receipt prints the hosted write of the phase summary (`Memory: stored N, not stored M`, counted by the server so a stored structured Why Capture decision counts, with each reason, such as `session_log` or `no_durable_signal`) apart from the feedback on served memories (`Memory feedback: ... send skipped (no memory was served in this phase)`), and gives a hint when nothing durable was stored. `--json` adds `stored`, `notStored` and, for a skipped send, `sendReason` (`none_served`, `local_only`, `not_configured`).
- `workflow start` on an open workflow says how old it is, which phase it stopped in, and both ways out: `final-commit --outcome abandoned` to close it as it stands, or `--force` to replace it. `--force` now copies the replaced state to `.snipara/workflow/archive/` first; it used to be overwritten.

## 9.3.2

- A FULL `phase-commit` can record its checkpoint in a long host session. Total input counts the cached context each response re-reads, so a session with a large context passed the 2,000,000 limit after a few responses (seen: 18.9M input, 18.6M of it cached, 78 responses) and the phase could not be recorded at all. The phase is now recorded and stderr states the stop condition; the next `phase-start` (or `task-start` of a phase not yet open) is refused in that thread unless `--accept-efficiency-excess` is passed, and a fresh thread goes on. Uncached input, responses, output and elapsed time still refuse the commit. `workflow efficiency --enforce` is unchanged.
- A scoped validation request may carry the Sandbox's new `exclude` list (paths left out of the snapshot); it was refused as an unknown field.

## 9.3.1

- `collaboration hooks install --help` names the post-commit hook that releases the checkout lease, which the command has written since 9.3.0.

## 9.3.0

- The activity timeline stays within its 4 MB read limit: the next write keeps its newest 2 MB of whole lines. Past 4 MB, every workflow command printed `artifact_oversized` for `.snipara/activity/timeline.jsonl`.
- The local collaboration state keeps the active leases and the newest 200 released or expired ones. Every commit and push added two for good.
- The checkout lease no longer outlives the commit: a new `post-commit` hook releases the pre-commit lease, a failed commit releases it on exit, and `pre-push` releases its own. `collaboration release --claimed-for <reason>` releases the active leases claimed with that reason. Run `collaboration hooks install` again to get the new hooks.
- Before an edit, Claude Code is warned when another session edited the same file in this checkout in the last 30 minutes. The warning never blocks.
- `workflow efficiency` measures a Claude Code session and its subagents from their local transcripts (`CLAUDE_CODE_SESSION_ID` or `--claude-session-id`). A FULL `phase-commit` under Claude Code now stops on exceeded thresholds, as it does under Codex.
- When the merged code impact risk is unknown, the card shows each source's score, and it drops the graph's `missing_tests` factor when it found linked tests.

## 9.2.1

- A blocked collaboration guard says what it found. Git hooks discard stdout, so only a generic title was visible; stderr now lists each finding with its resource and reason, up to five, and how to acknowledge it when every finding is review-only. Acknowledgement rules are unchanged.

## 9.2.0

- `status`, `reality-check`, `run`, `review`, `final-commit`, team sync and the other dirty-file counts now ignore local Snipara state at any depth. A nested `<package>/.snipara/` folder (for example `packages/cli/.snipara/collaboration/`) no longer shows as "Dirty files: 1". One shared helper (`runtime/local-state-path`) filters any path with a `.snipara` segment and asks git to exclude it, so an untracked parent folder is not collapsed into one dirty entry.
- `recall -q "<text>"` prints the query. The hosted compact answer omits it, so the line was empty; the requested query is now filled in.
- `brief` with no changed files reports code impact as skipped (`impact_skipped`) and not as unavailable (`impact_unavailable`): impact was never asked for. A resume context failure of the hosted `snipara_resume_context` tool is still reported as it is; the 404 comes from the hosted server's own call to the web app, not from the CLI.
- `code impact` now links more tests to a changed file. A test whose name starts with the file's name followed by `-` or `.` (`sandbox-validation-reuse.test.js` for `sandbox-validation.ts`) is listed, and so is a test of the same package that names the file's path in a string literal, as tests that load a source file by path do. Only the package's own tests are scanned, at most 400 files and 64 KB of each, and only files that exist are listed. A generic name such as `route.ts` still links only the tests in its own folder.
- `code impact` no longer reports a dirty working tree because of local Snipara state. Untracked or modified files under any `.snipara/` folder are left out, so a checkout whose only change is `.snipara/collaboration/` selects the graph by its commits and not by `working_tree_dirty`. Untracked folders are now listed file by file, so a `.snipara/` folder inside a new untracked folder is seen for what it is.
- `doctor` always reports. It printed only the managed toolchain status unless `--deep` was given and no toolchain was configured. It now adds a `checks` list (`name`, `status` of `pass`, `warn` or `fail`, `detail`) and `companionVersion`: the Companion version, the project configuration and where it was found, whether the hosted endpoint answers (5 second limit, a failure is a finding), the `snipara-sandbox` on `PATH` with its version and whether `validation run` has `--scope` (3.2 or newer), and whether Docker answers. The existing toolchain fields are unchanged.
- `recall` waits 30 seconds instead of 15 for the hosted answer, because it took up to 11 seconds with eight calls at once and timed out under load. `--timeout-ms <number>` sets the wait, as `query` does.

## 9.1.0

- `query` no longer adds the project's linked shared collections to every answer. It was on by default, so a question with nothing to find came back with the team standards instead of an empty result, and each answer spent budget on text that was not ranked against the question. The hosted tool has excluded it by default since 2026-11-13. `--shared-context` asks for it; `--no-shared-context` is still accepted.
- `reality-check --json` prints the first findings and registry entries (23 KB instead of 36 KB on this repository); `--detail` prints them all.

## 9.0.0

Breaking: the commands that printed megabytes are compact by default, and `controller-bridge` is removed.

- `brief --json` prints the impact card and the compact verification plan in place of the full results: about 26 KB on this repository, where it printed 14.7 MB. `--detail` prints the full results; they are also written under `.snipara/`.
- `session-bootstrap` asks the server for the documented budget of 2,000 tokens when none is given; the server's own default returned about 8,000. `--json` drops the authority, provenance and owner blocks of each memory (`--detail` keeps them): 19 KB instead of 222 KB here.
- `collaboration status --json` prints counts of the accumulated local resources by kind, the first files and the active leases, instead of the whole local state: 9 KB instead of 527 KB. `--detail` prints the full state.
- `team-sync what-changed --json` bounds the hosted answer (first items of each list, cut strings, no authority blocks): 32 KB instead of 206 KB. `--detail` prints it whole.
- Removed: the `controller-bridge export` and `controller-bridge project` commands and the `exportControllerBridge` and `projectControllerBridge` exports. They fed the Controller of the retired Orchestrator.
- The managed local-work toolchain is Companion 9.x and Sandbox 3.5 or a later 3.x. Companion 8.x bundles are refused as `toolchain_version_incompatible`; reinstall with the current create-snipara.

## 8.0.0

Breaking: scoped validation no longer goes through Orchestrator.

- `validation run --scope` calls `snipara-sandbox validation run --scope` directly; Sandbox 3.2 or newer coordinates the lock, the reuse index and the receipt itself. Companion no longer starts `snipara-orchestrator`, and a managed toolchain's Orchestrator component is no longer run.
- Removed: the `--orchestrator-command` option of `validation run`.
- Changed outcomes: a missing Sandbox, or one older than 3.2 (no `--scope`), answers `sandbox_update_required` before anything runs (was `orchestrator_update_required`). After a launch, a timeout, an oversized output, a process failure or a malformed answer keep the status `validation_reuse_needs_review`, with the reason codes `sandbox_process_timeout`, `sandbox_output_limit`, `sandbox_process_failed` and `sandbox_response_invalid` (were `orchestrator_*`).
- Sandbox does not read the reuse index written by Orchestrator (`.snipara/orchestrator/validation-reuse/`), so the first scoped run after the upgrade executes fresh.
- The managed local-work toolchain no longer needs Orchestrator: a bundle is Companion 8.x and Sandbox 3.4 or a later 3.x. A bundle that still declares Orchestrator 2.1 or a later 2.x is accepted, its file is verified like the others, and it is never run. Bundles with Companion 7.x or a Sandbox older than 3.4 are refused as `toolchain_version_incompatible`; reinstall with the current create-snipara.

- `code impact` and `verify` resolve a target typed from a package folder. From `apps/web`, `--changed-files src/app/route.ts` used to match nothing: no dependents, coverage unknown, and hundreds of unrelated tests, with a success exit code. The path is now rewritten relative to the repository root, as is an absolute path.
- A generic file name no longer links every test of that name. `route.ts` used to list every `route.test.ts` of the package (77 in this repository); it now lists the ones in the matching folder, and none by name when no folder matches and more than three files share the name. Copies of the repository under `.snipara/` and `node_modules/` are never listed as tests.

## 7.0.1

- Companion finds the project configuration from a package inside a monorepo. The lookup stopped at the nearest directory holding any workspace marker, so a package with its own `package.json` or `.snipara` state folder (`apps/web`, for example) reported "Not configured" while the configuration sits at the repository root. It now climbs to the nearest ancestor that holds `.snipara/companion/config.json` or `.snipara/project`. A package that declares its own project keeps it, and the home directory is never read as a workspace.

## 7.0.0

Breaking: `code impact` (and its `impact` alias), `verify` and the `snipara_local_code_impact` tool answer with a compact card by default.

- `code impact --json` prints a `snipara.code_impact.card.v1` card of about 2 KB: the targets, the files that depend on them (with the importing line, and the symbols the hosted graph names), the files that reach them through others, the files they depend on, the existing test files to run, coverage, risk and its reasons, up to three warnings, and `detail`, the repository-relative path of the full result (`.snipara/code-impact/latest.json`). The text output prints the same card. Add `--detail` for the previous full result on stdout. On this repository the default answer for one file went from 214 KB to 2.1 KB.
- Tests in the card are existing files only, and linked to the change: test files named after a target inside its package (`verify.ts` gives `test/verify.test.js`, `test_verify.py`, `verify_test.go`), tests that depend on it directly, and recommended tests that exist on disk. A recommended test path that does not exist is dropped. Only when none is linked does the card list the nearest tests that reach the target through other files; `tests.basis` says which (`linked`, `transitive`, `none`).
- Local risk counts dependents only. It used to count every file the traversal reached, including the files the target depends on, so a file with many imports and no dependents scored high. The local result gains `dependentFiles` (upstream files to the traversal depth, nearest first) and `dependentsTruncated`. The dependents are traversed as files, so a module used by many files is no longer cut short by the number of its call sites (`api/client.ts`, imported by 28 files, was `unknown`; it is now assessed).
- The local risk score is recalibrated. It summed one weight per traversed symbol and saturated at 100 for three dependents; it now sums one decayed edge weight per dependent file on a logarithmic curve: `criticality * (16*log2(1+directWeight) + 6*log2(1+transitiveWeight)) + truncationPenalty + semanticRiskPoints`. The target's unresolved outgoing references are reported but no longer scored, and its public contracts count only when something depends on it. On this repository: a file with no dependent 0 (low), `verify.ts` with 3 dependents 60 (medium, was 100), `code.ts` with 8 83 (high), `config/store.ts` with 28 100 (high). A cut among the files the target depends on no longer makes the impact incomplete; only a cut among its dependents does.
- The hybrid merge keeps the dependents of the hosted compact brief (`dependents.dependents[].file_path`); they used to be dropped from `impactedFiles`.
- The local overlay indexes the whole repository on ordinary repositories: the default `--max-files` is 5000 (was 2000), and when the cap is reached the files dropped are the farthest from the targets, not whatever sorts last alphabetically. The warning says how many supported files were left out.
- A source file over the per-file size cap (1 MB) is indexed for its imports only, up to 8 MB, instead of being excluded; its dependents stay visible and a `local_overlay_imports_only` warning names it. One generated file over 1 MB used to make every impact in the repository `incomplete` with an `unknown` risk.
- The local overlay resolves the imports most of a real repository uses: TypeScript `paths` and `baseUrl` from the nearest `tsconfig.json` (relative `extends` followed), `./x.js` written for `./x.ts`, Python absolute imports from the project folder (`from src.services.x import y`), and Python relative imports (`from .x import y`, `from . import x`), which were not extracted at all. On this repository `apps/web/src/auth.ts` went from 0 dependents to its 31 importers through `@/auth`, and `local_overlay.py` from 0 to its package and its test. Extractor version 4: the first build after upgrading re-reads every file.
- `verify` prints a `snipara.verification_plan.compact.v1` plan: the checks in the order to run them, the gaps, the impact card in place of the full code impact, a short judgment, and `detail` (`.snipara/verify/latest.json`); `--detail` prints the full plan. On `verify.ts` it went from 221 KB to 5 KB. The tests linked to the change come first, as one command per package that runs only them with the package's own runner (vitest, jest, `node --test`, mocha, pytest, `go test`), after its `pretest` and with the test script's leading environment, for example `pnpm --filter snipara-companion pretest && SNIPARA_COMPANION_SKIP_NPM_VERSION_CHECK=1 pnpm --filter snipara-companion exec node --test test/verify.test.js`; the package's whole suite comes after lint and type-check. `verify --skip-impact` and `task verify` find the tests named after the changed files too.
- The `snipara_local_code_impact` tool of `code mcp` and `code serve` returns the card; pass `detail: true` for the full result.
- A rebuild of the overlay skips files whose size and modification time are unchanged, and reuses the cached edges and semantic model when no file, tsconfig file or resolver version changed. Each impact asks Git for the repository root once instead of six times and reads `git status` once. A repeated local impact on this repository takes about 1.9 s.
- `.snipara/` is never indexed as source, as the filesystem fallback already did, and Git no longer walks it: building the overlay of this repository went from about 11 s to 1.3 s. Reusing cached per-file extraction is one lookup per file instead of a scan of the whole cache, and resolving file imports builds the set of indexed files once instead of once per import. A local `code impact` on one file of this repository takes about 3 s, down from about 10 s.
- The managed local-work toolchain accepts Companion 7.x, with Orchestrator 2.1 or a later 2.x and Sandbox 3.x unchanged. It used to accept only Companion 6.x, so a toolchain create-snipara 2.2.14 installed (Companion 6.0.0) is refused as incompatible by this version.

## 6.0.0

Breaking: removes the Companion side of the frozen Orchestrator Controller.

- The Controller integrations left with the frozen Orchestrator (its last release is 2.1.0). Removed: the `controller-cockpit` command; `task decide --refresh-dossier`, `--controller-id`, `--candidate-id` and `--orchestrator-bin`; the `--emit-orchestrator-handoff`, `--auto-route-orchestrator` and `--orchestrator-policy-source` options of `workflow run` and `team-sync`, so Companion no longer writes `.snipara/orchestrator/handoff.json`. Passing one of them is now an unknown-option error.
- JSON output: `workflow run` no longer carries `orchestrator_recommendation`, `orchestrator_handoff` or `automatic_setup.orchestrator`; `team-sync` no longer carries `orchestratorRecommendation` or `orchestratorHandoff`. The task card no longer has an `orchestrator` capability or a `dossier`, and its managed progress never reports a fresh Controller recommendation.
- Library exports removed: `buildControllerCockpit`, `getOrchestratorRecommendation`, `formatOrchestratorRecommendationReason`, `shouldSuggestOrchestratorForWorkflow`, `buildOrchestratorHandoff`, `writeOrchestratorHandoff`, `ORCHESTRATOR_HANDOFF_RELATIVE_PATH`, `managedTaskRuntime` and the `AutomaticOrchestratorSetup` type. `buildAdaptiveWorkRoutingRecommendation` stays.
- `lead-plan --json` no longer suggests `snipara-orchestrator team-sync gate` as its `nextCommand`. `doctor` and the capability status describe Orchestrator as deprecated and no longer suggest installing it; it is still detected because scoped Sandbox validation (`validation run --scope`) delegates to it until the Sandbox CLI accepts `--scope`.
- The managed local-work toolchain accepts the generation create-snipara installs: Companion 6.x, Orchestrator 2.1 or a later 2.x, Sandbox 3.x. It used to accept only Companion 4.x and Orchestrator 1.x, so a toolchain installed by create-snipara 2.2.12 (Companion 5.2.0, Orchestrator 2.0.0) was refused as incompatible.

## 5.2.0

- `workflow run --mode auto`, the default, is now an alias for STANDARD. It used to pick LITE, FULL or orchestrate from keywords in the query; declare `--mode lite`, `full` or `orchestrate` to get those depths. A query that used to land on LITE by its wording now makes STANDARD's hosted retrieval, and one that used to land on FULL no longer gets a plan and checkpoints unless `--mode full` is passed.
- Companion no longer recommends Orchestrator on its own. `team-sync` and `workflow run` return a null `orchestratorRecommendation` / `orchestrator_recommendation` unless a handoff is requested with `--emit-orchestrator-handoff`, a declared `--mode orchestrate`, or a workspace auto-route policy. Keywords, changed-file counts and Team Sync collisions only annotate a requested handoff.
- `workers local probe` and the adaptive routing of `workflow run` resolve local workers in process, without calling `snipara-orchestrator`. The gateway source is `companion_local`.
- Local worker scope patterns match the way Python's `fnmatch` reads them: a `]` right after `[` or `[!` is literal, reversed ranges match nothing, and literal punctuation such as `-` outside a class no longer makes a pattern such as `src/my-*.ts` refuse every scope.

## 5.1.7

- `review` and `verdict`: `review` hands the diff of the current commit to a separate reviewer in a fresh read-only session and keeps its findings in a receipt bound to that commit; `verdict` says whether the commit is `verified`, `partial` or `not verified`. Neither blocks.
- `workflow phase-commit` and `final-commit`: leases are released with the work session recorded at workflow start. A session identity that changed since the start no longer leaves every lease active behind an "ok" receipt.

## 5.1.6

- `validation`: `--run-id` is offered only on `verify`, `status` and `cancel`, the actions on which Sandbox accepts it; elsewhere it is refused before any Sandbox call.
- `validation`: a Sandbox that rejects an option is reported as `sandbox_incompatible`, and one that runs and fails as `sandbox_command_failed`, instead of "Sandbox is not available".

## 5.1.5

- Phase brief: each of up to three memories is shown with up to 380 characters (the section used to hold 230 characters in all, which left the second memory as a bare id).
- `workflow final-commit`: the refusal for open tasks now says how to close the workflow as it stands (`--outcome partial` or `abandoned`).

## 5.1.4

- Recall made before a task: the phase brief sends the task with its memory recall, and `recall --for-task` does the same from the command line. The server then also reads what other agents of the project recorded, examines more candidates, and keeps a memory when it applies to the task.

## 5.1.3

- Context query in references mode: the chunk references (`section_refs`) now reach the caller; they were dropped by the client.

## 5.1.2

- Phase brief: the workflow's own file claims are no longer listed under Other sessions.

## 5.1.1

- Phase brief: the Risks line fits its section, Context is read from sources instead of references, and the workflow's own session is no longer listed under Other sessions.

## 5.1.0

- Add a bounded phase-start brief with plan tasks, indexed code dependents, other active sessions, recalled memories and source references; retain full lookup results in the existing detail file.
- Keep hosted lookups concurrent and time-bounded, with local-only and --no-brief fallback; preserve served-memory outcome tracking.
- Add advisory plan-shape guidance and scaffold examples with files and simple tasks.
- `query` prints the sources only; `--diagnostics` restores retrieval diagnostics and timings.
- The phase brief Risks line uses the dependents list of `snipara_code_impact` when the server provides it.
- `code callers`, `imports` and `neighbors` print one line per caller or dependent file in text mode; `--json` keeps the full answer.

## 5.0.0

- Remove the swarm and htask commands, --swarm-id flags, related doctor checks and routing hints, and featureTitle/workstreams handoff inputs.
- Forward memory sources, preserve workflow session boundaries and record outcomes; update commit guards and stuck-session handling.
- Migration: remove deleted commands, flags and handoff fields from scripts; use the retained workflow and collaboration commands.

## 4.2.4

- Keep routine Team Sync handoffs and status reads continuity-only, preventing repeated handoffs from adding durable pending memories. Preserve explicit durable Why Capture and phase/final decisions.

## 4.2.3

- Skip hosted routing-policy discovery for ordinary LITE workflows; preserve explicit routing, active local policy and Orchestrator handoff requests.
- Keep bounded task guidance in LITE regardless of file count unless multi-phase work is requested.
- Distribute four concise, optional agent skills for direct fixes, sourced answers, task resumption and context retrieval.

## 4.2.2

- Propagate collaboration guard failures and run the pre-commit guard before mutating staged files.

## 4.2.1

- Forward validation scope only to Sandbox commands that accept it, while preserving scoped coordinator runs.

## 4.2.0

- Present shared immutable task references and conservative evidence-derived progress.
- Resolve compatible managed local-work peers and derive coordinated validation lots automatically.
- Add lightweight diagnostics and a pinned native MCP launcher; preserve standalone compatibility.

## 4.1.0

- Add metadata-only validation profiles, canonical request inspection and reviewed request preparation through Sandbox 2.5.
- Expose a shared coordination root for CLI/MCP runs and retain structured environment-choice causes.

## 4.0.2

- Match the public Sandbox command contract: pass evidence stores only to run, verify, status and cancel; keep gate, choose and diagnose compatible.

## 4.0.1

- Delegate scoped local validation runs to Orchestrator for shared execution exclusion and freshly verified Sandbox receipt reuse. Preserve original run identity and report reuse separately.
- Keep legacy unscoped execution available; require compatible Orchestrator for coordinated runs and never silently fall back after uncertain execution.
- Match Sandbox's capability-bound scope v3 while preserving empty-capability v2 identities.

## 4.0.0

- Breaking CLI JSON contract: `workflow resume --json` returns a versioned compact overview by default. Existing full-payload consumers must add `--detail`; HTTP What Changed stays full by default. This migration requires a major Companion release.

- Add explicit current/history/as-of recall controls; refuse silent current-view fallback when an older hosted server does not confirm historical intent. Retention and source access remain current constraints.
- Make missing or capped local/hybrid impact applicability explicitly unknown; prioritize requested files and exclude nested repositories. Verification and judgment consumers require inspection for incomplete or unrecognized applicability instead of displaying ready; workflow closeout retains that requirement.
- Preserve bounded dirty-repository observations and explain checkpoint failures; preview repairs and link explicit refreshes without refreshing proof or budgets.
- Refuse final completion while any managed task or phase remains unresolved.
- Provide compact resume output with an explicit detailed view, and read-only task intent guidance without mandatory hosted calls for a small local edit.
- Distinguish discovered tools from qualified execution and preserve bounded Sandbox diagnostic causes/deadlines.
- Keep editable saved evidence, observed execution and current proof eligibility distinct. Publication and activation require separate release authorization.

## 3.10.0

- Add opt-in `agent-context memory-pilot` for automatic exact-source observation
  validation/invalidation and fresh code/review/resume receipts. Recoverable
  evidence failures stay candidates; semantic judgments escalate only when the
  deterministic verifier cannot decide safely. No hosted memory policy changes.

## 3.9.0

- Project routine task supervision into public task cards, identifying the agent or human responsible for the next bounded action. Keep proof, execution and integration authority explicit.

## 3.8.0 — candidate

- Add standalone Sandbox validation adapters with explicit scoped environment choices, preserved failure evidence and no silent host fallback.
- Bound runtime output/process groups, stop owned children on completion/interruption, reject malformed/expired choice and run identities, and preserve mandatory proof gates across resume.
- Repository validation qualifies macOS/Linux Docker; packages remain unpublished until release approval.

## 3.7.4

- Fix hosted workflow session creation by separating logical workflow identity from the server-issued session ID. Reuse persisted IDs for claims and release, scope mappings by project, actor and worktree, and skip hosted claims when session creation fails.
- Cover session creation, repeated starts, distinct workflows/actors, refusal and lease release.

## 9.2.0

## New In 3.7.3

- Restores source-bound Controller return projection for exact runtime context:
  re-reads the bound context map, checks its hash and version, and reconstructs
  the complete bridge identity. Verifies the Controller task context while
  accepting Python's null representation of an omitted optional target attempt.
  Regression qualification covers the corrected 3.7.2 candidate and the 3.7.3
  release artifact; public round-trip tests assert the selected CLI version.

## New In 3.7.2

- Bundles the ESM-only runtime dependency graphs for the CommonJS Node 18
  entry point, preserving the declared engine range. The public source mirror
  carries the same build configuration.

- Applies the canonical workflow version gate in the task facade before reading
  or admitting a task. Unknown or missing versions refuse without creating a
  partial task; existing workflow v1/v2 remain readable.

- Documents exact local artifact installation, additive contract compatibility
  and independently optional Companion/Orchestrator use. Public integration
  suites can explicitly target an installed CLI and reject an invalid override
  instead of silently testing the checkout build.

- Adds a five-step local task facade and immutable local/GitHub intake, with no
  required account, Orchestrator or implicit worker/network calls.
- Exports exact task source bodies through the optional reviewed Controller
  bridge while preserving legacy reference-only contracts and authority gates.

- Adds local work-state checkpoints and revalidated resume briefs with decisions,
  reasons, failed attempts, bound evidence, remaining checks and next actions.
- Preserves initial dirty changes and detects HEAD, index, source and artifact
  drift; keeps offline snapshots historical and Orchestrator optional.
- Rejects unsafe context-pack paths, linked files and altered saved content before use.

- Compiles numeric and explicit planner identities into one validated workflow graph,
  retaining task-specific retrieval parameters and advisory operation metadata.
- Loads required source chunks before starting context-bearing tasks, with bounded
  context packs, per-attempt receipts, source identity checks and preparation deadlines.
- Preserves context preparation through phase commands and restores verified local
  snapshots when hosted session context is unavailable; snapshots do not imply freshness.
- Rejects marked MCP error results and keeps task preparation failures separate from
  executed attempts, task correctness and independent objective acceptance.

## New In 3.7.1

- Preserves expected results and bounded source context in Controller task queries;
  binds the projection version to the existing immutable bridge identity while retaining legacy exports.
- Separates caller-declared completion, source-verified local task proofs and unchecked objective acceptance in reports.
- Adds bugfix, feature and legacy presets to the existing workflow scaffold command.
- Adds a replayable repository validation campaign for local checkpoint continuation across native hosts.

## New In 3.7.0

- Adds Controller progress and cockpit commands backed by Orchestrator receipts,
  including candidate review, bounded repair and Feature acceptance status.
- Adds an opt-in Controller bridge to managed workflows. Advisory progress
  cannot complete a Companion phase or replace its verification evidence.
- Keeps local candidate landing separate from repository promotion and package
  publication, with explicit status for each gate.

## New In 3.6.24 - 2026-09-21

- Makes `workflow run` use AUTO mode by default and adds French intent signals
  for LITE, STANDARD, FULL, and ORCHESTRATED routing.
- Reports an automatic setup card showing when Companion, hosted memory,
  Orchestrator, and policy-gated workers are selected.
- Keeps standalone `snipara-memory` opt-in and worker execution policy-gated.

## New In 3.6.23 - 2026-09-14

- Adds opt-in strict closeout for `workflow task-commit` and
  `workflow phase-commit`, requiring passed verification evidence before a
  task commit and requiring all declared phase tasks to be completed or
  skipped before hosted workflow writes.
- Keeps the default workflow behavior backward-compatible while making strict
  mode suitable for release, security, and multi-agent dogfooding.

## New In 3.6.22 - 2026-09-12

- Saves explicit session summaries and file checkpoints to the hosted journal,
  requiring a journal entry id before reporting success or rotating the session.
- Retains bounded, redacted local receipts and supports `session-end --retry`
  after a failed write. Empty checkpoints are explicitly skipped.
- Supports summary input through stdin and host session ids for Codex Stop hooks.
  Reports telemetry delivery separately from journal persistence.

## New In 3.6.21 - 2026-08-31

- Requires manual device-code entry and explicit all-project consent for the
  personal user-key flow.
- Reports a 30-day personal-key expiry and rotates the previous key on login.
- Uses cryptographically random local session identifiers.

## New In 3.6.20 - 2026-08-23

- Dogfoods the local Agent Context manifest in managed workflow task envelopes.
- Carries the selected agent, manifest hash, role-scoped sources, memory policy,
  and explicit Hosted MCP retrieval commands into `workflow task-start` and
  `workflow task-next`.
- Keeps repositories without an Agent Context manifest compatible and adds
  explicit `--skip-agent-context` and override controls.

## New In 3.6.19 - 2026-08-16

- Adds the non-blocking, fingerprinted `git_diff` evidence adapter for
  `smallest_safe_diff` and records five real Git-history replay cases for
  calibration.

## New In 3.6.18 - 2026-08-16

- Adds a local lockfile/manifest evidence adapter for direct installed-dependency
  checks, with bounded versioned receipts and fail-closed unresolved states.
- Adds the `--minimum-change-dependency` option to code-impact review commands
  and keeps minimum-safe-change review non-blocking.

## New In 3.6.17 - 2026-08-16

- Adds the evidence-linked `docs bootstrap` command to the Companion package.
- Keeps preview read-only and protects an existing output unless `--force` is explicit.

## New In 3.6.15

- Adds typed `minimumChangeEvidence` forwarding for hosted context queries and
  code-impact reviews, including bounded provenance and preservation-guard
  receipts.

## New In 3.6.14

- Adds opt-in `--minimum-change-mode review` forwarding for hosted context
  queries and code-impact reviews, including the evidence-backed
  minimum-safe-change receipt in answer packs.

- Lets managed `pre-commit` and `pre-push` hooks receive an explicit,
  one-operation review-only acknowledgement through
  `SNIPARA_COLLABORATION_GUARD_ACK_REVIEW_ONLY=1`; the hook immediately
  re-runs without the flag so blocking leases and hard conflicts remain
  enforced.

## New In 3.6.13

- Adds a native spec-driven `feature` workflow for durable `spec.md`, `plan.md`,
  and `tasks.md` artifacts.
- Supports both Hosted Snipara plans and numbered local `plan.md` phases,
  normalizing either source into the existing managed workflow chunks.
- Keeps `.snipara/workflow/current.json` as the only runtime workflow state and
  protects existing artifacts unless `--force` is supplied.

## New In 3.6.12

- Adds workflow-backed Outcome Intelligence preview with bounded session
  correlation and shadow-only receipt propagation.
- Hardens continuity handoff artifacts with recursive secret/path redaction and
  canonical project-bound output validation.
- Adds workflow proof collection for AC-1 evidence without changing the Agent
  Context manifest or hosted policy.

## New In 3.6.11

- Adds Snipara-specific lead, code, review, and security role adapters for
  isolated Agent Context retrieval.
- Scopes the AC-1 evidence status gate to the current manifest hash and reports
  historical receipts excluded from the current readiness calculation.

## New In 3.6.10

- Captures rationale-shaped messages from verified standalone commits through
  Why Capture, carrying commit SHA and changed-file provenance while keeping
  candidates pending human review.
- Skips automatic commit capture during managed workflows so phase/final
  rationale is not duplicated.

## New In 3.6.9

- Auto-accepts only `info` and `watch` Advisor recommendations in managed
  workflows, with an auditable `policy_auto` source and stable reason codes;
  `risk` and `block` recommendations still require explicit authority.
- Adds an evidence-derived Judgment Resolution V1 beside the immutable original
  card. Verification-only warnings can become `ready` after a completed outcome
  and matching passed evidence, while failed evidence, collaboration blockers,
  `resolve_blocker` actions, and explicit blocked decisions remain hard blocks.
- Preserves superseded responses and refreshed cards in bounded local history,
  and normalizes older Judgment V1 states without a migration or schema reset.
- Makes action-to-evidence matching explicit for tests, type checks, lint,
  builds, package review, deployment/guard review, impact inspection, and Team
  Sync handoffs.

## New In 3.6.8

- Redacts macOS workspace paths consistently when the same temporary directory
  is exposed through both `/tmp` and `/private/tmp` during timeline exports.

## New In 3.6.7

- Adds `agent-context evidence template|record|status` for the AC-1 dogfood
  loop, backed by a tamper-evident append-only local receipt ledger.
- Binds evidence to the resolved manifest and rejects claimed sources, memory
  recalls, or promotion targets outside that agent's policy.
- Reports the documented 20-task, four-role, leak-resolution, regression-proof,
  and repeated-benefit exit gates without implying that AC-2 is approved.

## New In 3.6.6

- Secures workspace and global companion configuration with owner-only
  directory/file permissions and automatically ignores the secret-bearing
  workspace config in Git.
- Makes initial document indexing an explicit `init` next step and distinguishes
  a zero-document index from an ordinary query with no relevant matches.
- Warns once per day when the installed companion is behind npm, while keeping
  offline and automated runs non-blocking.
- Enables command suggestions and help recovery for mistyped or undiscovered
  commands.

## New In 3.6.5

- Adds a local `agent-context` manifest and resolver for composing shared
  organization, shared project, and role-specific context without cross-role
  document leakage.
- Keeps new memory writes agent-local by default and exposes only explicitly
  allowed, human-reviewed project or team promotion targets.
- Ships Snipara's first dogfood profiles for lead, code, review, and security
  agents without adding a database scope or changing hosted authorization.

## New In 3.6.4

- Correlates hosted Judgment responses with their immutable snapshot, append-only
  exposure, run, and served-Judgment identities.
- Sends those canonical identities back with advisor influence receipts so the
  backend can reject mismatched client correlation data.
- Keeps hosted Judgment failures best-effort for local runs while reporting the
  failure boundary explicitly.

## New In 3.6.3

- Labels every semantic `confidence` value as an uncalibrated
  `heuristic_prior`, preserving the numeric compatibility field without
  presenting it as a measured probability.
- Loads bounded, literal project naming terms from
  `.snipara/semantic-rules.json`; teams can extend or replace English defaults
  without enabling arbitrary regular expressions.
- Keeps historical regression associations strictly shadow-only and marks
  their association strength as uncalibrated.

## New In 3.6.2

- Adds `snipara.semantic.v1` to local code overlays and impact results with
  evidence-backed public APIs, implicit contracts, architecture roles, and
  critical-versus-incidental dependency classification.
- Marks explicit TypeScript and Go exports during extraction and bumps the
  local extractor version to `3` while preserving the overlay v2 envelope.
- Adds semantic risk points to local impact, preserving every contributing
  assertion and rule as inspectable evidence.
- Merges local and hosted semantic assertions with explicit provenance in
  hybrid mode. Historical regression-path associations stay shadow-only and
  cannot silently change the risk score.

## New In 3.6.1

- Enforces `--max-nodes` as a strict total traversal budget, including seed
  symbols, so impact analysis cannot exceed the configured graph bound for
  symbol-heavy files.

## New In 3.6.0

- Upgrades the local code overlay to v2 with TypeScript Compiler API symbols,
  stable identities, and `CALLS`, `REFERENCES`, `IMPORTS`, and `CONTAINS` edges.
- Adds bounded transitive callers, neighbors, shortest paths, and impact with
  depth/direction/edge filters, cycle and node budgets, chains, and explainable
  local risk scoring.
- Reuses unchanged per-file extraction slices during sync and `source watch`.
- Adds `--source hybrid` and `--fallback-hosted`: configured dirty/ahead
  checkouts preserve the hosted canonical base plus the local delta, with
  explicit degraded provenance when hosted enrichment fails.
- Sends impact depth, direction, and edge-kind controls to hosted MCP.

## New In 3.5.10

- Reports hosted `decision_capture.created` drafts as pending Why Capture
  decisions in phase/final receipts and final reports, instead of incorrectly
  showing zero captured candidates when the memory write was deduplicated.

## New In 3.5.9

- Routes explicit `workflow phase-commit` and `final-commit` rationale through
  the hosted atomic `why` block instead of issuing a second Why Capture request.
- Exposes decision, rationale, alternatives, constraints, and observed outcome
  inputs on workflow commits while keeping candidates review-pending.
- Preserves handoff-only final commits when no structured rationale is supplied.

## New In 3.5.8

- Preserves the exact collaboration actor identity on hosted lease heartbeat
  and release requests, preventing owner-authenticated cleanup from falling
  back to the API-key actor and returning a false `403`.

## New In 3.5.7

- Bounds the best-effort hosted judgment lookup in `run` to 8 seconds instead
  of silently waiting for up to 30 seconds.
- Exposes `hostedJudgment.status` as `linked`, `unlinked`, or `unavailable` in
  JSON and prints one concise human-readable diagnostic without blocking the
  local Judgment Card.
- Compatibility note: hosted context queries now treat an explicit
  `max_tokens` value as immutable. Small conceptual or multi-hop budgets may
  return less context than older servers that silently enlarged the request;
  increase the requested budget when more context is intentional.
- Clarifies that references mode budgets the Answer Pack plus previews. Full
  referenced chunks remain retrievable and their `token_count` is planning
  metadata rather than initial response usage.

## New In 3.5.6

- Adds a managed workflow Judgment V1 loop: `workflow judgment` serves and
  persists a bounded Project Intelligence card, while `workflow
judgment-respond` records one explicit accepted, modified, ignored, or
  blocked response per recommendation.
- Uses the canonical hosted Project Intelligence Brief V2 endpoint to persist
  the served judgment identity; the endpoint now accepts validated,
  project-scoped API keys used by Companion.
- Replays the same hosted Advisor Influence receipt at evidence-bearing phase
  commits and final closeout, so one idempotent receipt advances from
  acknowledgement/application to verified outcome evidence without duplicates.
- Refuses managed final closeout when a served recommendation has no explicit
  response; Companion never manufactures an implicit ignored decision.

## New In 3.5.5

- Gives Memory Guard source-context retrieval its own bounded 30-second window
  while keeping ordinary memory recalls at 15 seconds.
- Skips Answer Pack generation and automatic decomposition for guard context so
  pre-commit and pre-final checks consume raw source sections without needless
  latency.

## New In 3.5.4

- Makes `reality-check` auto-link bounded reviewed Team Sync decisions, keyword
  document context, managed workflow receipts, and current verification
  evidence while preserving explicit CLI inputs and failing open when hosted
  context is unavailable.
- Keeps the evidence used by Reality Check inspectable in JSON and Markdown
  findings instead of using verification only as a hidden severity signal.
- Gives `query` a 30-second default timeout plus explicit search-mode,
  Answer Pack, decomposition, and shared-context controls for fast recovery.

## New In 3.5.3

- Propagates the configured Companion `sessionId` as
  `X-Snipara-Session-Id` on Hosted MCP calls.
- Labels supported retrieval calls as `snipara-companion` while preserving an
  explicit caller-provided client label and correlation context.
- Keeps correlation telemetry-only and project-scoped; authentication and
  ranking promotion remain separate contracts.

## New In 3.5.2

- Replaces the retired Windsurf preset with Kimi Code CLI across setup,
  automation, readiness, handoff, and help surfaces.
- Adds merge-safe `.kimi-code/mcp.json` installation plus a reviewable Kimi
  plugin bundle for Companion lifecycle hooks, skills, and commands.
- Keeps the Kimi adapter fail-open and requires explicit plugin installation;
  risky tool approval and Hosted MCP tenant boundaries remain authoritative.

## New In 3.5.1

- Adds Context Control V1 hosted diff/apply commands for declarative
  `snipara.project-context.json` sources.
- Binds hosted mutations to tenant-scoped server plans, remote compare-and-set
  hashes, explicit resolved Decision Requests, EDITOR API-key access, and
  detailed apply/reindex receipts.
- Keeps reconciliation add/update-only: unmanaged hosted documents are reported
  but never deleted, managed authority promotions are blocked, and stale plans
  fail before writes.
- Makes local V0 `context-control apply` enforce its review flag through an
  explicit `--approve` acknowledgement.

## New In 3.5.0

- Adds an explicit `workflow run --strong-repair` handoff contract for one
  bounded strong-adapter repair after local proof or output failure.
- Keeps Companion recommendation-only: it records final authority, proof,
  scope, and `main_agent` fallback without silently launching workers.

## New In 3.4.1

- Declares provider API keys by environment-variable name and supports
  `authorization` or `x-api-key` headers without persisting secret values.
- Resolves declared Codex and Claude CLI workers to explicit native adapters;
  unsupported generic CLI profiles fail closed.
- Preserves opt-in local routing behavior while forwarding provider auth metadata
  to the orchestrator catalog.

## New In 3.4.0

- Adds repeatable `workers execute --output-fragment` contracts.
- Fails a worker receipt closed when declared output fragments are missing,
  while preserving explicit approval, proof, and Git scope gates.
- Persists missing output fragments in the receipt for review and calibration.

## New In 3.3.0

- Adds reviewed, scoped Worker Trust Promotion commands: `workers trust
candidate`, `workers trust review`, and `workers trust status`. Promotion is
  bound to one worker profile hash, work category, write scope, expiry, and
  human Decision Request.
- Hardens `workers execute` with shell-free repeatable `--command-arg` argv,
  explicit proof requirements, conservative category escalation, provider/model
  telemetry, and exact trust-event consumption for delegated low-risk work.
- Keeps execution fail closed: explicit `--execute`, proof, scope validation,
  current profile identity, and post-run verification remain mandatory; auth,
  billing, schema, release, deploy, destructive, and mismatched scopes cannot
  inherit delegated trust.

## New In 3.2.33

- Turns `final-commit` into a structured closeout report with seven stable
  sections: what changed, why, evidence, retained decisions, decisions proposed
  for review, items not persisted, and risks plus the next step.
- Writes the same versioned, redacted report to
  `.snipara/workflow/final-report.json` and includes its path and SHA-256 hash in
  JSON output for automation and handoff verification.
- Retains phase commit and Why Capture receipts across a managed workflow so the
  report distinguishes durable stored knowledge from pending review candidates,
  duplicates, failures, and handoff-only content.
- Adds `--why`, repeatable `--evidence <status:text>`, repeatable `--risk`, and
  `--next-step` to both final-commit entry points while preserving the existing
  handoff-only memory policy.

## New In 3.2.32

- Promotes a Hosted MCP `servedJudgmentId` into the first-class Project
  Intelligence brief so `run` can persist Advisor Influence receipts without a
  fragile nested lookup or manual flag when the hosted brief already supplies
  the identity.
- Adds an explicit Advisor measurement funnel to JSON and text output:
  identity linked/missing, targeted versus unscoped, acknowledged, applied,
  verified, blocked, unmeasured, and receipt coverage.
- Stores a bounded measurement state with each first-party receipt so a runtime
  acknowledgement is never presented as recommendation-scoped application.
- Emits one stable `project-intelligence.judgment-run-envelope.v1` per `run`
  invocation. It reuses a bounded Snipara or Codex session id when available,
  otherwise generates an opaque run id, and attaches the same envelope to every
  first-party Advisor receipt.

## New In 3.2.31

- Sends phase commits, final commits, and Team Sync handoffs to project-scoped
  Why Capture with the existing goal, summary, files, verification commands,
  session reference, and commit SHA.
- Preserves reviewed-memory governance with an automatic read-only preview
  followed by confirmation only when durable rationale candidates exist; filed
  candidates remain `PENDING` in the review queue.
- Keeps capture best-effort and observable in JSON receipts and the activity
  timeline, so a Why Capture outage never rolls back a completed workflow or
  handoff and never introduces a documentation prompt.

## New In 3.2.30

- Persists an explicit `--ack-review-only` as a 15-minute, one-use
  acknowledgement bound to the exact guard profile, action, and finding
  fingerprint, so the immediately following Git hook can consume it safely.
- Invalidates that acknowledgement when findings change and never applies it
  to required acknowledgements, active conflicts, or hard blocks.
- Resolves collaboration state from `SNIPARA_WORKSPACE_DIR` or the Git
  top-level directory, preventing filtered package commands from writing a
  nested `packages/cli/.snipara/` session.

## New In 3.2.29

- Extends `workflow producer-report` with attributed gated-execution samples
  joined to their persisted supervisor reviews.
- Adds per-`workerId`/`workCategory` `workerTrust` breakdowns with execution,
  review, accepted, blocked, incomplete receipt-family, and workflow fingerprint
  counts.
- Keeps the read model deliberately supervised: every pair remains
  `probation_supervised`, `hardGateReady=false`, and lists the evidence still
  required before the separate Trust Promotion gates can be implemented.

## New In 3.2.28

- Adds bounded Outcome Loop retrieval correlation to generated Codex, Claude,
  Cursor, VS Code/Continue, and generic HTTP MCP references through
  `SNIPARA_SESSION_ID` / `X-Snipara-Session-Id`.
- Prints the active correlation session during `init` and documents the
  explicit `correlation_context.session_id` fallback for MCP clients that
  cannot inject environment-backed headers.
- Keeps the correlation identifier telemetry-only and project-scoped; it does
  not alter authentication or authorization.

## New In 3.2.27

- Scopes `context-control drift` dirty Git detection to the ProjectContext
  manifest, declared manifest sources, local Decision Requests, and
  `.snipara/context-control/` artifacts. Dirty files outside that scope remain
  visible but no longer force permanent `DRIFT_DETECTED` in shared checkouts.
- Clarifies the Context as Code V0 boundary: manifests are local declarative
  metadata and do not refresh hosted context, reconcile manifest-vs-hosted
  state, or mutate hosted memory. Hosted refresh/apply remains V1 work.
- Adds executable documentation smoke tests that run the README and full
  reference `context-control` examples against the built local CLI, closing the
  loop that previously allowed narrative examples to drift from command reality.

## New In 3.2.26

- Fixes the published `context-control plan` examples so they use the real CLI
  contract: `--summary` plus `--output`, without the nonexistent `--operation`
  or `--content` flags or an out-of-scope target.
- Adds a package-doc regression test that executes the documented command shape
  and rejects the unsupported flags if they return to the README or full
  reference.

## New In 3.2.25

- Adds `snipara-companion context-control plan` and `apply` for local,
  Terraform-style previews of Project Intelligence context mutations. Plans are
  content-hashed, pinned to the current Git base by default, and apply only
  bounded writes under `.snipara/context-control/`.
- Adds `snipara-companion context-control drift` as a read-only project drift
  report across Git state, managed workflow state, pending Decision Requests,
  saved context-control plans, and ProjectContext manifests.
- Adds `snipara-companion context-control validate --manifest
snipara.project-context.json` for Context as Code V0. The JSON manifest
  declares project context sources, tiers, authority, tags, owners, and review
  policies without uploading content or mutating hosted state.

## New In 3.2.24

- Adds a validated full `commitSha` to successful commit, amend, revert, and
  cherry-pick `tool_result` events so Outcome Intelligence can mature commit
  evidence without parsing raw command text.
- Keeps the signal fail-closed: non-commit commands, failed or no-op results,
  quiet or masked results without the current SHA prefix, reflog mismatches,
  and invalid object IDs emit no commit SHA.
- Rejects compound or shell-ambiguous commit commands and redacts bounded
  command previews, including named environment tokens and secrets, before an
  automation event leaves the process.

## New In 3.2.23

- Preserves the canonical project profile and the authenticated owner operating
  profile at the front of session bootstrap briefs, even when those durable
  profiles are older than ordinary carryover.
- Keeps profile selection bounded by the requested entry and token budgets,
  then ranks recent carryover and relevant decisions into the remaining space.

## New In 3.2.22

- Clarifies Snipara Sandbox manual install guidance to use
  `python -m pip install "snipara-sandbox[all]"`, where `[all]` is the pip
  extra on the package spec, not a separate argument.

## New In 3.2.19

- Adds `snipara-companion workflow sync-policy-ledger`, which uploads local
  Project Policy Decision Requests, resolution receipts, apply receipts, and
  policy drafts into the hosted Project Policy ledger for audit visibility.
- Keeps hosted sync observational: synced receipts are stored as bounded JSON
  documents and do not approve, refuse, activate, or edit canonical Project
  Policy automatically.

## New In 3.2.17

- Adds `snipara-companion workflow policy-ledger`, a local Project Policy
  decision ledger that summarizes pending, approved, refused, modified, and
  deferred policy artifacts for the LLM agent.
- Includes agent-facing prompts for pending Project Policy decisions while
  keeping approval explicit through `workflow decide`; the ledger never applies
  policy changes automatically.

## New In 3.2.16

- Adds an `operationalLoop` section to `snipara-companion status --json` and
  text status output. It composes local workflow state, Team Sync handoff
  attention, pending Decision Requests, and receipt gaps into concrete next
  actions.
- Keeps the loop advisory and agent-first: it points agents toward
  `workflow decisions`, `workflow decide`, `phase-commit`, and
  `outcome-capture preview --emit-outcome-receipt` without editing Project
  Policy, approving memory, or bypassing verification.

## New In 3.2.15

- Adds `snipara-companion run --emit-policy-decisions` so Project Policy
  `require_review` and `block` verdicts can become local Decision Requests in
  the agent workflow.
- Keeps Project Policy administration review-only: resolving the request records
  the human choice, while policy edits, stale marking, exceptions, or memory
  invalidation still require explicit follow-up action.

## New In 3.2.12

- Adds `snipara-companion workers execute` as the Controlled Worker Execution
  V0 receipt path. It defaults to dry-run, writes
  `snipara.controlled_worker_execution.receipt.v0` JSON, and records bounded
  task, worker, write-scope, acceptance, proof, approval, command, and
  execution evidence.
- Keeps execution fail-closed: `--execute` requires an explicit approval
  receipt, high-risk commands are blocked locally, and successful commands move
  to `verification_required` instead of being treated as reviewed work.
- Documents hosted Outcome Intelligence receipt ingestion as a project API
  surface while keeping aggregation advisory, reviewable, and task-profile
  scoped.

## New In 3.2.11

- Adds Outcome Intelligence V0 receipt emission to
  `outcome-capture preview --emit-outcome-receipt`, producing a typed
  `snipara.outcome_intelligence.receipt.v0` artifact from review, test, deploy,
  guard, and workflow events.
- Adds `snipara-companion run --outcome-receipts <files...>` so production
  judgment runs can ingest local receipt JSON and print reason-code/task-profile
  calibration buckets.
- Keeps Outcome Intelligence advisory and sample-gated: receipts are
  calibration evidence, not causal proof, global agent trust, or a Project
  Policy override.

## New In 3.2.9

- Deduplicates near-identical `session-bootstrap` text brief entries by content
  similarity, so workflow final commits and their checkpoint echoes do not both
  consume pushed-brief slots.
- Reserves brief capacity for relevant decision entries when available, while
  filtering checkpoint-like `DECISION` records that do not match the brief's
  active topic.
- Makes `session-bootstrap --include-session-context` a silent no-op in
  unconfigured projects, preserving the hook contract that an empty brief emits
  no header or decorative output.

## New In 3.2.8

- Ranks `session-bootstrap --include-session-context` text briefs by recent
  carryover, authority, and release/deploy signal before older durable memory,
  so high-signal handoffs surface ahead of stale trivia.
- Enforces the pushed brief budget at selection time, caps the default text
  brief to four entries, and keeps full hosted diagnostics available through
  `--json` instead of truncating noisy output after the fact.
- Filters stale/low-confidence/test bootstrap entries when fresh candidates are
  available, including legacy repo-path and old memory-injection references.

## New In 3.2.7

- Makes `workflow run --mode lite` a true zero-cost local path with no mandatory
  hosted recall, context query, or bootstrap calls.
- Lets `workflow run --mode auto` route small diffs to LITE, rationale/source
  questions to STANDARD, and release/deploy/architecture work to FULL or
  ORCHESTRATED.
- Changes `session-bootstrap` text output into a compact pushed brief that is
  silent when no high-signal memory or carryover item is available.
- Updates Companion and agent-facing docs to treat recall, context query, code
  impact, and end-of-task memory as on-demand escalations instead of entry
  ceremony.

## New In 3.2.5

- Updates `doctor` guidance for the lean hosted MCP agent surface: a compact
  Snipara tool set is expected, `snipara_help(query=...)` is the routed guidance
  path, and `snipara_help(list_all=true)` is for inspecting specialist opt-in
  surfaces.

## New In 3.2.4

- Renders the selected human choice into `manual_apply_required` apply hints
  emitted by `workflow decide`, so memory review decisions no longer leave the
  literal `<human-choice>` placeholder in follow-up commands.
- Documents Worker Registry local commands in the package README, including
  `workers local probe`, `add`, `list`, `status --json`, and `remove`.
- Adds `snipara-companion workers local list`, `workers local remove`, and
  `workers local probe` for persisted worker profiles and easier registry
  maintenance.
- Moves local worker declarations from a single `.snipara/workers/local.json`
  payload to per-worker profile files under `.snipara/workers/<worker-id>.json`
  with a shared `index.json` for the default worker id.
- Documents that tracked worker profiles are durable team-visible project state
  shared by worktrees through Git, and that secrets must be referenced through
  environment variables instead of committed in registry files.
- Adds CLI transport support for explicit OpenAI-compatible declarations as
  well as declared CLI workers.
- Adds automatic migration from legacy `workers/local.json` into per-worker
  profile files and keeps compatibility for existing `workflow run` routing flows.

## New In 3.2.3

- Promotes Intent Detection V0 from a snapshot stub to an advisory session
  intelligence contract with weighted signals, reason codes, evidence counts,
  and suggested workflow mode hints.
- Shows detected intent, confidence, advisory suggested mode, and signals in
  `workflow session`, `workflow resume --include-session-context`, and Project
  Intelligence briefs.
- Keeps all Intent Detection V0 output fail-closed: `hardRoutingAllowed=false`,
  no worker spawning, no merges, no canonical memory writes, and no blocking
  gates from intent alone.

## New In 3.2.2

- Adds Activity Timeline V0 under `.snipara/activity/timeline.jsonl` and a fast
  Session Snapshot V0 at `.snipara/activity/session.json` for local workflow,
  Team Sync, Producer Loop, and Decision Request visibility.
- Adds `workflow timeline` and `workflow session` so agents can inspect the
  append-only local activity log and session snapshot directly.
- Adds `workflow timeline --export md` for redacted publishable timeline
  artifacts, includes local Session Snapshot summaries in `workflow resume` and
  Project Intelligence briefs, and attaches advisory-only Intent Detection V0
  to the snapshot with `hardRoutingAllowed=false`.
- Emits review-only policy suggestion decision requests when repeated resolved
  receipts show the same human choice and rationale; suggestions remain manual
  apply only and are never auto-applied.
- Keeps Session Snapshot routing fail-closed with `hardRoutingAllowed=false`.

## New In 3.2.1

- Hardens Companion and orchestrator handoff interop. `lead-plan --json` now
  writes a default JSON artifact under `.snipara/lead-plans/` and returns the
  next `snipara-orchestrator team-sync gate` command.
- Preserves comma-containing `--acceptance` criteria as one criterion across
  lead-plan, agent-readiness, and adapter handoff flows.
- Makes `workflow decision-producer memory` inherit hosted `memory reviews`
  evidence when available and rejects internal review item types as human
  actions.
- Makes recurring policy suggestions group by producer kind, human choice, and
  target category instead of exact note text, fixes inherited memory decision
  apply hints to use the selected action, and reports emitted request ids from
  `memory reviews --emit-decisions`.
- Improves `doctor` orchestrator diagnostics with path/source/version mismatch
  detail, and gives local worker routing cards an actionable worker declaration
  hint.

## New In 3.2.0

- Adds `memory reviews`, a read-only connector for hosted human-review memory
  surfaces. It reads `snipara_memory_review_queue`,
  `snipara_memory_clean_candidates`, and
  `snipara_memory_duplicate_candidates`, then summarizes reviewable memories
  into agent-ready items.
- Adds `memory reviews --emit-decisions` to write local Decision Request V0
  artifacts with readable memory evidence items. It does not mutate hosted
  memory; requests still require explicit `workflow decide` resolution and use
  the existing hosted/manual apply paths.

## New In 3.1.1

- Improves Decision Request triage UX: batched Producer Loop requests now embed
  readable evidence items with workflow, phase, summary, status, file hints, and
  artifact path metadata, so a human can decide without manually opening every
  opaque artifact id first.
- Ignores local `.snipara/decisions/` receipts in Git by default.

## New In 3.1.0

- Adds Decision Request V0 local review routing under `.snipara/decisions/`.
  `workflow decisions` lists pending questions for an LLM client to ask the
  human, and `workflow decide` records a `decision_response` receipt with the
  explicit reviewer choice.
- Adds `workflow producer-triage` for unreviewed Producer Loop samples. Triage
  emits a batched decision request and never marks samples reviewed by itself;
  `workflow decide --choose accept_all|reject_all` applies the existing
  `producer-review` path and records the applied actions.
- Adds decision-request producers for `outcome-capture preview --emit-decisions`,
  hosted memory review actions, and stale context risks. These requests declare
  the existing apply path and do not gain any new canonical memory write
  capability.

## New In 3.0.14

- Adds `workflow producer-review` to mark local Producer Loop samples as
  reviewed or rejected with reviewer, outcome, and note metadata.
- Updates `workflow producer-report` so calibration status depends on reviewed
  samples, with separate reviewed, rejected, and unreviewed counts plus outcome
  counts. `hardGateReady` remains false in V0.

## New In 3.0.13

- Extends Producer Loop V0 reporting beyond the initial workflow producer:
  `workflow producer-report` now accepts PR Answer Pack decision-capture
  artifacts with producer kind `pr_answer_pack_decision_capture`.
- Keeps multi-producer calibration advisory-only. PR Answer Pack samples remain
  review-pending evidence and do not approve durable memory, launch workers, or
  become server-side compliance attestation.

## New In 3.0.12

- Makes `workflow phase-commit` and `workflow final-commit` emit local Producer
  Loop V0 artifacts under `.snipara/producer-loop/`, backed by the redacted
  Coding Intelligence Ledger builder.
- Adds `workflow producer-report` to summarize local Producer Loop adoption,
  producer kinds, workflow ids, latest artifact, reason-code counts, invalid
  artifacts, sample size, and calibration caveats before any hard gate.
- Keeps the boundary explicit: Producer Loop artifacts are local review
  evidence only. They do not launch workers, approve Project Brain memory, or
  provide server-side compliance attestation.

## New In 3.0.11

- Updates generated agent workflow guidance so FULL-mode audits use
  `snipara_plan`, `snipara_decompose`, and `snipara_multi_query` deliberately
  while simple one-shot lookups stay on targeted context queries.

## New In 3.0.10

- Hardens Intent Ledger extraction in `reality-check` so source-backed intent
  uses structured fields or explicit labeled sections before falling back to
  legacy prose.
- Stops inferring anti-goals and rejected alternatives from generic free-text
  words; those fields now require `Anti-goals:` / `Rejected alternatives:` or
  structured contract input.
- Makes the Intent Ledger freshness horizon configurable through contract
  policy instead of relying on an implementation-local constant.

## New In 3.0.9

- Fixes Unknown Registry IDs in `reality-check` so unknowns use the stable
  `unknown:` prefix instead of accidentally keeping a `reality:` finding prefix.
- Splits the shared Project Intelligence contracts into dedicated Reality
  Check, Intent Ledger, Unknown Registry, engineering lead, and shared-helper
  modules while preserving the public barrel exports used by Companion and PR
  Answer Packs.
- Hardens Intent Ledger extraction internals with named status/phrase extractor
  rules and a contract-level freshness horizon constant.

## New In 3.0.8

- Adds Intent Ledger V1 to `reality-check` output so local CLI and PR Answer
  Packs can show source-backed repository intent coverage, confidence, and
  stale or review-pending assumptions.
- Adds Unknown Registry V1 to surface missing intent, missing verification,
  stale intent, architecture drift, dirty local evidence, and heuristic
  calibration gaps as explicit project unknowns.
- Hardens PR Answer Pack release readiness with named scoring weights,
  structured blocking detection, and bounded related-document content filters.
- Clarifies that `reality-check --enforce` is a strict opt-in gate for
  calibrated hooks because V1 heuristics remain advisory-grade.

## New In 3.0.7

- Adds `snipara-companion reality-check` plus the
  `snipara-companion intelligence reality-check` alias for local
  contradiction-to-reality checks over Git-derived or supplied changed files.
- Adds `--enforce` so local hooks or CI adapters can fail on
  review-required/blocking Project Reality Check findings.

## New In 3.0.6

- Adds `snipara-companion intelligence ledger-export`, a local structured
  Coding Intelligence Ledger JSON export with schema versioning, bounded
  sections, confidence/calibration metadata, and redaction for secret-like
  content plus local repo paths.
- Documents the ledger export in the full Companion reference so packaged docs
  and the installed CLI stay aligned.

## New In 3.0.5

- Normalizes workflow closure with Team Sync: completed workflows now close
  active Team Sync work when the workflow goal is slug-like but the files and
  meaningful tokens still match the active work item.

## New In 3.0.4

- Adds compact memory audit summaries with auto-compact status, candidate
  counts, and follow-up commands for safe cleanup.
- Adds Team Sync hygiene actions to stale-work summaries so dry-run archive,
  completion, and handoff paths are visible without deleting data.
- Fixes Python toolchain inference in `verify` and detects
  `snipara-orchestrator` installed inside common project virtualenvs.

## New In 3.0.3

- Adds `snipara-companion workers local add|status` so a project can declare a
  local OpenAI-compatible worker such as LM Studio once and reuse it from
  workflow runs.
- Lets `workflow run --routing-local-worker <id>` load the declared worker,
  prefer local endpoints, pin the local model, and hand the resolved runtime
  metadata to `snipara-orchestrator`.
- Makes project-policy rejection explicit when local worker routing is
  requested but the effective Adaptive Work Routing policy does not allow local
  endpoints.
- Clarifies Team Sync stale-work and `team-sync sweep --dry-run` output so
  candidates, actual archive count, and remaining stale work are visible before
  cleanup.

## New In 3.0.2

- Adds adapter-neutral `proofVerification` status to Engineering Lead execution
  receipts so provided proof evidence is not treated as verified until a source
  validation is recorded.
- Fails imported closed receipts back to verification-required when proof is
  present but unverified.
- Limits ADE Adapter Pack V1 generation to first-party Codex and Claude Code
  packs while Cursor, Orca, Windsurf, and custom packs remain planned.

## New In 3.0.1

- Hardens local source activation validation so invalid numeric options fail
  visibly instead of silently falling back to defaults.
- Keeps local source snapshots deterministic and structurally validated before
  refreshes are used for code overlays.
- Removes the placeholder `DEC-002` memory decision from orchestrator handoffs
  and emits only workflow/context-derived decision IDs.

## New In 3.0.0

- Adds `snipara-companion source init|snapshot|status|sync|watch`, the local
  source activation path for folders with or without Git metadata.
- Builds deterministic `.snipara/source/latest.json` snapshots, supported
  document sync dry-runs, and refreshed local code overlays before any hosted
  provider approval.
- Makes non-Git folders first-class for local code overlays, including
  filesystem scanning, local-only overlay warnings, and stable dirty tree hashes.
- Repositions local source activation as the default free/no-provider first
  value path, while keeping hosted provider sync as the canonical shared CODE
  graph path.

## New In 2.3.1

- Hardens local Adaptive Work Routing handoffs so Companion preserves
  `workerProfiles` and resolver `scoreBreakdown` metadata from local
  orchestrator catalogs.
- Infers preferred local worker strengths and structured-output requirements
  from the workflow task before routing.
- Asks the local orchestrator to compare all discovered local models when local
  worker routing is requested and no explicit model is pinned.

## New In 2.3.0

- Adds Engineering Lead Execution Receipts V1 to `lead-plan` output. Local and
  imported plans now carry expected handoff, claim, approval, proof, outcome,
  and Project Brain update receipt gates while keeping `workersSpawned: 0`.
- Normalizes imported `executionReceipts` from Project Health or Companion
  exports. Unknown future receipt statuses or stages fail closed and emit
  `companion_dropped_unknown_execution_receipt_*` reason codes.
- Adds receipt-aware reconciliation and Markdown output so missing receipt
  requirements are visible before any worker handoff.

## New In 2.2.0

- Extends `snipara-companion lead-plan` to Engineering Lead Contract V1 with
  `contractVersion`, supervised `workPackages`, and a `supervision` summary for
  review/replan status, receipt requirements, and replan triggers.
- Adds `--from-plan <file>` and `--reconcile` so Companion can compare an
  imported Project Health or Companion lead plan against current local workflow,
  Team Sync, proof, acceptance, and file-scope signals. Stale scope and missing
  continuity fail closed into visible `companion_reconcile_*` reason codes.
- Keeps imported enum drift observable for the new work-package and supervision
  fields through `companion_dropped_unknown_*` reason codes.

## New In 2.1.1

- Makes `lead-plan --from-cockpit` enum drift observable: unknown future
  cockpit posture, status, worker role, worker status, or routing mode values
  still fail closed, but now emit `companion_dropped_unknown_*` reason codes in
  the imported summary and affected worker recommendation.

## New In 2.1.0

- Adds `snipara-companion lead-plan`, a local Companion Engineering Lead Plan
  artifact that turns workflow state, Team Sync, file scope, context refs, proof
  gates, and acceptance criteria into fail-closed worker recommendations.
- Supports `--from-cockpit <file>` so a Project Health cockpit JSON export can
  be normalized into the same CLI Markdown/JSON lead-plan report.
- Keeps the boundary explicit: `lead-plan` recommends contracts and handoffs,
  records `workersSpawned: 0`, uses `main_agent` fallback, and does not launch
  autonomous workers.

## New In 2.0.10

- Adds `snipara-companion agent-readiness audit`, a local readiness report that
  scores bounded agent delegation across scope, context, workflow continuity,
  Team Sync, proof gates, verification path, and target posture.
- Adds optional ADE Adapter Pack V1 output to `snipara-companion handoff` through
  `--adapter-pack --target <codex|claude-code|cursor|orca|windsurf|custom>`,
  including context refs, proof gates, acceptance criteria, conflict posture,
  receipt expectations, and a portable prompt for the receiving agent.
- Documents the Agent Readiness Audit and ADE Adapter Pack as service/product
  surfaces without claiming native IDE control or automatic worker execution.

## New In 2.0.9

- Aligns public package metadata with the local-first `impact` first-run
  positioning.
- Adds README badges and community support/security/PR surfaces for the public
  repository.
- Keeps GitHub issue-template labels aligned with the repo labels used for
  launch feedback.

## New In 2.0.8

- Keeps secret-like source files visible to local `impact` by redacting matching
  lines before graph extraction instead of excluding the whole file.
- Improves missing-target warnings so `--max-files` is suggested only when the
  local overlay actually hit the file cap.
- Adds launch assets, demo scripts, post drafts, and issue templates for
  impact feedback, docs feedback, and contribution proposals.

## New In 2.0.7

- Adds Project Policy / Decision Consistency V0 contracts to Project
  Intelligence, including deterministic `allow`, `warn`, `require_review`, and
  `block` verdicts with receipts.
- Surfaces conservative Project Policy decisions in `snipara-companion
intelligence brief` when approved resume-context decisions match the task or
  changed files, and folds those receipts into `snipara-companion run` policy
  gates.
- Reframes the package README around the account-free local `impact` first run,
  with the full reference moved to `docs/FULL_REFERENCE.md`.
- Makes `impact` available as a top-level command and keeps code graph `auto`
  source local by default, so no account or network call is required unless
  `--source hosted` is explicitly requested.
- Renders local `impact` output as a human-readable Incoming/Outgoing
  blast-radius by default, while preserving `--json` for the full overlay
  payload.

## New In 2.0.6

- Hardens `snipara-companion run` first-party Advisor Influence receipt capture
  with stable skip reasons, total/eligible/recorded/skipped counts, bounded
  write limits, per-recommendation skipped writes, and receipt automation
  metadata.
- Backfills observed run verification evidence into advisor receipts through
  `verificationExecuted` and bounded metadata for collaboration guard,
  package-surface review, and policy-gate results. This records verification
  evidence without claiming outcome proof.
- Keeps receipt writes tied to visible plan adaptation: recommendations that do
  not change the agent plan are explicitly skipped instead of silently recorded.

## New In 2.0.4

- Adds Project Intelligence policy gates to `snipara-companion run --release`,
  including advisory, required-action, and block decisions for release, schema,
  auth, billing, deploy, and package surfaces.
- Shows guard and Judgment Card policy blocks as explicit release blockers so
  agents cannot silently continue when strong project evidence requires a stop.

## New In 2.0.3

- Adds first-party Advisor Influence receipt capture to
  `snipara-companion run` with `--served-judgment-id`, so Project Advisor
  recommendations can record visible plan adaptation through the hosted
  Project Intelligence receipt API.
- Adds `--skip-advisor-receipts` for runs that need to keep the receipt write
  path disabled while still producing the Project Intelligence judgment output.

## New In 2.0.2

- Passes Adaptive Work Routing daily and monthly project budgets into hosted
  model requirements so the gateway can enforce budget caps against receipt
  history.
- Records Local Context Pack token economy fields on metadata-only receipts:
  baseline, packed, retrieved, and saved tokens. Retrieve receipts count the
  retrieved local payload against savings so they do not overstate reduction.

## New In 2.0.1

- Adds `snipara-companion context-pack pack|retrieve|stats|clean` as a
  no-account local Context Pack. It stores reversible tool outputs, logs, diffs,
  and notes under `.snipara/context-pack` with content-hash IDs and no raw
  hosted upload, local `.gitignore` protection, restrictive file permissions,
  and default blocking for secret-like input unless `--allow-sensitive` is set.
- Adds metadata-only Local Context Pack receipts to canonical event payloads,
  `post-tool --pack-result`, and `workflow runtime-checkpoint --context-pack` so
  workflows can reference exact local artifacts without uploading their content.

## New In 2.0.0

- Adds project-level Adaptive Work Routing policy consumption to `workflow run`.
  Companion now reads Project > Automation settings, applies endpoint and worker
  class bounds, and only calls the hosted catalog when the project policy allows
  catalog mode.
- Makes hosted Adaptive Work Routing catalog success explicit: missing
  `success: true` is treated as fail-closed and falls back to the main agent
  instead of optimistic success.
- Carries `catalogLimit` in provider-neutral model requirements so future
  selection policy can tune catalog breadth without hardcoding the gateway call.
- Supports open-package local-only routing through
  `.snipara/adaptive-routing.json`, so recommendation cards and handoff metadata
  can be generated without Snipara SaaS, hosted context, or hosted catalog
  calls.
- Documents the major routing milestone: strong planner reasoning can stay with
  the main agent while scoped execution is routed to cloud, local, or
  self-hosted workers through project policy and sanitized catalogs.

## New In 1.4.20

- Treats `workflow run --mode full --max-tokens` as a workflow budget split
  across durable bootstrap, optional session context, context query, shared
  context, and hosted planning.
- Adds `session_bootstrap_quality` and `plan_quality.warnings` diagnostics so
  agents can catch stale/test memories and weak generated-plan file hints before
  editing.
- Makes `workflow resume` short-lived session context truly opt-in with
  `--include-session-context` or explicit `--max-context-tokens`.
- Adds `doctor` companion version-skew reporting for stale global installs
  versus the workspace package or npm latest.

## New In 1.4.18

- Removes autonomous htask bootstrap/claim ergonomics from `snipara-companion`;
  those workflow commands now belong to `snipara-orchestrator`.
- Keeps the companion `htask` and `swarm` commands as explicit legacy hosted
  passthroughs that require stable IDs.

## New In 1.4.16

- Clarifies that hosted htask and swarm coordination belong to the
  `snipara-orchestrator` workflow surface.
- Keeps direct `snipara-companion htask` and `snipara-companion swarm` commands
  framed as legacy passthroughs instead of the primary task-routing path.

## New In 1.4.15

- Refines `snipara-companion run --release` Judgment Card behavior so completed
  package reviews no longer remain required actions, and explicitly skipped
  package reviews are shown as advisories instead of required work.
- Stops suggesting the npm package review command when the review already passed
  or was intentionally skipped.

## New In 1.4.14

- Adds a production Project Intelligence Judgment Card to `intelligence brief`
  and `verify`, with weighted readiness, evidence, and required-action output.
- Adds `snipara-companion run` as the agent-facing production entrypoint that
  composes resume context, memory health, code impact, release guard findings,
  package review, verification hints, and the final Judgment Card.
- Adds actionable collaboration guard cards so review-only findings, blocking
  conflicts, tests, handoffs, and package-surface checks are classified directly
  in guard JSON and human output.

## New In 1.4.13

- Adds `snipara-companion memory invalidate <memory-id>` and
  `snipara-companion memory supersede <old-memory-id> <new-memory-id>` so agents
  can apply Memory V2 lifecycle corrections through companion when a recalled
  memory is obsolete or replaced.
- Keeps lifecycle mutation outside read-only hygiene commands: `memory compact`
  remains dry-run only, while invalidate/supersede require explicit memory IDs.

## New In 1.4.5

- `workflow phase-commit` and `workflow final-commit` now complete matching
  local Team Sync work items when the workflow outcome is completed.
- Matching stays conservative: workflow-goal text wins, and file/token fallback
  is only used when no workflow goal is available, so deploy or promotion
  threads are not closed from implementation evidence alone.
- Text output now reports completed Team Sync work when workflow commits clean up
  local active items.

## New In 1.4.4

- Adds `snipara-companion memory local -- <args...>` as a thin bridge to the
  open `snipara-memory` engine for no-account local memory workflows.
- Adds `snipara-companion eval export` to write a `snipara-evals` case from
  local workflow, Team Sync, file, command, and expected-signal inputs.
- Adds `snipara-companion eval run` to execute `snipara-evals` through `npx` or a
  configured local runner.
- Clarifies the open Mini Snipara stack boundary: local continuity and evals are
  open, while team-wide presence, shared locks, GitHub checks, dashboards, and
  Cloud code graph remain hosted Snipara capabilities.

## New In 1.4.8

- Adds `snipara-companion collaboration guard --ack-review-only` so enforced
  release guards can acknowledge review-only stale-state and
  decision-consistency warnings without requiring
  `SNIPARA_COLLABORATION_GUARD=0`. The hosted `REVIEW_REQUIRED` verdict stays
  visible in the guard payload; `BLOCKED`, `REQUIRES_ACK`, active-session
  conflicts and blocking leases still fail.
- Updates the Infomaniak deploy guard to use the review-only ack path for
  release UX false positives while keeping the emergency env bypass reserved for
  true guard outages.

## New In 1.4.2

- Adds `snipara-companion collaboration start|watch|claim|guard|release|status`
  for safe parallel coding presence, auto-claims, advisory/exclusive resource
  claims, hosted guard checks, and conflict alarms across humans and agents.
- Adds `snipara-companion collaboration hooks install` plus guard profiles for
  blocking pre-commit, pre-push, pre-deploy, schema/migration, and package
  release checks.
- Adds `snipara-companion collaboration ide-status` for editor extensions and
  local companion UIs that need compact live collaboration state.
- Hardens local code impact so stale or incomplete local overlay caches report
  missing target files instead of silently returning an empty impact set.
- Adds `snipara-companion workflow impact-gate` for committed local workflow
  phases that are ahead of upstream but not pushed yet. It compares
  `upstream..HEAD`, separates dirty working-tree files, runs local code-overlay
  impact on the committed code files, and maps the result back to completed
  workflow phases.

## New In 1.4.1

- Makes local code overlay Git hooks background by default so `git commit` and
  `git push` return quickly while Snipara refreshes local overlay state and
  push-time promotion asynchronously.
- Adds `snipara-companion code hooks install --synchronous` for teams that
  intentionally want foreground hook work, plus a configurable background
  reindex delay for pre-push promotion.

## New In 1.3.7

- Hardens `memory-guard check` with `--confirmed-by-user "<confirmation>"`
  for explicit, auditable overrides after the user has reviewed destructive or
  contradictory signals.
- Adds stable guard exit codes in strict mode: `20` for confirmation required,
  `21` for unavailable memory/context guidance, and `22` for invalid guard
  options.
- Validates destructive checks before hosted calls so vague commands such as
  `--destructive` without `--intent` or `--command` fail fast.
- Extends `snipara-companion init --with-hooks` so it also installs local code
  overlay Git hooks (`post-commit` sync and `pre-push` promotion/reindex).

## New In 1.3.6

- Adds `snipara-companion memory audit` for a read-only memory hygiene pass that
  combines hosted memory health, cleanup candidates, and compaction dry-run.
- Adds `memory health`, `memory clean-candidates`, and `memory compact` as
  direct companion maintenance commands. `memory compact` always sends
  `dry_run=true` and does not mutate memory.
- Extends `memory-guard check` with `--intent`, `--destructive`, and
  `--require-confirmation` so agents can surface memory/context contradictions
  and ask the user before irreversible actions.

## New In 1.3.0

- Adds top-level Git-style agent work commands: `status`, `brief`, `timeline`,
  `verify`, `handoff`, and `workflow resume`.
- Adds `snipara-companion verify` for transparent verification plans based on
  companion code impact auto-source selection plus local package scripts.
- Reframes companion as the day-two continuity surface after
  `npx create-snipara` installs the project.

## New In 1.2.0

- Adds `snipara-companion intelligence brief` for a local Project Intelligence brief that composes hosted resume context, memory health, and code impact into one agent-ready output.
- Adds `workflow scaffold --preset project-intelligence-continuity-layer` for the full memory + code graph + workflow continuity roadmap.
- Updates generated agent workflow instructions so new work can call the Project Intelligence brief before risky changes and scaffold the roadmap preset for multi-phase delivery.

## New In 1.1.15

- Expands `init --client` to Claude Code, Cursor, Windsurf, Codex, Gemini, Mistral, ChatGPT, VS Code, Continue, and custom MCP clients.
- Keeps Claude Code, Cursor, and Windsurf as hook-capable presets while treating Mistral, ChatGPT, VS Code, Continue, and custom clients as MCP-first setup presets.
- Prints Codex TOML or HTTP MCP references for MCP-first clients instead of generating unsupported legacy hooks.

## New In 1.1.14

- Adds `npx -y snipara-companion@latest automations install/status/diff/update` for installing dashboard-generated automation hook bundles locally.
- `init --with-hooks` now delegates hook installation to the hosted automation config bundle so Claude Code, Cursor, and Windsurf use the same templates as Project Automation.
- Managed automation files are tracked in `.snipara/automations/manifest.json` and are not overwritten after local edits unless `--force` is used.
- Automation REST calls now use `www.snipara.com` while MCP calls stay on `api.snipara.com`, avoiding FastAPI IP rate limits on Stuck Guard and generated hook installs.

## New In 1.1.13

- Adds `snipara-companion stuck-guard status/check/simulate` for hosted Memory Guard / Stuck Guard decisions.
- `pre-tool` now emits canonical `tool_call` events and prints Rescue Packs when hosted Stuck Guard returns `inject` or `enforce`.
- `post-tool` now emits canonical `tool_result` events with status, exit code, command, classification, and a redacted/truncated preview.

## New In 1.1.12

- Documents the GitHub PR Answer Packs boundary: use `create-snipara --github`
  for the hosted GitHub App setup, and use `snipara-companion` only for local
  planning, code impact checks, workflow state, and memory commits.

## New In 1.1.10

- Snipara Sandbox guidance now points existing projects to `npx create-snipara repair --with-runtime`
- Managed workflow phases marked `needs_runtime` suggest Snipara Sandbox installation only when needed

## New In 1.1.4

- `snipara-companion onboard-folder` previews and applies dashboardless business-folder imports from local or LLM-materialized sources
- `snipara-companion workflow start/status/resume/phase-start/phase-commit` keeps a visible LLM plan in `.snipara/workflow/current.json` and persists each phase through hosted memory so compacted agents can resume safely
- `snipara-companion final-commit` persists the final workflow outcome with `snipara_end_of_task_commit`
- `snipara-companion code symbol-card` and `snipara-companion code impact` expose paid Context safeguards directly from the companion CLI

## New In 1.1.2

- `snipara-companion doctor` and Snipara Sandbox hints detect provider keys from local `.env` files without printing secret values

## New In 1.1.1

- `snipara-companion doctor` diagnoses Snipara auth, Snipara Sandbox, Snipara Sandbox MCP, provider keys, and Docker
- `workflow run` prints contextual Snipara Sandbox hints for full/orchestrated/execution-heavy work
- `workflow run --no-runtime-hint` hides Snipara Sandbox guidance for scripted terminal output

## New In 1.1.0

- `business-collections` commands for Team Business Context presets and reusable business docs
- `client-projects` commands for creating and listing project-scoped client context workspaces
- `upload --metadata/--metadata-file` plus convenience metadata flags for single-file business/client uploads

## New In 1.0.0

- direct `snipara-companion code` access for `callers`, `imports`, `neighbors`, and `shortest-path`
- `workflow run --mode lite|standard|full|orchestrate` for hosted-first workflow routing; `auto` remains a STANDARD compatibility alias
- `snipara-companion shared-context` for project-linked standards and team guidance
- automatic fallback to project token auth when a stale `SNIPARA_API_KEY` overrides a valid local login

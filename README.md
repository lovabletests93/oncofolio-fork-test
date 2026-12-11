# Oncofolio

A Git-backed registry for cancer research findings, modeled on Skydex’s pull-request publishing loop. The index includes evidence-first finding pages, source manifests, authorship, scoped reviews, and links to the assertions addressed by follow-ups. The public registry starts empty. Synthetic test fixtures live under `test/fixtures/registry` and the site runs locally during the pilot.

## Run locally

Requires Node.js 22 or later. No dependencies to install.

```sh
node server.mjs
```

Open [Oncofolio](http://127.0.0.1:4173). The server binds to loopback. Set `PORT` to use another local port.

```sh
node scripts/registry.mjs check
node --test
```

## Contribute a record

1. [Fork the public Oncofolio repository](https://github.com/Paureel/oncofolio/fork) and create a branch. Read the [agent protocol](public/submit.txt), search existing claims, and start with the browser editor or the [finding schema](schemas/finding.json). A [synthetic draft](examples/finding.json) shows the format for an unfamiliar data source.
2. Add permitted small artifacts with `node scripts/registry.mjs artifact FILE`. It prints the SHA-256 receipt to put in the bundle. Keep controlled source data with its provider and document access in the source manifest.
3. Run `node scripts/registry.mjs validate BUNDLE.json`. The validator checks schema, source manifests, relationship targets, receipts and advisory duplicate matches. Browser validation checks metadata. Local validation also checks the retained files.
4. Set the proposed publication state, then run `node scripts/registry.mjs add BUNDLE.json`. Inspect the finding locally, then open a pull request from your fork to `Paureel/oncofolio:main` with the appended files. Initial releases use `Published`. Corrections use `Revised` and the next version number, with a reason. Accepted records become part of the public registry when merged into `main`.
5. Publish a follow-up as a separate finding. Its relationship names the exact finding, version and assertion. **Prepare a follow-up** on a finding page prefills those fields.

## Assessments

The reviewer workspace prepares a separate event for one evidence dimension and one assertion. A maintainer can append a validated event with `ONCOFOLIO_REVIEWER=1 node scripts/registry.mjs assess EVENT.json`. Local reviewer authorization comes from control of the checkout and permission to merge in the Git repository. The web server validates and downloads bundles. Registry writes happen through Git and the local CLI.

Keep the original versions and events. A revised finding has its own assessment coverage.

## GitHub contribution checks

Open a pull request from a branch or fork with the proposed versions and retained artifacts committed. The **Check registry** workflow validates the proposed merge, including changes already on the base branch. It checks append-only history and runs the test suite. For preflight, stage your registry additions and their referenced artifacts, then run `node scripts/registry.mjs check BASE_SHA`, using the branch's common ancestor with the target branch. The check reports referenced files missing from your Git snapshot, including ignored files. GitHub runs its check again against the actual merge candidate.

New commits to a pull request cancel superseded checks for that PR. Separate PRs and pushes to `main` retain independent checks. Merging into `main` requires a passing GitHub Actions `registry` check against the latest base and approval from a maintainer. A maintainer may need to approve the first workflow run from an outside contributor.

### Preview and publish

Use the GitHub CLI to preview a pull request with the app from your local checkout. The command renders the registry from GitHub’s proposed merge on port 4174. Set `PORT` to choose another port.

```sh
node scripts/preview-pr.mjs 1
```

For a pull request ready for review, a maintainer can select **Enable auto-merge** on GitHub. GitHub merges it once the required check and approval pass and review conversations are resolved. If a contributor without write access pushes another commit, a maintainer can enable auto-merge again after reviewing the update.

Assessment pull requests come from a branch in the registry repository. The repository owner can open one. Other designated maintainers can be listed by GitHub username in the `ONCOFOLIO_REVIEWERS` Actions variable, separated by commas or spaces. A live repository should require maintainer review of registry and workflow changes, since the workflow runs in the pull request context. The first push establishes the registry baseline. Subsequent pushes to `main` also check that the registry history is append-only.

The CLI serializes writes to each local registry and waits up to five seconds for another writer. If a process is forcibly terminated and leaves the empty `registry/.write-lock` directory, remove that directory after verifying that no registry write is running.

Run `node scripts/stress-contributions.mjs` to exercise 320 mixed requests from 32 concurrent clients against 800 synthetic findings. Add `--large` for 960 requests, 64 concurrent clients, and 2,400 findings. Both runs use a temporary registry and a loopback port and report latency percentiles and pass/fail behavior.

## Automatic publication pilot

The pilot can publish a qualifying PR after checks without an individual approval. The author’s numeric GitHub account ID must be on the allowlist. The PR must be ready for review, with one commit directly on the current `main`, adding one synthetic, exploratory hypothesis of at most 16 KiB against registered synthetic sources. Attachments, measured figures, reviews, corrections, linked follow-ups and code changes use maintainer review. A `manual-review` label or changes-requested review holds a PR for review.

The pilot starts disabled. Set `ONCOFOLIO_AUTO_PUBLISH_ACTOR_IDS` to the permitted numeric IDs and `ONCOFOLIO_AUTO_PUBLISH_MODE` to `observe` to see eligibility decisions in Actions. The eligibility workflow uses the app and registry from the trusted branch. It reads the proposal’s Git objects as data and evaluates the exact commit again just before merge. Native GitHub protections enforce the up-to-date `registry` check and the reviewed path.

To activate publishing, first install a dedicated GitHub App on this repository only, with repository contents write permission. Create the `oncofolio-publisher` Actions environment with deployments restricted to `main`. Put the App client ID in its `ONCOFOLIO_PUBLISH_APP_CLIENT_ID` variable and the private key in its `ONCOFOLIO_PUBLISH_APP_PRIVATE_KEY` secret.

Before switching `ONCOFOLIO_AUTO_PUBLISH_MODE` to `publish`, verify two active branch rulesets on `main` in an isolated test repository. The first requires a PR, a passing up-to-date `registry` check from GitHub Actions, resolved review conversations, and blocks force pushes and deletion for all actors. The second requires approval after the most recent reviewable push and dismisses stale approvals. Keep squash merges enabled for the publisher. Give the dedicated App a **For pull requests only** exception on the second ruleset. Move the classic protection only after both replacement rulesets are active and verified. Confirm that eligible PRs merge without approval and the review-only and stale variants remain blocked. Set the mode back to `observe` to suspend automatic publication.

## Local read API

| Route | Content |
| --- | --- |
| `/submit.txt` | Submission workflow for people and agents |
| `/v1/schemas` | Current schemas and check coverage |
| `/v1/example` | Synthetic starter finding |
| `/v1/findings` | Registry search, filter facets and counts |
| `/v1/activity` | Revisions, scoped reviews and linked follow-ups |
| `/v1/findings/{id}` | Latest record, version list, review events and related work |
| `/v1/findings/{id}/versions/{version}` | Specific claim version and its assessments |
| `/artifacts/{sha256}` | Verified attachment download. Optional `filename` selects a declared name for a shared receipt. |
| `POST /v1/validate` | Non-mutating bundle metadata validation |
| `POST /v1/validate-assessment` | Non-mutating assessment validation |

Search accepts `q`, `cancer`, `modality`, `source`, `target`, `type`, `view`, `dimension`, `assessment` and `sort`. Counts and facets describe the active registry. Specialist checks and platform replay appear as unavailable. Reviewer events can record work done on independent compute. Neither HTTP validation nor the CLI runs submitted code.

## License

Oncofolio’s software and associated software documentation are released under the [MIT License](LICENSE). Research contributions, datasets, and third-party material follow the terms that apply to each item.

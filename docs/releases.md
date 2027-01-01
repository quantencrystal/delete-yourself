# Manual releases

The **Publish release** workflow publishes the next numbered GitHub release. It requires no version input and does not modify repository files. The repository currently has no `CHANGELOG.md` convention. Release notes are stored directly in the GitHub release.

## Preparation and workflow

1. Under **Issues → Labels**, create the label for the next version. For the first release, use `release-1`. After a successful publication, the workflow creates the following label automatically if it does not already exist.
2. Assign that exact label to the intended pull requests under **Labels**. You can also label already merged PRs. Only merged PRs with the exact label appear in the notes. Selection includes all target branches. Before starting, verify that the changes are present on the default branch. If a selected PR has multiple release labels, the workflow stops until the assignment is resolved.
3. Under **Actions → Publish release → Run workflow**, select the default branch and start the workflow. Other branches are rejected. The tag points to the default branch commit resolved during preparation.
4. The notes contain PR titles and linked PR numbers, sorted by PR number. For example, the release is named `Release 4` and uses the tag `v4`.

## Version selection and failure cases

The workflow reads all pages of repository tags and releases. It considers names in the format `v1`, `v2`, … and increments the highest number by one. If no matching version exists, it starts at `v1`. Labels do not determine the version. If the highest version lacks either its corresponding tag or a published stable release, the workflow stops for review. Drafts and prereleases of the highest version must also be reviewed first.

If the current label is missing, the run stops and reports the label to create. If no matching merged PRs exist, no release is created. Before creation, the workflow recalculates the version and checks for existing tags and releases. It creates a new tag through the GitHub API and never overwrites an existing tag.

The shared concurrency group allows only one release run at a time. An active run is not canceled. GitHub may replace an already pending run with a newer one. A later run recalculates the version and requires PRs for that version.

If publication fails after the tag is created, inspect the tag and release in GitHub first. An authorized maintainer should review any orphaned tag and its commit and complete the release with the correct notes if needed. The workflow never overwrites or deletes existing tags. If the run reports a failure while preparing the next label, the release may already be published. Create the named label under **Issues → Labels** and inspect the state before rerunning the workflow.

## Permissions

The workflow grants `GITHUB_TOKEN` `contents: write` for the tag and release, `pull-requests: read` for PRs, and `issues: write` to create the next label. No personal tokens or secrets are required. Under **Settings → Actions → General**, allow the actions used by the workflow. Organization policies must permit the requested token permissions. Repository tag rules must allow GitHub Actions to create `v*` tags. The setting for creating and approving pull requests is not required.

Both GitHub Actions are pinned to full commit SHAs. Run the local tests without GitHub access using `node --test .github/scripts/release.test.cjs`.

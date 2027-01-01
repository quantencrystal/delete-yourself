'use strict';

function parseVersion(tag) {
  const match = /^v([1-9]\d*)$/.exec(tag ?? '');
  return match ? BigInt(match[1]) : null;
}

function getNextVersion(tags, releases) {
  const versions = [
    ...tags.map((tag) => parseVersion(tag.name)),
    ...releases.map((release) => parseVersion(release.tag_name)),
  ].filter((version) => version !== null);
  const highest = versions.reduce((maximum, version) => version > maximum ? version : maximum, 0n);

  if (highest > 0n) {
    const tag = `v${highest}`;
    const hasTag = tags.some((entry) => entry.name === tag);
    const release = releases.find((entry) => entry.tag_name === tag);
    if (!hasTag || !release || release.draft || release.prerelease || !release.published_at) {
      throw new Error(
        `Highest version ${tag} does not have both a tag and a published stable release. ` +
        'Inspect and repair the existing version before retrying.',
      );
    }
  }

  return (highest + 1n).toString();
}

function escapeTitle(title) {
  return title
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\`*_{}[\]()#+.!|~-]/g, '\\$&')
    .trim();
}

function buildReleaseNotes(pullRequests, label, repositoryUrl) {
  const matching = pullRequests
    .filter((pullRequest) => pullRequest.merged_at &&
      pullRequest.labels.some((entry) => entry.name === label))
    .sort((left, right) => left.number - right.number);

  if (matching.length === 0) {
    throw new Error(`No merged pull requests have the exact label ${label}. Label the intended PRs and retry.`);
  }

  for (const pullRequest of matching) {
    if (pullRequest.labels.some((entry) => /^release-[1-9]\d*$/.test(entry.name) && entry.name !== label)) {
      throw new Error(`PR #${pullRequest.number} has multiple release labels. Keep only the intended release label.`);
    }
  }

  return [
    '## Changes',
    '',
    ...matching.map((pullRequest) =>
      `- ${escapeTitle(pullRequest.title)} ([#${pullRequest.number}](${repositoryUrl}/pull/${pullRequest.number}))`),
  ].join('\n');
}

async function findLabel(github, repo, name) {
  try {
    const { data } = await github.rest.issues.getLabel({ ...repo, name });
    if (data.name !== name) {
      throw new Error(`Label ${name} exists with different capitalization. Rename it to match exactly.`);
    }
    return data;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function readNextVersion(github, repo) {
  const [tags, releases] = await Promise.all([
    github.paginate(github.rest.repos.listTags, { ...repo, per_page: 100 }),
    github.paginate(github.rest.repos.listReleases, { ...repo, per_page: 100 }),
  ]);
  return getNextVersion(tags, releases);
}

async function requireAbsentVersion(github, repo, tag) {
  for (const [description, request] of [
    ['Release', () => github.rest.repos.getReleaseByTag({ ...repo, tag })],
    ['Tag', () => github.rest.git.getRef({ ...repo, ref: `tags/${tag}` })],
  ]) {
    try {
      await request();
    } catch (error) {
      if (error.status === 404) continue;
      throw error;
    }
    throw new Error(`${description} ${tag} already exists. Nothing was overwritten; inspect it before retrying.`);
  }
}

async function publishRelease({ github, context, core }) {
  const repo = context.repo;
  const version = await readNextVersion(github, repo);
  const tag = `v${version}`;
  const label = `release-${version}`;
  core.info(`Preparing ${tag} from merged pull requests labeled ${label}.`);

  if (!await findLabel(github, repo, label)) {
    throw new Error(`Label ${label} does not exist. Create it in the repository and assign it to the intended merged PRs.`);
  }

  const pullRequests = await github.paginate(github.rest.pulls.list, {
    ...repo, state: 'closed', per_page: 100,
  });
  const repositoryUrl = `${context.serverUrl}/${repo.owner}/${repo.repo}`;
  const body = buildReleaseNotes(pullRequests, label, repositoryUrl);

  const { data: repository } = await github.rest.repos.get(repo);
  if (context.ref !== `refs/heads/${repository.default_branch}`) {
    throw new Error('Start this workflow from the current default branch.');
  }
  const { data: branch } = await github.rest.repos.getBranch({ ...repo, branch: repository.default_branch });
  const commit = branch.commit.sha;

  if (await readNextVersion(github, repo) !== version) {
    throw new Error('Release versions changed during preparation. Retry to recalculate the next version.');
  }
  await requireAbsentVersion(github, repo, tag);

  // Creating a ref is atomic. Never update or force an existing tag.
  try {
    await github.rest.git.createRef({ ...repo, ref: `refs/tags/${tag}`, sha: commit });
  } catch (error) {
    throw new Error(`Could not reserve tag ${tag} (GitHub status ${error.status ?? 'unknown'}). ` +
      'Check the tag and repository permissions before retrying.', { cause: error });
  }

  try {
    const { data: release } = await github.rest.repos.createRelease({
      ...repo, tag_name: tag, target_commitish: commit, name: `Release ${version}`,
      body, draft: false, prerelease: false,
    });
    core.info(`Published ${release.html_url}.`);
  } catch (error) {
    throw new Error(`Tag ${tag} was created, but release creation did not complete successfully. ` +
      'Inspect the tag and release in GitHub before retrying.', { cause: error });
  }

  const nextLabel = `release-${BigInt(version) + 1n}`;
  try {
    if (!await findLabel(github, repo, nextLabel)) {
      await github.rest.issues.createLabel({
        ...repo, name: nextLabel, color: '0e8a16', description: 'Pull requests for the next release',
      });
    }
    core.info(`Label ${nextLabel} is ready.`);
  } catch (error) {
    throw new Error(`Release ${tag} was published, but label ${nextLabel} could not be prepared. ` +
      'Create or verify the label manually before the next release.', { cause: error });
  }
}

module.exports = { getNextVersion, buildReleaseNotes, publishRelease };

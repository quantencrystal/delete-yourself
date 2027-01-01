'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getNextVersion, buildReleaseNotes, publishRelease } = require('./release.cjs');

const published = (tag) => ({ tag_name: tag, published_at: '2026-01-01T00:00:00Z' });
const pull = (number, label, merged = true) => ({
  number, title: `Change ${number}`, labels: [{ name: label }],
  merged_at: merged ? '2026-01-01T00:00:00Z' : null,
});
const notFound = () => Object.assign(new Error('Not found'), { status: 404 });

test('versions are taken from tags and releases, ignoring unrelated names', () => {
  assert.equal(getNextVersion([], []), '1');
  assert.equal(getNextVersion([{ name: 'v01' }, { name: 'other' }], []), '1');
  assert.equal(getNextVersion([{ name: 'v9' }, { name: 'v10' }], [published('v10')]), '11');
  assert.throws(() => getNextVersion([{ name: 'v3' }], []), /Highest version v3/);
  assert.throws(() => getNextVersion([], [published('v3')]), /Highest version v3/);
  assert.throws(() => getNextVersion([{ name: 'v3' }], [{ ...published('v3'), draft: true }]), /Highest version v3/);
});

test('notes include only merged PRs with the exact label, sorted and escaped', () => {
  const requests = [pull(8, 'release-2'), pull(3, 'release-2'), pull(1, 'release-1'),
    pull(5, 'release-2', false), pull(6, 'Release-2')];
  requests[1].title = 'Fix [link](https://example.com) <script>\n# heading';
  const notes = buildReleaseNotes(requests, 'release-2', 'https://github.com/o/r');
  assert.match(notes, /\[#3\]\(https:\/\/github\.com\/o\/r\/pull\/3\)/);
  assert.ok(notes.indexOf('pull/3') < notes.indexOf('pull/8'));
  assert.ok(notes.includes('\\[link\\]'));
  assert.ok(notes.includes('&lt;script&gt;'));
  assert.doesNotMatch(notes, /pull\/(1|5|6)\)/);
  assert.throws(() => buildReleaseNotes([], 'release-2', 'https://github.com/o/r'), /No merged pull requests/);
  const ambiguous = pull(10, 'release-2');
  ambiguous.labels.push({ name: 'release-1' });
  assert.throws(() => buildReleaseNotes([ambiguous], 'release-2', 'https://github.com/o/r'), /multiple release labels/);
});

function makeFixture(options = {}) {
  const calls = [];
  const tags = [];
  const releases = [];
  const labels = new Set(options.missingLabel ? [] : ['release-1']);
  const methods = {
    repos: {
      listTags: async () => ({ data: tags }),
      listReleases: async () => ({ data: releases }),
      get: async () => ({ data: { default_branch: 'main' } }),
      getBranch: async () => ({ data: { commit: { sha: 'a'.repeat(40) } } }),
      getReleaseByTag: async () => { throw notFound(); },
      createRelease: async (params) => {
        calls.push(['release', params]);
        if (options.releaseFailure) throw new Error('Failure');
        return { data: { html_url: 'https://github.com/o/r/releases/tag/v1' } };
      },
    },
    git: {
      getRef: async () => { throw notFound(); },
      createRef: async (params) => {
        calls.push(['tag', params]);
        if (options.tagConflict) throw Object.assign(new Error('Conflict'), { status: 422 });
      },
    },
    issues: {
      getLabel: async ({ name }) => {
        if (!labels.has(name)) throw notFound();
        return { data: { name } };
      },
      createLabel: async ({ name }) => {
        calls.push(['label', name]);
        if (options.labelFailure) throw new Error('Failure');
        labels.add(name);
      },
    },
    pulls: { list: async () => ({ data: options.noRequests ? [] : [pull(4, 'release-1')] }) },
  };
  const github = {
    rest: methods,
    paginate: async (method, params) => (await method(params)).data,
  };
  return {
    calls,
    args: {
      github,
      context: { repo: { owner: 'o', repo: 'r' }, ref: 'refs/heads/main', serverUrl: 'https://github.com' },
      core: { info: () => {} },
    },
  };
}

test('publishes the tag and release, then prepares the next label', async () => {
  const { args, calls } = makeFixture();
  await publishRelease(args);
  assert.deepEqual(calls.map(([operation]) => operation), ['tag', 'release', 'label']);
  assert.equal(calls[0][1].ref, 'refs/tags/v1');
  assert.equal(calls[1][1].name, 'Release 1');
  assert.match(calls[1][1].body, /pull\/4/);
  assert.equal(calls[2][1], 'release-2');
});

test('missing labels, missing PRs and non-default branches do not publish', async () => {
  for (const [options, message] of [[{ missingLabel: true }, /does not exist/], [{ noRequests: true }, /No merged pull requests/]]) {
    const { args, calls } = makeFixture(options);
    await assert.rejects(publishRelease(args), message);
    assert.deepEqual(calls, []);
  }
  const { args, calls } = makeFixture();
  args.context.ref = 'refs/heads/other';
  await assert.rejects(publishRelease(args), /default branch/);
  assert.deepEqual(calls, []);
});

test('conflicts and partial failures never overwrite an existing version', async () => {
  const conflict = makeFixture({ tagConflict: true });
  await assert.rejects(publishRelease(conflict.args), /Could not reserve tag/);
  assert.deepEqual(conflict.calls.map(([operation]) => operation), ['tag']);

  const releaseFailure = makeFixture({ releaseFailure: true });
  await assert.rejects(publishRelease(releaseFailure.args), /Inspect the tag and release/);
  assert.deepEqual(releaseFailure.calls.map(([operation]) => operation), ['tag', 'release']);

  const labelFailure = makeFixture({ labelFailure: true });
  await assert.rejects(publishRelease(labelFailure.args), /was published, but label/);
});

test('a tag created after calculation is detected before reservation', async () => {
  const { args, calls } = makeFixture();
  args.github.rest.git.getRef = async () => ({ data: {} });
  await assert.rejects(publishRelease(args), /Tag v1 already exists/);
  assert.deepEqual(calls, []);
});

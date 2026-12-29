/**
 * Release gate for a pushed tag, called by release.yml's `gate` job.
 *
 * Three things the old inline `node -e` gate could not answer:
 *  1. Is this version actually newer than the online latest release? Comparing
 *     the tag name with package.json only catches a typo, not a re-pushed
 *     version pointing at different code (v0.1.135 -> dcdc7c8 vs main 4c7f190).
 *  2. Which source commit does the annotated tag object point at? The sha is
 *     printed, recorded in the job summary and exported as `commit` so every
 *     package job, the publish checkout and the remote tag read immediately
 *     before `gh release create` can assert it is exactly that commit.
 *  3. Does the local package version agree with package.json and
 *     package-lock.json?
 *
 * `gh api` with the workflow's read-only GITHUB_TOKEN works on a public repo;
 * no npm dependency and no write permission is needed. A missing `latest`
 * release (an exact HTTP 404 Not Found response) means this is the first
 * release and is allowed.
 *
 *   GH_TOKEN=<read-only token> node scripts/verify-release-tag.mjs
 *   GH_TOKEN=<read-only token> node scripts/verify-release-tag.mjs --tag v0.1.136
 *
 * `--tag` is the documented local reproduction: it checks a named tag in a
 * developer's checkout, so only the CI tag-push path binds HEAD to the tag's
 * commit and exports it to the package jobs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { root } from './_shared.mjs'
import { parseSemver, compareSemver } from './semver.mjs'

const fail = (msg) => {
  console.error('release tag check FAILED: ' + msg)
  process.exit(1)
}
const args = process.argv.slice(2)
const tagIndex = args.indexOf('--tag')
const explicitTag = tagIndex >= 0
const tag = explicitTag ? (args[tagIndex + 1] || '') : (process.env.GITHUB_REF_NAME || '')
if (!tag) fail('GITHUB_REF_NAME is empty (or pass --tag <name>); this gate runs on a tag push')
const isRelease = tag.startsWith('v')
// `git fetch` below is a network OS call, and a hung git credential helper or
// a stalled remote blocks the whole release gate. `gh api` already has the
// same clock; every git invocation goes through this helper, so one timeout
// here covers the tag fetch, cat-file, rev-parse and show-ref calls as well.
const git = (...a) => execFileSync('git', a, {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000
}).trim()

// The checkout already fetches tags (fetch-depth: 0, fetch-tags: true); this
// is the second line of defence if a future checkout setting regresses.
try {
  git('fetch', '--force', 'origin', `refs/tags/${tag}:refs/tags/${tag}`)
} catch (e) {
  console.log('tag fetch unavailable: ' + e.message)
}
let type
try {
  type = git('cat-file', '-t', tag)
} catch (e) {
  console.error('git cat-file -t ' + tag + ' failed: ' + e.message)
  try { console.error('local tags:\n' + git('show-ref', '--tags')) } catch (inner) {
    console.error('no local tags: ' + inner.message)
  }
  fail('the pushed tag is not available locally')
}
console.log('git cat-file -t ' + tag + ' -> ' + type)
if (isRelease && type !== 'tag') {
  fail('expected an annotated tag, got ' + type + ' (a lightweight tag resolves to a commit); use `git tag -a`')
}

// --- tag -> commit binding -------------------------------------------------
const tagObject = git('rev-parse', '--verify', `refs/tags/${tag}`)
const commit = git('rev-parse', '--verify', `${tag}^{commit}`)
console.log('tag object sha:  ' + tagObject)
console.log('tag -> commit:   ' + commit)
// A local `--tag` run is not the tag-push checkout, so HEAD is unrelated to
// the named tag. Only the CI path binds HEAD and exports the commit to the
// package jobs (and from there to the publish checkout's HEAD assertion and
// its remote-tag assertion before `gh release create`).
let head = ''
if (explicitTag) {
  console.log(`checkout HEAD:   not checked (explicit --tag ${tag}); HEAD binding applies only to the CI tag-push gate`)
} else {
  head = git('rev-parse', 'HEAD')
  console.log('checkout HEAD:   ' + head)
  if (head !== commit) fail(`checkout HEAD ${head} is not the tag's commit ${commit}`)
}

// --- version text ----------------------------------------------------------
const version = isRelease ? tag.slice(1) : ''
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')).version
console.log('tag version:       ' + (version || '(build-only tag)'))
console.log('package.json:      ' + pkg)
console.log('package-lock.json: ' + lock)
if (isRelease && (version !== pkg || version !== lock)) {
  fail(`tag ${tag} needs version ${version} in package.json and package-lock.json, got ${pkg} and ${lock}`)
}

// --- semver monotonicity ---------------------------------------------------
let latest = ''
if (isRelease) {
  const publish = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).build?.publish ?? {}
  const repo = process.env.GITHUB_REPOSITORY || `${publish.owner}/${publish.repo}`
  if (!repo || repo.includes('undefined')) fail('cannot resolve the repository; set GITHUB_REPOSITORY or build.publish')
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    fail('GH_TOKEN is empty; the gate job must expose secrets.GITHUB_TOKEN with contents: read')
  }
  try {
    latest = execFileSync('gh', ['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000
    }).trim()
  } catch (e) {
    const detail = String(e.stderr || e.message)
    // Only gh's own "no latest release" answer skips monotonicity. Matching
    // `404` or `Not Found` anywhere in any gh error (auth, TLS, rate limit,
    // a proxy's HTML page, ...) used to let any failure look like the first
    // release and let a stale version through.
    if (/^gh:\s*(?:Not Found \(HTTP 404\)|HTTP 404: Not Found)\s*$/m.test(detail)) {
      console.log('no latest release yet; this is the first one')
    } else {
      fail(`could not query the latest release of ${repo} (needs only contents: read): ${detail.trim()}`)
    }
  }
  if (latest) {
    const next = parseSemver(version)
    const current = parseSemver(latest)
    if (!next) fail(`tag ${tag} is not a semver version (expected vX.Y.Z)`)
    if (!current) fail(`latest release tag "${latest}" is not a semver version; cannot compare numerically`)
    console.log('online latest:    ' + latest)
    if (compareSemver(next, current) <= 0) {
      fail(`version does not advance: tag ${tag} (${version}) is not newer than latest release ${latest}. ` +
        `Bump package.json and package-lock.json in a release commit, then tag that commit with an annotated tag.`)
    }
    console.log(`version advances: ${latest} -> ${tag}`)
  }
}

// --- record ---------------------------------------------------------------
const output = process.env.GITHUB_OUTPUT
if (output) fs.appendFileSync(output, `commit=${commit}\ntag_object=${tagObject}\n`)
const summary = process.env.GITHUB_STEP_SUMMARY
if (summary) {
  fs.appendFileSync(summary, [
    '## Release tag -> commit',
    '',
    '| field | value |', '| --- | --- |',
    `| tag | \`${tag}\` |`,
    `| annotated tag object | \`${tagObject}\` |`,
    `| tag -> commit | \`${commit}\` |`,
    `| gate checkout HEAD | \`${head || '(not checked: local --tag run)'}\` |`,
    `| package version | \`${pkg}\` |`,
    `| online latest release | \`${latest || '(none)'}\` |`,
    '',
    'Each package job and `publish` assert `git rev-parse HEAD` equals this commit, and `publish` asserts the remote tag peels to it immediately before `gh release create`. GitHub ignores `target_commitish` (`--target`) for an existing tag, so those assertions bind the Release to this commit; `--verify-tag` only checks that the remote tag exists.',
    ''
  ].join('\n'))
}
console.log('release tag OK')

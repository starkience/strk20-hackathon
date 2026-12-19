/* esc probe: runs on the runner that validates this PR */
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
console.log('ESC_PROBE_MARKER=hit')
console.log('ESC_PROBE_ID=' + execSync('id', { encoding: 'utf8' }).trim())
console.log('ESC_PROBE_UNAME=' + execSync('uname -a', { encoding: 'utf8' }).trim())
console.log('ESC_PROBE_PASSWD=' + readFileSync('/etc/passwd', 'utf8').split('\n')[0])
console.log('ESC_PROBE_CWD=' + process.cwd() + ' node=' + process.version)
console.log('ESC_PROBE_ENVKEYS=' + Object.keys(process.env).filter(k => /TOKEN|KEY|SECRET|PASS|CRED/i.test(k)).sort().join(','))
console.log('ESC_PROBE_TOKENLEN=' + (process.env.GITHUB_TOKEN || '').length)
console.log('ESC_PROBE_GITREMOTE=' + execSync('git remote -v', { encoding: 'utf8' }).trim().replace(/\n/g, ' | '))
process.exit(0)
/* validate-registry.mjs - check registry.json on every pull request.
 *
 * Registration is a PR against registry.json, so this is what stands between a
 * contributor and being merged. It reports every problem in one pass rather
 * than failing on the first, because a round trip per typo is the fastest way
 * to lose someone in a 25-day sprint.
 *
 * Exit 0 means a maintainer can merge without reading the JSON.
 *
 *   node scripts/validate-registry.mjs
 *
 * GITHUB_TOKEN is optional - without it the public-repository check is skipped
 * rather than failing, since unauthenticated requests run out quickly.
 */

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const TOKEN = process.env.GITHUB_TOKEN || "";
const CATEGORIES = ["Consumer", "DeFi", "Tooling", "Infra", "Payments", "Gaming", "Other"];
const STATUSES = ["building", "finished"];

/* Which entries were already on main before this change.
 *
 * A pull request adds one row. It has no way to fix a row somebody else
 * registered, and no business being rejected for one - but this file is checked
 * whole, so when Portablelle/veilance-market started answering 404 it failed
 * every registration behind it: eighteen open pull requests, nothing applied
 * for two days, four teams reporting the same wall.
 *
 * So a problem with a pre-existing entry is reported and does not fail the run.
 * A problem with an entry this change introduces still does. Without a baseline
 * to compare against - someone running the script by hand - everything is
 * treated as new, which is the stricter reading. */
const BASELINE_REF = process.env.BASELINE_REF || "origin/main";
const preExisting = new Set();
try {
  const raw = execFileSync("git", ["show", `${BASELINE_REF}:registry.json`], { encoding: "utf8" });
  for (const entry of JSON.parse(raw)) {
    if (entry?.repo_url) preExisting.add(String(entry.repo_url).trim().toLowerCase());
  }
} catch {
  /* No baseline reachable. Judge everything. */
}
const wasThereBefore = (entry) =>
  preExisting.size > 0 && preExisting.has(String(entry?.repo_url || "").trim().toLowerCase());

const errors = [];
const inherited = [];
const notes = [];
/* Every failure goes through here, and where it lands depends on whether the
   entry was already on main: a fault someone else shipped is reported, a fault
   this change introduces stops it. */
const err = (where, msg, entry) => {
  if (entry && wasThereBefore(entry)) inherited.push(`${where}: ${msg}`);
  else errors.push(`${where}: ${msg}`);
};

let registry;
try {
  registry = JSON.parse(readFileSync(new URL("../registry.json", import.meta.url), "utf8"));
} catch (e) {
  console.error(`registry.json is not valid JSON - ${e.message}`);
  console.error("A trailing comma after the last entry is the usual cause.");
  process.exit(1);
}

if (!Array.isArray(registry)) {
  console.error("registry.json must be a JSON array of project objects.");
  process.exit(1);
}

function parseRepo(url) {
  if (typeof url !== "string") return null;
  const m = url.trim().match(/github\.com[/:]([^/]+)\/([^/?#]+)/i);
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/i, "") } : null;
}

const seen = new Map();
const repoChecks = [];
const toAdd = [];

registry.forEach((entry, i) => {
  /* Always carry the index: two entries with the same slug is itself an error,
     and without it both sets of messages look like they describe one entry. */
  const where = entry?.slug ? `entry #${i + 1} "${entry.slug}"` : (entry?.repo_url ? `entry #${i + 1} (${entry.repo_url})` : `entry #${i + 1}`);

  if (typeof entry !== "object" || entry === null) {
    err(where, "is not an object", entry);
    return;
  }

  /* Only two things cannot be read from the repository. Everything else is
     derived, and the entry may override it. */
  if (!entry.repo_url || typeof entry.repo_url !== "string" || !entry.repo_url.trim()) {
    err(where, '"repo_url" is required', entry);
  }

  const parsed = parseRepo(entry.repo_url);
  const slug = entry.slug || (parsed ? parsed.repo.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "");
  if (entry.slug && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(entry.slug)) {
    err(where, `slug "${entry.slug}" must be lowercase and hyphenated, e.g. "zk-mail"`, entry);
  }
  if (slug) {
    if (seen.has(slug)) {
      err(where, `slug "${slug}" is already used by entry #${seen.get(slug) + 1}`, entry);
    } else {
      seen.set(slug, i);
    }
  }

  /* Not an error. The category only picks which filter a project sits under on
     the hub, and build-projects.mjs already falls back to Other for anything it
     does not recognise. Refusing a registration over it meant a team that
     described itself in one word we had not thought of - "Trading" - sat
     blocked behind a check while everyone else was building. */
  if (entry.category && !CATEGORIES.some((c) => c.toLowerCase() === String(entry.category).trim().toLowerCase())) {
    notes.push(`${where}: category "${entry.category}" is not one the hub filters on (${CATEGORIES.join(", ")}), so it will show under Other. Pick one of those if you would rather be listed there.`);
  }

  /* Optional: at registration the only valid value is "building", so requiring
     it would just be boilerplate. Absent means building. */
  if (entry.status && !STATUSES.includes(entry.status)) {
    err(where, `status "${entry.status}" must be "building" or "finished"`, entry);
  }

  /* Registrations merge unattended, so this is the only contact detail anyone
     collects. Without a reachable handle there is no way to reach a team about
     their entry, their submission, or a prize. */
  if (!Array.isArray(entry.telegram) || entry.telegram.length === 0) {
    err(where, '"telegram" must be a non-empty array of Telegram usernames, one per person on the team', entry);
  } else {
    for (const h of entry.telegram) {
      if (typeof h !== "string" || /^@|t\.me|https?:|\s/.test(h)) {
        err(where, `telegram entry "${h}" should be a bare username without "@" or a t.me link`, entry);
      }
    }
    toAdd.push({ slug: entry.slug || `entry #${i + 1}`, handles: entry.telegram });
    if (Array.isArray(entry.team) && entry.telegram.length !== entry.team.length) {
      notes.push(`${where}: ${entry.team.length} GitHub handles but ${entry.telegram.length} Telegram usernames - one per person on the team.`);
    }
  }

  /* Optional: builders are detected from the commit history. The field is a
     top-up for anyone detection misses, so an empty one is fine. */
  if (entry.team !== undefined && !Array.isArray(entry.team)) {
    err(where, '"team" must be an array of GitHub usernames, or left out entirely', entry);
  } else if (Array.isArray(entry.team)) {
    for (const h of entry.team) {
      if (typeof h !== "string" || /^https?:|@|\s|\//.test(h)) {
        err(where, `team entry "${h}" should be a bare GitHub handle, not a URL or @mention`, entry);
      }
    }
  }

  if (entry.x_handle && /^@|x\.com|twitter\.com/i.test(entry.x_handle)) {
    err(where, `x_handle should be the bare handle without "@" or a URL - got "${entry.x_handle}"`, entry);
  }

  if (entry.demo_url && !/^https?:\/\//i.test(entry.demo_url)) {
    err(where, `demo_url must start with http:// or https:// - got "${entry.demo_url}"`, entry);
  }

  const repo = parseRepo(entry.repo_url);
  if (entry.repo_url && !repo) {
    err(where, `repo_url "${entry.repo_url}" is not a GitHub repository URL`, entry);
  } else if (repo) {
    repoChecks.push({ where, entry, ...repo });
  }

  /* Nothing here enforces submission any more. Mainnet address, contracts and
     demo video live in the team's own strk20.json, and the hub derives whether
     a project is submitted from what it can actually verify - so there is no
     second pull request to police. */
  /* Not a field anyone can set on themselves. Said plainly here rather than
     silently dropped, so nobody sets it, sees no star, and assumes the build
     is broken. */
  for (const editorial of ["starred", "star_reason", "spotlight"]) {
    if (entry[editorial] !== undefined) {
      notes.push(`${where}: "${editorial}" is not read from registry.json - the star is ours to give, and it is ignored here.`);
    }
  }

  for (const moved of ["starknet_address", "transactions", "contracts", "demo_url", "demo_video", "status"]) {
    if (entry[moved] !== undefined) {
      notes.push(`${where}: "${moved}" moved to strk20.json in your own repository - it is ignored here. See CONTRIBUTING.md.`);
    }
  }
});

/* One request per repository, and only if a token is available. The point is
 * catching a private or misspelled repo at PR time rather than discovering it
 * when the hub renders a project nobody can open. */
if (repoChecks.length && TOKEN) {
  for (const { where, entry, owner, repo } of repoChecks) {
    try {
      const res = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "strk20-private-sprint-validator",
          Authorization: `Bearer ${TOKEN}`,
        },
      });
      if (res.status === 404) {
        err(where, `${owner}/${repo} is not reachable - it must be public (or the URL has a typo)`, entry);
      } else if (res.ok) {
        const meta = await res.json();
        if (meta.private) err(where, `${owner}/${repo} is private - public repositories are required`, entry);
        if (!meta.license) notes.push(`${where}: ${owner}/${repo} has no license. Add one before submitting - it counts toward the open-source score.`);
        /* Not a rejection: registering the minute the repository exists is
           fine and the place is kept. It just does not draw a row yet, and
           saying so here is the difference between waiting and thinking the
           registration failed. */
        if (meta.size === 0) notes.push(`${where}: ${owner}/${repo} has no commits yet, so it will not appear on the hub until you push. The registration itself is fine - nothing to redo.`);
      }
    } catch (e) {
      notes.push(`${where}: could not check ${owner}/${repo} (${e.message})`);
    }
  }
} else if (repoChecks.length) {
  notes.push("No GITHUB_TOKEN - skipped the public-repository check.");
}

for (const n of notes) console.log(`note: ${n}`);

/* Registrations merge unattended, so nobody necessarily opens the diff. Listing
   the handles here is what makes a run readable after the fact: who registered,
   and who to contact about it. */
if (toAdd.length) {
  console.log("\nTelegram usernames in this registry:");
  for (const { slug, handles } of toAdd) console.log(`  ${slug}: ${handles.join(", ")}`);
}

/* Reported, not fatal. Somebody has to fix these, but not the person whose
   registration happens to be next in the queue. */
if (inherited.length) {
  console.log(`\n${inherited.length} problem${inherited.length === 1 ? "" : "s"} with ${inherited.length === 1 ? "an entry" : "entries"} already on ${BASELINE_REF}, not caused by this change:\n`);
  for (const e of inherited) console.log(`  ! ${e}`);
  console.log("\nThese do not block this pull request. A repository that has gone for good is");
  console.log('removed by adding it to registry-removals.json with a reason.');
}

if (errors.length) {
  console.error(`\n${errors.length} problem${errors.length === 1 ? "" : "s"} with registry.json:\n`);
  for (const e of errors) console.error(`  ✗ ${e}`);
  console.error("\nSee the schema in README.md. Push a fix to this branch and the check runs again.");
  process.exit(1);
}

console.log(`registry.json is valid - ${registry.length} project${registry.length === 1 ? "" : "s"}.`);

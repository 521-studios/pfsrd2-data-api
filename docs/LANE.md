# Rules API and search index: lane document

For someone who takes a ticket on the rules API or the search index with no
history of either. Checked on 2027-01-02 against:

| Repo | Commit (main) |
|---|---|
| pfsrd2-data-api (this repo, **public**) | `b375edd92c744409abf711b65a50611046156e46` |
| pfsrd2-automation (the index builder, private) | `5d2f36fae3756b8c4ac6090a5546eb88bc69a2b7` |
| PFSRD2-Data (the records) | `88f9ecb1` |

Where this page and the code differ, the code is right: fix the page.

Ticket ids are `bd_521Studios-…`, in the studio's private store; the page gives
only the last part (`588g0`). Because this repo is public, these go in a ticket
and never here, in a PR or in a review comment: unfixed security problems,
secrets, account numbers, function URLs, and anything about named people or the
contents of a game.

## What the lane owns

- **pfsrd2-data-api**: a Go Lambda that serves the Pathfinder 2e records, search,
  templates on creatures, and runes, materials and spells on items. Its Terraform
  owns the function, its URL, its roles, the data bucket
  `521studios-<env>-pfsrd2-data` and the table of defect reports that people send
  (read and settled with `service/cmd/defects`).
- **pfsrd2-automation**: `bin/pf2_build_index`, which turns PFSRD2-Data into the
  SQLite search index and uploads the records, pictures and index to the bucket.

Not owned here:

| What | Who |
|---|---|
| The records themselves, and the parser that writes them | the masterwork-tools team (PFSRD2-Data, PFSRD2-Parser) |
| The rules of a template (`internal/jsengine/engine.js`) | 521-engine. We only vendor it |
| CloudFront, certificates, DNS, alarms, run limits | 521-infra |
| How a record or an item is drawn, and the Rules Reference page | pfsrd2-display |
| Contracts between the apps | 521-architect |

## Where to read what

| Question | Document |
|---|---|
| Routes, parameters, architecture in short | [`CLAUDE.md`](../CLAUDE.md) |
| The exact API contract | [`openapi.yaml`](../openapi.yaml); a test fails when a route is missing from it |
| Entry ids, game ids, aliases | 521-architect `docs/architecture/entry-ids.md` |
| References stored by the apps, items with runes, licences | 521-architect `docs/architecture/content-ref.md` |
| Paired search and the search page | 521-architect `docs/architecture/rules-search.md` |
| Index tables | the comments in pfsrd2-automation `pfsrd2/indexer/schema.py` |
| Index builder options | `bin/pf2_build_index --help` |
| Reviewers and what CI covers | [`.reviewers/README.md`](../.reviewers/README.md) |

[`template-repair-verification.md`](template-repair-verification.md) is a report
from July 2026 on the Go engine. It's history, not a description of today.

## How a request is answered

The index (`db/pfsrd2.db`) is for finding things. The record itself is a JSON file
in the bucket, and its key is in the index. So a build changes two things that can
be out of step for some minutes: the record files and the index.

Each running copy of the Lambda downloads the index when it starts. Afterwards it
compares its copy with S3 at most once every 5 minutes, and only when a request
comes in. A copy that gets no requests stays on the old index until its next one.

**`X-Rules-Version`** is on every reply, errors included:
`<MD5 of the index>-<git commit of the code>`. During a release or an index change,
two replies can differ for about 5 to 8 minutes.

### Versions of a record, and references the apps store

- A record has a schema version (1.4, for example), which is part of its S3 key:
  `json/<type>/<version>/<book>/<file>.json`. Files of older versions stay in the
  bucket.
- The index table `entry_versions` lists every version of every record. The build
  fills it by listing the bucket and reading the files it doesn't know ("reconcile").
  **Never publish an index built with `--skip-reconcile`**: stored references to an
  older version would silently get the current record.
- The apps store `{entry_id, game_id, version}` and ask for that version again. A
  version the record doesn't have gets the current one, with the header
  `X-Version-Fallback: version=<served>`.
- A version names a schema, **not a state of the text**. Errata are written over the
  file of the same version, so a stored reference gets the corrected text. Pinning
  the content isn't built (`rjix`, a question for 521-architect).
- `entry_id` is permanent. A `game_id` can change when its book, page or name is
  corrected; the old one becomes an alias in PFSRD2-Data's `game_id_aliases.json`.
  Two records of different types can share a `game_id`. Then it gives a 409 unless
  the caller adds `?type=`.

### Templates and items

- Monster templates and families run in 521-engine's JavaScript, inside Go (goja).
  Staging also runs the old Go engine and logs `template engines match` or
  `template engines differ`. Production runs only the JavaScript.
- Runes still run through the Go engine in production, whatever `TEMPLATE_ENGINE`
  says. PR #196 changes that (`c7unw`). So the Go engine can't simply be deleted (`qn7m4`).
- Some differences on staging are expected, because new rules are added only to the
  JavaScript (the list is on `qn7m4`). Look at what differs before calling it a bug.
- In production, `template engine failed or warned` is almost always a harmless
  note (`4b0o5`).

### Calls from our own servers, and the visitor count

The function URL takes only signed calls (`AWS_IAM`). Browsers reach the API through
each app's own site at `/api/pfsrd2`, where CloudFront signs for them. A POST through
a site needs the header `x-amz-content-sha256` with the SHA-256 of the body; without
it AWS answers 403 before our code runs.

CloudFront puts the visitor's address in `X-Viewer-Ip` and overwrites whatever the
caller sent. `internal/api/visitors.go` adds up each visitor's calls in the current
minute and logs the total as `visitor_total`, never the address:

- a template apply counts as 3, everything else as 1
- each running copy counts for itself, so a visitor's real total can be higher
- an IPv6 visitor is the first 64 bits of the address
- a call without the header isn't counted
- **nobody is refused**

A server that calls through its app's public site makes all that app's users look
like one visitor. So both servers move to signed calls to the function URL:

| App | Ticket | State on 2027-01-02 |
|---|---|---|
| Let's Roll | `hnwng` | works on staging; waits for its production release |
| Monster Lab | `dx1wz` | built, not merged |

Whether to refuse anyone is decided after about a week of counting, so around
2027-01-09. What must be true first is on `4hhyd`; the yes is Devon's. This gives
the numbers; the logs are kept for 14 days:

```bash
E=Production; L=production   # or Staging, staging
Q=$(aws logs start-query --profile 521-$E-Admin --region us-east-2 \
  --log-group-name /aws/lambda/pfsrd2-data-api-$L \
  --start-time $(date -d '7 days ago' +%s) --end-time $(date +%s) \
  --query-string 'filter @message like /visitor_total=/
    | parse @message "visitor_total=*" as v
    | stats count() as calls, max(v) as top, pct(v,99) as p99 by bin(1d)' \
  --query queryId --output text)
sleep 15; aws logs get-query-results --profile 521-$E-Admin --region us-east-2 --query-id "$Q"
```

Two open pieces belong to this. `vfrbm` is one route that reads up to 50 records, so
that opening a big module takes about 6 calls instead of 280. PR #202 sets a limit on
production's running copies (`gjfs5`).

## Releasing the API

**Staging**: every merge to main deploys. **Production**: by hand, from main only,
after Devon's yes. Only the PM merges and starts production steps.

```bash
gh workflow run deploy.yml --ref main --field environment=production
```

A deploy takes everything on main, so list what is on main and not in production
before asking. `GET /db/status` gives the running commit as `code`.

**Way back**: production takes only main, so going back means a revert PR, and then
a deploy. There is no faster tested way. Say in every release request which commit
was live before, and what reverting would bring back.

### Before a merge

```bash
cd service
gofmt -l .                  # must print nothing
go vet ./...
go test -race ./...
scripts/lint-baseline.sh    # needs staticcheck, deadcode and gocognit: versions in ci.yml
```

CI runs the same. On ares, run tests with
`GOFLAGS=-p=4 GOMAXPROCS=4 nice -n 19 ionice -c3 systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0`
in front, and test only the packages you touched. Give a new lint finding a fix, not a
line in the baseline.

Also:
- **A new or changed route** goes in `openapi.yaml`.
- **A new index column or table**: the API must work with the index before and after
  it. Code and index never change at the same moment, and either can be rolled back
  alone.
- **A new engine**: only `service/scripts/vendor-engine.sh`, from a clean 521-engine
  checkout at a commit on its main. Compare every template and family before and after,
  and list each difference in the PR.
- **An error from an apply** is logged as `jsengine.Reason(err)`, never as its text.
  The privacy policy promises that we don't log what a person typed.

### After a deploy, per environment

The check scripts are on ares, in `~/.cache/prod-js-check/live`, and in no repo yet
(`clhr5`). All only read, except that `log189.py` sends bad requests to see what
is logged. Each has its usage in its first line. `INDEX.db` is the live index,
downloaded from `s3://521studios-<env>-pfsrd2-data/db/pfsrd2.db`.

| Command (`ENV` is `staging` or `production`) | What it shows |
|---|---|
| `hdr209.py ENV COMMIT INDEX_MD5` | every copy runs this code and this index |
| `snap.py ENV INDEX.db OUT.json BEFORE.json` | 129 answers, compared with a run **from before the release** |
| `smoke.py ENV INDEX.db` | search, records, imports, templates answer |
| `pairs190.py ENV INDEX.db` | paired search against a count in the index |
| `lim205.py ENV`, `q191.py ENV` | the size limits |
| `live187.py ENV` | runes on items |
| `credit208.py ENV INDEX.db` | licence credits on a changed record |
| `log189.py ENV` | nothing a caller typed is in the log |

Good is `BAD 0`, `PASS` or `differ 0`. `smoke.py` has no verdict: on 2027-01-02, 20
of its 500 stat-block links gave a 404, 18 of them links to rules pages, which have
no records. That is known.

Take the `BEFORE.json` first. Afterwards it can't be made.

## Building and publishing an index

Workflow "Build pfsrd2 Search Index" in pfsrd2-automation, about 4 to 7 minutes:

| | Staging | Production |
|---|---|---|
| Starts | on a merge to main that changes the indexer, or by hand | by hand, from main, after Devon's yes |
| New data | never by itself: start a build | the same |

```bash
gh workflow run build-index.yml --repo 521-studios/pfsrd2-automation --ref main -f environment=staging
```

- It builds from **whatever PFSRD2-Data's main is at that moment**; there is no input
  for a commit. Note that commit before you start. The index doesn't say which commit
  it came from: the log of the run's second checkout step does.
- It overwrites an index somebody published by hand. Look for a running build before
  you test on staging.
- Record files go up before the index. For some minutes the API serves new records
  through the old index.
- It stops by itself when a record has no id, when an upload fails, when S3 differs
  from the checkout, or when an id the live index serves would disappear. Don't pass
  `--allow-dropped-ids` to get past the last one: stored references would break. Add
  the alias in PFSRD2-Data.
- It lists record files in S3 whose source is gone and deletes none (153 on staging on
  2027-01-02, plus 7 that match no record). Deleting needs `--prune-json` and, in
  production, Devon's yes (`lujf`). Don't build with it right after files were renamed
  or moved: running copies with the old index still read the old files.
- `--type` builds only one kind, for a local index. It can't be published.

To try a change without uploading:

```bash
bin/pf2_build_index --data-dir <PFSRD2-Data checkout> --db /some/path.db --no-upload
```

Before a merge in pfsrd2-automation (the repo's minutes are billed, so push once):

```bash
uvx ruff@0.16.3 check --select I,E402,F401,F811,F841 .
for t in extract cli aliases prune reconcile upload; do uv run python tests/test_$t.py || break; done
```

### Checking an index

1. Keep the index from before. Download the new one and take its MD5.
2. `hdr209.py ENV COMMIT MD5` until it says `BAD total 0` three times. One call to
   `/db/status` proves nothing: it reaches one copy. Allow 8 minutes.
3. `cmpidx.py OLD.db NEW.db`: rows gained and lost per table. Explain each from the
   data change.
4. `lic147.py ENV NEW.db OLD.db DATA_COMMIT`: removed ids still answer, every type's
   count is right, and about 590 records are served exactly as in the data.
5. Every record the data change touched, served as in the data:
   `errs.py ENV NEW.db DATA_COMMIT FILES.json`. Its one exception, the Open Game
   License record, is a fault in the script.
6. The checks for after a deploy, above. `snap.py` will show about 48 search answers
   that differ, as rows carry the build's time. `snapwhy.py` takes that out and shows
   what is left.

Compare with the data at the commit the index was built from
(`git show <commit>:<path>`), not with a checkout that may be old.

### Going back to an earlier index

Both buckets keep every version of `db/pfsrd2.db`. The restore below is written from
the bucket's settings and **has never been tried** (`t69wq`):

```bash
B=521studios-production-pfsrd2-data; P=521-Production-Admin
aws s3api list-object-versions --profile $P --bucket $B --prefix db/pfsrd2.db \
  --query 'Versions[:5].[VersionId,LastModified,ETag]' --output text
aws s3api copy-object --profile $P --bucket $B --key db/pfsrd2.db \
  --copy-source "$B/db/pfsrd2.db?versionId=<VersionId>"
```

It brings back search and links only, because the build wrote over the record files.
To bring the records back too, build from the older data. The workflow can't take a
commit, so that is a revert on PFSRD2-Data's main and a new build, or
`bin/pf2_build_index --env production --data-dir <checkout at the old commit>`. The
check for lost ids can stop such a build if the newer data added records.

## What other apps need after a release

| Change | What to do |
|---|---|
| New index, same schema version | Nothing. Monster Lab works saved creatures out again, because the index's MD5 is in its key |
| New API code that changes results (an engine, credits) | Until `588g0` is done, **Monster Lab keeps old results**: its key has the index but not our code. It needs its own release that raises `version` in `service/internal/replay/replay.go`. Its fix, monster-lab #177, reads `X-Rules-Version`, which production sends since 2027-01-02 |
| A new schema version | The apps first. Let's Roll refuses a version newer than `NEWEST_SCHEMA` in its `Monster.js` (1.5), and Monster Lab refuses one in a base creature above 1.4 |
| A new kind of option or effect in the data | 521-engine, this API, and every app that shows the option first; the data last. An older app lists an option it can't carry out |
| A route or parameter removed | Ask each app. The web apps and Let's Roll read `/api/pfsrd2` straight from the browser, and an open tab keeps its old code |

Answers through CloudFront aren't cached, so there is nothing to clear.

## Devon's decisions

Given to the PM unless it says otherwise. "Relayed" means that the exact words aren't
recorded here.

| Date | Decision |
|---|---|
| 2026-11-13 | "we have python, ruby, javascript and go. server side, unless we have a very good reason, default to go" |
| 2026-12-10 | Template text wins over the published creature where they differ ("keep template text", relayed) |
| 2026-12-16 | The API is for everyone: "we should be moving towards having an api for all of this" |
| 2026-12-18 | Links in a stat block are found by AoN id as well. `game_id` stays the key for comparing sources |
| 2026-12-18 | Template stacking in one request stays on hold, with 521-engine (`4zx0`; relayed) |
| 2026-12-25 | Permanent entry ids. No `game_id` is changed to settle a clash (relayed) |
| 2026-12-25 | The Open Game License record must be served with the open content (relayed) |
| 2026-12-27 | "a user using this app should be able to go straight from a book and make the thing they want to make": never drop, merge or change a printed option to suit the code |
| 2026-12-31 | No Node or npm on a server. 521-engine's JavaScript running inside Go is fine (relayed) |
| 2026-12-31 | The Go template engine may go once its replacement checks exist. The delete itself needs his own yes, and so does #196 in production (relayed) |
| 2027-01-01 | Visitors are counted in the API itself, and only counted at first (relayed) |

Always his: each production deploy, each production index, deletes in production.

## Traps

- **A check that compares nothing passes.** Once, a comparison chose other creatures
  than its baseline and reported "0 changed". Make a script fail when nothing overlaps.
- **CloudWatch matches whole words.** The filter `"status=4"` never finds
  `status=404`. Filter on `"status="` and count yourself, and first find a 404 you
  caused on purpose.
- **Commas in a signed URL** must be written `%2C`. An id with a colon keeps the raw
  `:`, as `%3A` gives a 404.
- **`POST /db/refresh`** exists only in the local server.
- **The hook against committing on main** (`.claude/hooks/prevent-commit-main.sh`)
  blocks any command it can't read while any checkout of this repo is on main. Commit
  with one plain command: `git -C <dir> commit -F <file>`.
- **pfsrd2-automation's history was rewritten.** An old local `main` shares no commit
  with `origin/main`. Work from `origin/main`.
- **Compiling the engine at start-up** was tried and taken back (#179, #181): the first
  template got faster, every cold start slower (`ztk4l`).
- **A missing S3 file is a 404 only because the role may list the bucket.** A prefix
  condition on that permission brings back 500s.
- **`GOMAXPROCS` and memory on ares**: an uncapped test run has frozen the machine.
- **The local server** reads staging's bucket, and writes its index to `/tmp/pfsrd2.db`
  outside Docker, so two at once share one file.

## Known faults and open work

State, branches and next steps are on the tickets.

| Ticket | What |
|---|---|
| `588g0` | Monster Lab doesn't notice new API code |
| `hnwng`, `dx1wz`, `4hhyd`, `vfrbm`, `gjfs5` | signed calls, the visitor limit, many records in one call, #202 |
| `c7unw`, then `qn7m4` | runes on the JavaScript engine (#196), then delete the Go engine |
| `4b67t` | runes on handwraps, #203 |
| `x8h4a` | rituals have no level or traits in the index, so a level filter drops them |
| `a2s8d` | Ghost resistance that goes by steps of level: waits for the schema and the data |
| `clhr5` | the check scripts exist only on ares |
| `4b0o5` | real engine failures are lost among harmless warnings |
| `zg0ly` | which of a spell's traits a scroll or wand has: needs a rules decision |
| `lujf`, `7a75` | old record files left in S3 |
| `tsdhu` | a setting nothing reads |

Dependency PRs (`mo98c`): #126 (goja) needs its own PR and the full engine comparison, since it
runs every template. #21 (SQLite) is marked abandoned by Renovate.

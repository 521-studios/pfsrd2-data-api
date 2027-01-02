# pfsrd2-data-api

Go Lambda behind a Function URL that serves Pathfinder 2e data from S3/SQLite.

**New here? Read [docs/LANE.md](docs/LANE.md) first**: releases, index builds, checks, ways back, decisions and traps.

## Quick Start (local dev)

```bash
# From repo root
docker compose up
# API available at http://localhost:8090
```

## Architecture

- **Lambda** (`service/cmd/lambda/main.go`): cold start downloads SQLite DB from S3, serves via chi router
- **Local dev** (`service/cmd/local/main.go`): same code, plain net/http, Air hot-reload
- **DB watcher**: a goroutine checks the S3 ETag at most once per `WATCHER_INTERVAL` (default 5m) and refreshes if it changed. There is no ticker: each request nudges the watcher, and the request that starts a check waits for it, since Lambda freezes the instance once the request returns (xapg, kvkx). /db/status `last_error` shows a failed check or refresh
- **Template engine**: monster templates run in Go (`internal/template`) or in 521-engine's JS (`internal/jsengine`, goja), by `TEMPLATE_ENGINE=go|js` (terraform `template_engine`, default go; `deploy.yml` sets js for staging and production). Staging and local dev run both, production only one (`CompareTemplates`), to log `template engines match` or `template engines differ`. A selection that names a deity (`record`) runs only in JS: Go doesn't know `choose_deity`. `internal/jsengine/engine.js` is vendored: update it only with `service/scripts/vendor-engine.sh` (its first line names the 521-engine commit). Rune/material/spell applies stay in Go
- **Licence credits** (`internal/api/credit.go`; 521-architect content-ref.md, "Licences on a changed record"): the apply routes credit the licence of each template, family and rune in the record they return, in the licence of that name or in `other_licenses`. Not spells, materials or deities, and not `/creatures/{id}/resolved`. One of our records without a readable licence is a 500
- **No log quotes a caller's creature, template, answers or query string** (wyng6; the privacy policy promises it). Log an error from an apply as `jsengine.Reason(err)`, never as its text, and log only published ids. The `engine.js:N` in the reason, at the logged `engine_commit`, is the line that threw it
- **Visitor count** (`internal/api/visitors.go`): each running copy adds up a visitor's calls per minute by the `X-Viewer-Ip` header, which CloudFront sets, and puts `visitor_total` on the request's log line, never the address. A template apply counts as 3. It refuses nobody. Calls without the header aren't counted. Let's Roll's and Monster Lab's servers call through their sites, so each counts as a visitor
- **Indexer**: Python in the pfsrd2-automation repo, `pfsrd2/indexer/`: builds the DB and uploads to S3

## Terraform Ownership

This service owns all its own resources: S3 bucket, IAM roles/policies, Lambda function + Function URL, CloudWatch logs.

This service does **not** read from `infra` or `infra-frontend` remote state. Use AWS `data` sources to look up shared primitives by name (e.g. `data "aws_route53_zone"`).

Public-facing DNS, CloudFront distributions, and ACM certs are owned by `infra-frontend` — see workspace CLAUDE.md for the full rules.

## Terraform Outputs (consumed by infra-frontend)

| Output | Description |
|--------|-------------|
| `lambda_function_url` | Lambda Function URL — CloudFront API origin |
| `s3_bucket_name` | Data bucket name |
| `s3_bucket_regional_domain` | S3 regional domain — CloudFront images origin |
| `s3_bucket_arn` | Data bucket ARN |
| `indexer_iam_policy_arn` | IAM policy for pfsrd2-automation's index build to write to S3 |

## Entry IDs and game IDs

Every entry has an `entry_id`, a permanent random UUID (design: `521-architect/docs/architecture/entry-ids.md`). `game_id` is the citation hash, MD5 of `"{source_name}: {page}: {name}"`: it is for reconciling sources, and several entries can share one (a feat and the spell it grants).

- Every route that takes an id takes either (`internal/api/lookup.go`). Any id but the entry's own `entry_id` is a deprecated alias from the index's `entry_aliases`: the answer carries `Deprecation: true` and a canonical `Link`, and the lookup is logged as `alias lookup`, which terraform counts as the `AliasLookups` metric. A retired id is a 410.
- `?type=` picks one entry of a shared game_id. Without it a shared game_id is a 409 with `candidates` [{entry_id, type, name}]; `type` covers only the path's first id, and a spell swap always means the spell.
- The code reads both index shapes: the older one, keyed by game_id, has no entry ids, so none of the above applies to it and `entry_id` is left out. `{key}` in a query is the shape's key column (`internal/db/db.go`, `keyedBy`).

## Key endpoints

On every /search route a `q` over 200 characters, more than 50 traits or a `limit` over 1000 (also on /{type}) is a 400. So is a POST body over 1 MiB.

```
GET /search?q=dragon&type=monsters&type=npcs&level=5-10&traits=fire,dragon&category=Runes&subcategory=Property%20Runes&complexity=Complex&price_min=100&price_max=5000&sort=-price  (type repeatable = OR; price_* in copper, inclusive; unpriced excluded when a bound is set; sort=price|-price, unpriced last; rows carry alternates [{entry_id, game_id, name, edition}], their other-edition counterparts, when they have any; affliction=1 keeps only curses/diseases/poisons; tradition=arcane|divine|occult|primal keeps only its spells (also on both suggest routes; 503 on an index without traditions); applies_as_template=1 keeps monster templates plus the families that apply as one, attrs.applies_as_template; level_min/level_max inclusive integers; bad values → 400)
GET /search?q=wish&pairs=true&type=spells&counts=monsters,npcs&counts=feats  → one result per legacy/remastered pair: the remastered row, its legacy rows whole in alternates, either name finds it; fits=false on a half the filters exclude; counts = the total per group of types, whatever type is; limit ≤ 100, no edition/applicable_to; 503 on an index without entry ids (internal/db/pairs.go)
GET /search/suggest?q=dragon&type=monsters&traits=fire&category=Runes
GET /search/suggest/unified?q=orc&type=monsters  (edition-aware, with alternates; also takes traits/category/subcategory/complexity + level_min/level_max + affliction=1 (curses, diseases and poisons only; rows then carry save_dc/save_type); spell rows carry traditions when they have any; q may be empty when a filter is present → filter-only browse; item rows carry item_category/item_subcategory; rows and their alternate carry price/price_cp/bulk/traits when the entry has them, and price_min/price_max(+_cp) and level_min/level_max for items priced only per variant)
GET /search/facets?type=equipment&type=armor     → {"categories": {"Runes": ["Property Runes", ...], ...}}
GET /search/traits?q=fi&type=creatures&trait=undead  → co-occurring trait typeahead (narrowed by type + selected chips; items may also pass category/subcategory)
GET /types
GET /sources
GET /{type}?source=Bestiary&edition=legacy
GET /{type}/{schema_version}/{book}/{filename}
GET /entries/{id}?type=feats            → id is an entry_id or a deprecated alias (game_id); ?type= picks one of several entries sharing a game_id
POST /resolve  {"refs":[{"entry_id"?,"game_id"?,"type"?}]}  → [{game_id, type?, entry_id | null, name?, level?, candidates?, gone?}] in order; entry_id is tried first, then game_id; unknown ids stay as null; at most 500 refs; 503 until the index has entry ids
GET /entries/{game_id}/full?version=1.3   → a version the entry doesn't have serves the current one, with header X-Version-Fallback: version=<served> (also on /creatures/{id}/resolved and, as monster_version/template_version, the template apply routes)
GET /entries/by-aonid/{game-obj}/{aonid}   → resolve a stat-block link; one match = /entries/{game_id} shape, several (e.g. a reprinted trait) → {"matches":[{entry,versions},...]}; unindexed game-obj → 404; non-integer aonid → 400
GET /entries/{item_game_id}/eligible                         → grouped runes/materials/spell options for an item (`spells` only for a scroll or wand; materials carry grade_prices from the index's material_use_grades)
GET /entries/{item_game_id}/apply/{effect_game_id}?grade=N   → apply a rune/material/spell to the base item → {item, applied, patches}. Spells: only onto a scroll or wand (a staff is 409); rank=N holds it above its own rank, up to the holder's highest. A rune raises level/adds price; a fundamental rune in a filled slot, or a property rune etched again, upgrades it (charged the difference); a property rune's damage entry names it in `rune`, and `skipped` lists modes with no damage to add to; choices={"damage_type":"fire"} (URL-encoded JSON) records what was chosen when the rune was made. Materials: grade=low|standard|high[&form=F][&price=add|replace] raises level to the grade's and adds (default) or replaces the price, and the material is recorded in stat_block.material {name,grade?,ids}; every applied rune (property runes included) is recorded in item.stat_block.runes[{name,level,price,form,slot,edition,effects_complete?,aonid,game-obj,game-id,entry-id,choices?}] and raises the item's level / adds its price
POST /entries/{item_game_id}/apply/{effect_game_id}?grade=N  → same, but applies onto the in-progress item in the body (stacking)
GET /creatures/{game_id}/resolved?template=T1&template=T2&version=1.3  → {game_id, version, name, display_name, level, size, edition, max_health, templates:[{game_id,name}]}; templates apply in order with default selections (lets-roll ImportFromEb)
GET /openapi.yaml                    → this API's OpenAPI 3.1 spec (service/internal/api/openapi.yaml, embedded; root openapi.yaml is a symlink). TestEveryRouteIsInTheSpec fails CI when a route and the spec disagree
GET /db/status                        → code is the git commit of this build. Every reply has X-Rules-Version: <local_etag>-<code>, the key for a cache of results
POST /db/refresh
```

## Dev workflow

- Edit any `.go` file → Air recompiles automatically → requests use new code
- `POST /db/refresh` to pull a fresh DB from staging S3
- Env: `BUCKET_NAME`, `AWS_PROFILE`, `WATCHER_INTERVAL`, `IMAGE_DOMAIN`, `TEMPLATE_ENGINE`

## S3 structure

```
s3://521studios-{env}-pfsrd2-data/
├── db/pfsrd2.db
├── json/{type}/{schema_version}/{book}/{file}.json
└── images/{category}/{file}
```

## Deploy

### Staging
Deploys automatically on push to `main`. Manual dispatch also runs only from `main`: the staging environment's branch policy refuses any other ref before a step runs.
```bash
gh workflow run deploy.yml --ref main --field environment=staging
```

### Production
Manual only, must be triggered from `main`:
```bash
gh workflow run deploy.yml --ref main --field environment=production
```

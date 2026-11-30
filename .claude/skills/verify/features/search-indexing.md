# Search indexing

What a search engine is told about each page. `/sitemap.xml` lists exactly the pages meant for search results, and every one of them answers 200 without `noindex`. Pages that repeat each other or describe code nobody here read (unreviewed mods, terminal theme packs, off-list topic pages, comparison pages) still load and still install, but send `noindex, follow` and stay out of the sitemap. Related-listing sections are marked so Google never quotes them as a page's snippet, and a mod's title never ends mid-phrase. Spec #351 sets the policy.

## Sub-features

- `search-sitemap-clean` lists no `?page=`, `/mods/unreviewed/`, `/compare/` or `/alternatives/` URL, and every listed URL answers 200 with no `noindex`.
- `search-indexable-kept` keeps home, `/mods`, `/themes`, `/status-lines/best`, the guides, `/resources`, every reviewed mod and status line, and palette pages with a reviewed theme indexable, listed and canonical to themselves.
- `search-paged-home` serves `/?page=N` with no robots meta, canonical to itself, and absent from the sitemap.
- `search-theme-packs-noindex` sends `noindex, follow` on theme-only plugin pages (themes and no hooks module), leaves them out of the sitemap, and keeps their install prompt and `/marketplace.json` entry. Desktop theme mods stay indexable.
- `search-unreviewed-noindex` sends `noindex, follow` on `/mods/unreviewed/<owner>/<name>` and on palette pages with only unreviewed themes, keeps `Request a review`, and leaves both out of the sitemap.
- `search-facets-compare-noindex` sends `noindex, follow` on topic pages other than token-usage, themed, quota, git and cost, and on all six comparison pages, and leaves them out of the sitemap.
- `search-related-nosnippet` marks `More like this`, `More status lines` and `Related mods` with `data-nosnippet`, with no visible change.
- `search-cut-titles` titles a mod whose headline won't fit whole as `<Name> — Claude Code mod | statuslin.es` (or its theme wording), never a cut headline.

## How to get to it (user POV)

- A crawler fetches `http://localhost:3110/sitemap.xml`, then each page's HTML head.
- A visitor opens any of those pages, such as `/mods/<slug>`, `/c/<slug>`, `/status-lines/<facet>`, `/themes/<palette>`, `/alternatives/<tool>` or `/?page=2`.

## Driving it with agent-browser

Preconditions: a populated instance (see the README's "Fresh and populated instances"). A fresh DB has no listings, so most pages 404. Comparison pages and topic pages other than `best` need enough published status lines to render; with fewer they 404 and can only be checked on staging.

- **Sitemap sweep.** `curl -s http://localhost:3110/sitemap.xml`, extract each `<loc>`, and fetch each one. Every URL prints 200 and has no `<meta name="robots" … noindex`. No `<loc>` matches `page=|/mods/unreviewed/|/compare/|/alternatives/`.
- **Page head.** For a page, `curl -s <url>` and read `<meta name="robots">`, `<link rel="canonical">` and `<title>`. Pick theme-only plugins with `H sql "select m.slug from mods m join mod_versions v on v.id = m.current_version_id where m.status = 'published' and v.hooks_modules = '[]'::jsonb and exists (select 1 from mod_themes t where t.mod_version_id = v.id)"`. Each prints `noindex, follow`, a canonical to itself, and no `<loc>` in the sitemap.
- **Still installable.** On a noindexed theme pack, `curl -s` the page and find `Copy install prompt`. `curl -s http://localhost:3110/marketplace.json` still lists its slug.
- **Snippet markup.** On a mod page whose `get text main` shows `More like this`, `curl -s` the page and find `<section … data-nosnippet=""><h2 …>More like this`. On `/c/<slug>`, the same for `More status lines`.
- **Titles.** `curl -s` `/mods/<slug>` for a mod with a long headline. `<title>` is the headline whole, or `<Name> — Claude Code mod | statuslin.es`.
- **Client health.** `H errors anon`, then `H ab anon open` a noindexed theme pack and a mod page with `More like this`, `wait --load networkidle`, then `H errors anon` again, which prints `no page or console errors`.
- **Proof.** In `H evidence search-indexing`: the sitemap and its sweep, each page kind's robots, canonical, sitemap and title lines, the install and marketplace checks, the snippet markup, a screenshot of a noindexed page, the `H errors anon` output, and `NOTES.md`.

## Gotchas

- Driven on 2026-11-30 against a verify DB loaded from the local dev DB with `pg_dump --data-only --disable-triggers --inserts --on-conflict-do-nothing`, leaving out the session, account, verification, copy, vote and render-job tables. The dev data held 3 status lines and no `unreviewed_mods` rows, so `search-unreviewed-noindex` and `search-facets-compare-noindex` were skipped there.
- In zsh, quote `'/?page=2'`, or the shell treats `?` as a glob and the command fails.
- The home page's `<loc>` has no trailing path, so strip the origin with care when turning sitemap URLs into paths.

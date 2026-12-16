# Provenance

- **Skill name:** `ux-journey-architect`
- **Upstream repository:** https://github.com/Cornjebus/neo-user-journey
- **Upstream path:** `<repository root>`
- **Commit pinned at install:** `cd4e40d1e40cef2749bb46cdf05a9ec0c59eab7b`
- **Retrieved:** 2026-12-13
- **Installed by:** Kiro, VyomQuant frontend skill-ecosystem installation

Vendored unmodified. `SKILL.md` and all supporting files (`references/`,
`scripts/`, `assets/`) are exactly as published upstream. Upstream licence is
retained in this folder (`LICENSE*`); where the skill folder carried none, the
repository-level licence was copied as `LICENSE-upstream.txt`.

To refresh: re-clone the upstream repository and re-copy `<repository root>`.

---

## Licence evidence (recorded 2026-12-13)

**Status: MIT asserted in upstream documentation; NO `LICENSE` file in the repository.**

The GitHub API reports `license: null` for `Cornjebus/neo-user-journey`. Verified by
direct inspection of the tree at the pinned commit:

| Checked | Result |
| --- | --- |
| Tree at pinned commit | `README.md`, `SKILL.md`, `assets/`, `references/`, `scripts/` only |
| `LICENSE` / `LICENCE` / `COPYING` / `NOTICE` | **Absent** |
| `package.json` | **Absent** |
| `README.md` | Declares `## License` / `MIT` |
| This skill's `SKILL.md` front matter | Declares **no** licence field |
| Any stated redistribution restriction | **None found**; README documents copying the skill folder |

**Assessment.** Single-maintainer repository, last pushed 2025-12-14. The MIT grant is
asserted in prose only, and unlike the Vercel skills there is no per-skill front-matter
corroboration â€” this is the weakest licence position of the four vendored skills.

**Recommended remediation:** open an issue requesting a LICENSE file. If a public
redistribution of this repository is planned and no reply arrives, consider removing
this skill; its distinctive capabilities (journey mapping with emotional annotation,
synthetic personas, scored Nielsen-heuristic critique) have **no** equivalent among the
other installed skills, so substitution loses real capability.
See `docs/UX-DEFECT-INVENTORY.md` C2.

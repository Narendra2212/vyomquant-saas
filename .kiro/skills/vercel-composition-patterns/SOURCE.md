# Provenance

- **Skill name:** `vercel-composition-patterns`
- **Upstream repository:** https://github.com/vercel-labs/agent-skills
- **Upstream path:** `skills/composition-patterns`
- **Commit pinned at install:** `18e8440f8e9eebe072fe1617bf19af957e942a97`
- **Retrieved:** 2026-12-13
- **Installed by:** Kiro, VyomQuant frontend skill-ecosystem installation

Vendored unmodified. `SKILL.md` and all supporting files (`references/`,
`scripts/`, `assets/`) are exactly as published upstream. Upstream licence is
retained in this folder (`LICENSE*`); where the skill folder carried none, the
repository-level licence was copied as `LICENSE-upstream.txt`.

To refresh: re-clone the upstream repository and re-copy `skills/composition-patterns`.

---

## Licence evidence (recorded 2026-12-13)

**Status: MIT asserted in upstream documentation; NO `LICENSE` file in the repository.**

The GitHub API reports `license: null` for `vercel-labs/agent-skills`. That field is
populated by GitHub's licence *file* detector, so a null value means "no detectable
LICENSE file", **not** "no licence granted". Verified by direct inspection:

| Checked | Result |
| --- | --- |
| `LICENSE` / `LICENCE` / `COPYING` / `NOTICE` anywhere in the pinned tree | **Absent** |
| Repository `README.md` (at `main` and at the pinned commit) | Declares `## License` / `MIT` |
| Root `package.json` | No `license` field; marked `"private": true` |
| `CONTRIBUTING` / `.github/` / `AGENTS.md` / `skills.sh.json` | No licensing or redistribution terms |
| Any stated redistribution restriction | **None found** |

The repository's own README documents installation by copying the skill
(`npx skills add vercel-labs/agent-skills`), so vendoring is the intended use.

**Assessment.** A prose `License: MIT` is weaker evidence than an SPDX-matched
LICENSE file, but it is an explicit grant by the copyright holder and is the term
this vendoring relies on. Recorded here with its date so the basis is auditable
rather than assumed.

**Recommended remediation:** open an issue asking the maintainer to add the LICENSE
file the README already promises. Until then, treat MIT as asserted-not-filed.
See `docs/UX-DEFECT-INVENTORY.md` C2 and `docs/FRONTEND-SKILL-REGISTRY.md`.
**Additional corroboration:** this skill's own `SKILL.md` YAML front matter declares
`license: MIT` independently of the repository README.

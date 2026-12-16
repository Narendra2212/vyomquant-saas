# Provenance

- **Skill name:** `web-design-guidelines`
- **Upstream repository:** https://github.com/vercel-labs/agent-skills
- **Upstream path:** `skills/web-design-guidelines`
- **Commit pinned at install:** `18e8440f8e9eebe072fe1617bf19af957e942a97`
- **Retrieved:** 2026-12-13
- **Installed by:** Kiro, VyomQuant frontend skill-ecosystem installation

Vendored unmodified. `SKILL.md` and all supporting files (`references/`,
`scripts/`, `assets/`) are exactly as published upstream. Upstream licence is
retained in this folder (`LICENSE*`); where the skill folder carried none, the
repository-level licence was copied as `LICENSE-upstream.txt`.

To refresh: re-clone the upstream repository and re-copy `skills/web-design-guidelines`.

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
**Note:** this skill's own `SKILL.md` front matter declares **no** licence field, so the
claim rests entirely on the repository-level README.
### The rule payload has a cleaner provenance than this wrapper

This skill is a thin harness: `SKILL.md` instructs the agent to read
`references/command.md`, which is a SHA-256-pinned snapshot of the **Web Interface
Guidelines** taken from `vercel-labs/web-interface-guidelines` at commit `434b7f9`.

**That repository carries a real MIT `LICENSE` file** (GitHub API reports
`spdx_id: "MIT"`). So the substance of this skill â€” the guideline text that does the
actual work â€” is unambiguously MIT-licensed; only the ~2 KB `SKILL.md` wrapper derives
from the unlicensed-by-file `vercel-labs/agent-skills`.

**Recommended remediation (preferred for this skill):** re-source it directly from
`vercel-labs/web-interface-guidelines`, vendor that repository's `LICENSE` as
`LICENSE-upstream.txt`, and keep the wrapper. That resolves this skill completely
without losing capability, and is the cheapest of the four to fix.

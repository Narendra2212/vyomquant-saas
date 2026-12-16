# Design-Engineering Skills Inventory

Agent skills installed at `.kiro/skills/` for the UI/UX transformation programme.
These are **development instructions for Kiro**, not runtime application
dependencies. Nothing here is imported by `algo22-terminal` and nothing here
affects the production bundle.

**Location:** `.kiro/skills/` at the **repository root**, not under
`algo22-terminal/`. Verified against `origin/main`, which already carries
`.kiro/specs/*` and `.kiro/security-template.md` at the root and has no
`algo22-terminal/.kiro`. Placing them beside the application would have created a
second, competing `.kiro` root.

**Commit:** `6a91bad0`

## 1. Totals

| Measure | Count |
|---|---|
| Skills installed | 89 |
| With `SKILL.md` | 89 |
| With `SOURCE.md` provenance record | 84 |
| With an upstream `LICENSE` file | 80 |
| Total size | 57.1 MB |

Validated 89/89 against the Kiro skill contract: directory name equals the
frontmatter `name`, `name` matches `^[a-z0-9-]{1,64}$`, and `description` is within
1024 characters.

One skill dominates the footprint: `design-taste-frontend` is roughly 35 MB of the
57.1 MB, because its upstream payload carries a large reference corpus.

## 2. By upstream source

Counts are derived from the `SOURCE.md` recorded in each skill directory, not from
memory of what was requested.

| Upstream repository | Skills |
|---|---|
| `github.com/podo/design-agent-skills` | 21 |
| `github.com/emilkowalski/skills` | 19 |
| `github.com/addyosmani/agent-skills` | 11 |
| `github.com/wshobson/agents` | 5 |
| `github.com/mblode/agent-skills` | 5 |
| `github.com/nextlevelbuilder/ui-ux-pro-max-skill` | 5 |
| `github.com/danielteles/awesome-agent-skills` | 4 |
| `github.com/vercel-labs/agent-skills` | 3 |
| `github.com/anthropics/skills` | 2 |
| `github.com/millionco/react-doctor` | 2 |
| `github.com/Cornjebus/neo-user-journey` | 1 |
| `github.com/Dammyjay93/interface-design` | 1 |
| `github.com/JPeetz/agent-skills` | 1 |
| `github.com/Leonxlnx/taste-skill` | 1 |
| `github.com/Nutlope/hallmark` | 1 |
| `github.com/currents-dev/playwright-best-practices-skill` | 1 |
| `github.com/pbakaus/impeccable` | 1 |
| *(no `SOURCE.md` — VyomQuant originals)* | 5 |

## 3. VyomQuant originals

Five skills were authored for this project rather than imported. They carry
`Proprietary` in their frontmatter and therefore have no upstream `LICENSE`:

| Skill | Purpose |
|---|---|
| `vyomquant-trading-ux` | Trading-terminal interaction conventions. |
| `vyomquant-design-system` | The project's token and primitive contracts. |
| `vyomquant-live-interface-engineering` | Live-data surface construction. |
| `vyomquant-trading-safety-ux` | Safety-critical control and confirmation patterns. |
| `vyomquant-visual-qa` | Browser verification method, including the probe-token technique. |

## 4. Licensing

80 of 89 carry an upstream `LICENSE`. The nine without break down as:

- **Five VyomQuant originals** (§3) — `Proprietary`, no upstream to attribute.
- **`ux-journey-architect`, `vercel-composition-patterns`,
  `vercel-react-best-practices`, `web-design-guidelines`** — upstream ships the
  licence as README prose (MIT) rather than as a `LICENSE` file. The grant is
  present; the file is not.

`web-design-guidelines` warrants a specific note: its payload is a SHA-256-pinned
snapshot of `vercel-labs/web-interface-guidelines` at commit `434b7f9`, which is
MIT-licensed. The pin is recorded so the snapshot can be re-verified against
upstream rather than trusted.

An earlier working assumption that these four were unlicensed was **wrong** and is
corrected here: the licence exists, it is simply not in a file the audit script
recognised.

## 5. Deliberate exclusions

| Requested | Decision |
|---|---|
| `uipro init --ai kiro` | **Not run.** An unverified third-party CLI writing into `.kiro/` could rewrite existing steering. The five relevant skills were vendored instead from pinned commit `d638695`. |
| Expo / Swift skills from `emilkowalski/skills` | **Not imported.** This is a web frontend; importing them would inflate the count without adding capability. |
| `ask-sonner` | **Not imported.** Conditional on the application using Sonner; it does not. |
| GSAP official skills, Motion AI Kit, TradingView chart skills, shadcn | **Not installed on this branch.** Recorded as outstanding in §7 rather than claimed. |

Duplicate guidance appearing in more than one upstream repository was installed
once, not once per source.

## 6. Steering

`.kiro/steering/vyomquant-frontend-excellence.md` is present and was transferred in
the same commit. The brief also names `vyomquant-landing-design.md` and
`vyomquant-app-design.md`; neither exists yet on this branch.

## 7. Outstanding

Not installed, and not claimed as installed:

- GSAP official skill collection (`greensock/gsap-skills`).
- Motion AI Kit (`motiondivision/ai-kit`, `npx motion-ai`).
- TradingView `lightweight-charts` and plugin-authoring skills.
- shadcn/ui skill — conditional, and the existing custom primitive system does not
  warrant it.
- Anthropic `webapp-testing` and `frontend-design` were requested; `anthropics/skills`
  contributed 2 skills, and which two should be confirmed against the brief before
  the gap is declared closed.

Re-downloading the 21 upstream repositories was explicitly out of scope for this
session, so these gaps were not closed opportunistically.

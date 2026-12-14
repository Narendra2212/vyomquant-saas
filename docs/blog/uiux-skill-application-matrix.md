# Blog UI/UX skill application matrix

**Phase E1 result: none of the nine required skills are installed or obtainable on this
machine.** This document records what was searched, what was found, and what was used
instead. Nothing here claims a skill was applied when it was not.

Discovery performed 2026-12-14 against machine `acp-client`, user `C:\Users\aa`, workspace
`C:\Users\aa\Downloads\vq-seo`.

## Locations searched

Every location named in the brief, plus the agent's own resource catalogue.

| Location | Exists | Contents |
| --- | --- | --- |
| `C:\Users\aa\.claude\skills\` | yes | `kicad-library`, `kicad-manufacture`, `kicad-pcb`, `kicad-review`, `kicad-schematic`, `konnect`, `synced` |
| `C:\Users\aa\.agents\skills\` | yes | 178 MATLAB / Simulink / RoadRunner / SimBiology skills |
| `C:\Users\aa\.kiro\skills\` | yes | empty |
| `<workspace>\.claude\skills\` | **no** | — |
| `<workspace>\.agents\skills\` | **no** | — |
| `<workspace>\.kiro\` | yes | `specs` only — no skills directory |
| `C:\Users\aa\AppData\Roaming\Claude` | **no** | — |
| `C:\Users\aa\AppData\Local\Claude` | **no** | — |
| `C:\Users\aa\.claude\skills\synced\` | yes | `built-in-browser`, `chrome-browser`, `computer-use`, `deep-research`, `docs`, `docx`, `google-workspace`, `import-memory`, `morning`, `pdf`, `pptx`, `skill-creator`, `xlsx` |
| `C:\Users\aa\.claude\plugins\marketplaces\claude-plugins-official` | yes | 316 plugins — enumerated and keyword-searched |
| Agent resource catalogue (`load_resource`) | yes | MATLAB/Simulink skills; Powers for security, Checkmarx, Miro, Postman, SonarQube, Supabase, finance-SaaS architecture |

Searches run: recursive `SKILL.md` scan across the whole user profile; recursive directory
scan for `skills`; and a name scan for `ui-ux|uiux|pro-max|promax|hallmark|vercel|awesome-ux|accesslint|access-lint|heuristic|web-design|react-best|composition-pattern`.
The name scan returned **zero** directory matches.

## The matrix

| Skill | Verified | Guidance extracted | Implementation evidence |
| --- | --- | --- | --- |
| UI/UX Pro Max | **No — not found** | none | none; no such skill exists in any searched registry |
| hallmark | **No — not found** | none | none |
| Vercel Web Design Guidelines | **No — not found** | none | none |
| Vercel React Best Practices | **No — not found** | none | none |
| Vercel Composition Patterns | **No — not found** | none | none |
| awesome-ux-skills | **No — not found** | none | none |
| AccessLint | **No — not found** | none | none |
| UX Heuristics Review | **No — not found** | none | none |
| awesome-ux-skills bundle | **No — not found** | none | none |

### On the `vercel` plugin

The official marketplace does contain a plugin named `vercel`, and it would be easy to
mistake it for the three "Vercel Design Skills" above. It is not them. Its description is
*"Vercel deployment platform integration. Manage deployments, check build status, access
logs, configure domains"* — a deployment-API integration with no design, React-practice or
composition-pattern guidance. Installing it would not satisfy rows 3-5 and it is not
recorded as doing so.

## Substitutes available from a trusted source, not yet installed

These are in Anthropic's official marketplace, already present on disk at
`C:\Users\aa\.claude\plugins\marketplaces\claude-plugins-official`. They are *related*, not
equivalent, and **none has been installed** — installing into the user's profile is their
decision, not the agent's.

| Plugin | Description (verbatim from `marketplace.json`) | Relevance |
| --- | --- | --- |
| `frontend-design` | "Create distinctive, production-grade frontend interfaces with high design quality. Generates creative, polished…" | Closest genuine substitute for *UI/UX Pro Max* and the Vercel web-design rows |
| `superdesign` | "Design or redesign frontend UI and marketing graphics on the Superdesign infinite canvas. Reads your codebase…" | Design exploration; canvas-based, needs its own service |
| `ui-theme-designer` | "Plugin for coding agents working with UI theme designer. Bundles two skills: how-to and conceptual answers…" | Theming only; VyomQuant already has a token system |
| `figma` | "Figma design platform integration. Access design files, extract component information, read design tokens…" | Only useful if Figma source files exist for VyomQuant |

No substitute exists in the official marketplace for **AccessLint** or **UX Heuristics
Review**.

## What is being used instead, and why it is adequate

Accessibility and usability verification does not depend on the missing skills. The repo
already carries stronger, *executable* equivalents:

| Requirement | Replacement actually available | Evidence path |
| --- | --- | --- |
| AccessLint | `axe-core` driven Playwright sweep over every route, already wired as the `14 Accessibility` workflow on a pinned `ubuntu-24.04` runner | `.github/workflows/14-a11y.yml`, `algo22-terminal/playwright.config.ts` |
| Vercel Web Design Guidelines | The project's own design specification and 107-token system with light/dark themes, generated into JS and guarded against staleness by CI | `algo22-terminal/src/styles/tokens.css`, `src/design/tokens.js`, `src/design/theme.jsx`, `algo22-terminal/DESIGN_SYSTEM_V2.md`, `.kiro/specs/vyomquant-ui-redesign/design.md` |
| Vercel Composition Patterns | Existing component conventions under `src/components/` plus the repo's layout sweep at three viewports | `.github/workflows/11-layout.yml` |
| UX Heuristics Review | Performed manually against Nielsen's ten heuristics and recorded in `docs/blog/ux-heuristics-review.md` | that document, once E9 runs |

Using the repo's real axe-core sweep is **better** evidence than an AccessLint report would
have been, because it runs in a real browser against every route and already blocks CI.

## Honest limitations

1. Rows 1-9 of the matrix are all "No". Any claim that this blog was built *with* those
   skills would be fabricated.
2. The UX heuristics review in E9 is the agent's own structured judgement against published
   heuristics, not the output of a dedicated review skill. It is labelled as such in that
   document.
3. No skill was installed during discovery. Nothing in `.claude/skills/`,
   `.agents/skills/` or `.kiro/skills/` was created, modified or overwritten.

# UX review — Exchange Connections (`/app/exchange`)

A11Y-01 follow-up. Reviewed 2026-11-23 against `main` at `c9597f5d`, in Chromium at
1440x900 and 1280x800, with no backend reachable.

## Why this page

It is the gate. Nothing in Monitor has data, no strategy can deploy to live, and no order
reaches a venue until an exchange account is connected here. Every other page's empty state
is downstream of this one. It is also the page where a user hands over API keys, so it is
where trust is won or lost.

## What I could and could not see

No backend was running, so what follows is a review of the **first-run and
backend-unreachable** states. That is the right place to start — it is the state every new
user is in, and the state this page spends most of its life in for them — but it is not the
whole page. **I never saw the connected state**: a populated account list, a key that failed
validation, a venue in degraded health, the delete-a-connection flow. Those are unreviewed
and nothing here should be read as covering them.

Findings are split into defects (something is wrong) and judgements (something works as
designed and the design is worth reconsidering). The split matters: three of the items below
are deliberate, documented decisions, and I am arguing with them rather than reporting them
broken.

---

## Defects

### D1 — One backend outage is reported three times, with four blanks and two buttons

The page renders, in one viewport:

* four metric tiles reading `CONNECTED —`, `ACTIVE BOTS —`, `VENUE HEALTH —`, `SUPPORTED —`
* `Connected exchanges` → "No connection to VyomQuant", "Try again", support reference
* `Select an exchange` → "No connection to VyomQuant", "Try again", support reference

Same cause, same sentence, twice, plus four dashes. The user has to work out that these are
one problem and not five, and then decide which `Try again` to press — or press both, which
issues two sets of requests.

The two support references are *different* (`req_5b74788e…` in one panel), so a user who
quotes one is quoting a single failed request rather than the page's problem.

**Recommend:** when the page's primary read fails, one page-level error surface, one retry,
one reference. Panels within a failed page should render as unavailable without each
re-litigating the cause. The ingredients already exist — `ds/Panel` has a `state`, and the
codebase's `not available` marker pattern is exactly this distinction.

### D2 — The error blames the user's connection, and it is the one thing that is definitely fine

> No connection to VyomQuant
> Check your internet connection and try again.

The page loaded. The fonts loaded. The cookie banner loaded. The user's internet is
demonstrably working; what failed is the API. This sends someone to reboot a router over a
server-side problem, and if they are on a corporate network it sends them to their IT desk.

This copy is also out of step with the standard the rest of the codebase holds itself to.
`tokens.css`, `ds/Panel` and the `not available` markers are rigorous about never asserting
something that was not observed — "Your profile record did not carry a created-at", "Nothing
measures the health of your exchange connections". Then the error path asserts a diagnosis it
has no evidence for.

**Recommend:** name what was actually observed. "VyomQuant could not be reached" is true;
"check your internet connection" is a guess. If the distinction is available (a network error
versus a 5xx versus a timeout), say which — `design/errorCopy.js` is already the place that
would own it.

### D3 — The cookie banner permanently covers the bottom ~100px of every page

`components/legal/CookieConsent.jsx` is `fixed inset-x-0 bottom-0 z-[100] … p-4`, and
**nothing compensates for its height**: `App.jsx` renders `<CookieConsent />` as a sibling and
no page, nor `<main>`, reserves space for it.

So until it is dismissed it sits on top of the page content — 100px at 1440x900. Verified on
this page and every other route in the sweep.

It is worst precisely here. The band it covers is where `Select an exchange` and
`API credentials` begin, so the first-time user — the only user who has not dismissed the
banner — has the page's primary action partly hidden behind a consent dialog.

**Recommend:** reserve the banner's height while it is open, as `padding-bottom` on the
shell's scroll container. The banner already knows whether it is open; the shell does not.

### D4 — "Choose an exchange" is an instruction wearing a button

Inside `API credentials`:

> No exchange selected
> Choose an exchange on the left to see the credentials it needs.
> **[ Choose an exchange ]**

The sentence is the instruction and the button restates it. Worse, the panel it points at is
itself showing an error, so the button's destination is a failure state. A control that leads
somewhere broken is the dead affordance this design system elsewhere works hard to remove —
`ds/CommandButton` throws in development rather than render an unexplained disabled control,
which is the same principle.

**Recommend:** drop the button, keep the sentence. Or make it move focus to the exchange list
and disable it with a stated reason while that list is unavailable.

### D5 — Breadcrumb and heading disagree

The breadcrumb reads **Exchange accounts** (`navigation.js:262`); the `<h1>` reads **Exchange
Connections**; the subtitle says "Connect your exchange accounts". Three namings of one thing
in one glance. Nothing breaks, but a user cannot tell whether "accounts" and "connections"
are the same concept, and on a page about linking third-party accounts that ambiguity is not
free.

**Recommend:** pick one noun and use it in the breadcrumb, the heading, the account menu and
the empty-state copy.

---

## Judgements

### J1 — The strongest position on the page is given to four tiles that are empty exactly when the page is needed

`CONNECTED`, `ACTIVE BOTS`, `VENUE HEALTH`, `SUPPORTED` occupy the full width of the top
band. For a user with no connection — the only user who has to be on this page — all four
read `—`, by definition. The page's most prominent element is guaranteed to be information-free
for its primary audience.

`SUPPORTED` is the sharpest version of this: the set of supported venues is a property of the
product, not of the user's account, and it is the single most useful fact for someone deciding
whether to connect. It is blank.

**Recommend:** make the tiles earn the space. Show them once there is at least one connection;
before that, give the band to the one thing a new user wants — which exchanges are supported —
and to the action.

### J2 — The page's job is below the fold, behind an error, under the banner

`Select an exchange` starts around y≈600 at 1440x900 and its action area is under the cookie
banner. The only control in the header is `Refresh`. A first-time user arrives at a page whose
visible content is four dashes and two error blocks, and whose purpose is off-screen.

**Recommend:** lead with the choice. On a page with no connections, `Select an exchange`
belongs at the top; `Connected exchanges` has nothing to list and can come after.

### J3 — The page that gates the product has no entry point in the primary nav

`components/shell/navigation.js` fixes the sidebar at nine entries in four groups, and
`exchange` is deliberately not one of them: §6.4 and task 8.8 moved it, `risk`, `billing`,
`support` and `notifications` to the account menu, and `nav-contract.test.js` holds the set
at nine. This is a decision, not an omission, and the docblock gives its reasoning — the
groups are ordered "as a trader works: is everything OK → build and validate → understand
what happened → rehearse and find more".

**That is the order a *returning* trader works.** It is not the order a new one does, and
Exchange Connections is the difference: it is a setting for someone already connected and
step one for everyone else. Filing it under the account menu is correct for the first
audience and hides the prerequisite from the second. The sidebar currently offers a new user
nine destinations, all of which are empty until they visit a tenth that is not listed.

**Recommend:** not a tenth permanent entry — the nine-entry contract is sound and worth
keeping. Surface the prerequisite *conditionally*: while no exchange is connected, the thing
a new user needs is a visible path to connecting one, from the Dashboard's empty state or a
first-run strip. `components/FirstTradeWizard.jsx` and `pages/Wizard.jsx` suggest that path
may already exist; if so, the finding is that it is not discoverable from this page's
neighbours, which is a smaller fix than changing the nav.

---

## Not assessed

* The connected state, in all its forms. See the top.
* Key validation and the failure modes of a wrong, expired or wrongly-permissioned key —
  the highest-stakes moment on this page and entirely unreachable without a backend.
* Deleting or rotating a connection.
* Keyboard-only traversal of the full flow. The static `jsx-a11y` ratchet holds this file at
  zero findings and the runtime sweep reports no serious or critical violation on the route,
  but neither of those walks the flow.
* Mobile and tablet widths. §11.6 defines a review mode for the builder; I did not check what
  this page does below 1024px.

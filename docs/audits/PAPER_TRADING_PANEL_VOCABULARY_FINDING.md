# Paper Trading cannot adopt `ds/Panel` without a §11.1 amendment

**Measured 2026-11-23 against `main` at `7d954e96`, after PRs #417 and #427 shipped the
Paper Trading retail pass.** Raised as a finding rather than built, because
`retail-ui-simplification` Requirement 17 is a P0 and says so: *"No new `usePanelState`
state… If a page cannot be built from the existing set, that is a finding to raise and the
page waits."*

This supersedes the standing description in `pages/PaperTrading.jsx`'s TASK 25.2 docblock
("routing these panels through it would merge two distinct server refusals"). That is
**true at the state-name level and misleading as a summary** — it reads as though the whole
page is unmigratable, and the measurement says six of its eight states migrate cleanly
today. The blocker is two states, and naming them precisely is the point of this document.

## 1. Six of the eight map today, with their copy intact

`pages/paperTradingFormat.js` declares Paper Trading's eight; `hooks/usePanelState.js:100`
declares §11.1's eight. The projection:

| Paper Trading state | §11.1 state | copy survives? | mechanism |
|---|---|---|---|
| `loading` | `loading` | yes | `ds/Panel` `loading` prop |
| `empty` | `empty` | yes | `empty` prop takes `EmptyState` props |
| `error-with-retry` | `error` | yes | `error` prop carries `onRetry` |
| `unauthorised` | `unauthorised` | yes | `unauthorised` prop |
| `expired-subscription` | `unavailable` | **yes** | `unavailable: {reason}` |
| `unavailable-strategy` | `unavailable` | **yes** | `unavailable: {reason}` — different string |
| `disabled` | — | **no home** | — |
| `feed-disconnected` | — | **no home** | — |

**The two entitlement refusals are not actually lost.** `components/ds/Panel.jsx:216`
declares `unavailable: {reason: string}` as a *required* human reason, annotated
"Requirement 19.3". Both refusals share the state name and keep distinct copy, which is
what 19.3 protects — the marker says *that* a panel has no data, the reason says *why*.
TASK 25.2's objection overstates this one.

What is genuinely weaker is the **structured code**. Paper Trading renders
`Reported by the server as MARKETPLACE_SUBSCRIPTION_EXPIRED` from a dedicated `code` prop;
`unavailable` takes only `reason`, so the code would have to be folded into prose. That is
a real but minor loss, and it is a `ds/Panel` prop away from being no loss at all.

## 2. The two that do not map, and what forcing them costs

`hooks/usePanelState.js:204` is the whole problem in one line:

```js
return PAPER_TRADING_STATE_TO_PANEL_STATE[state] ?? PANEL_STATES.ERROR;
```

The map at `:145` has four entries. `disabled` and `feed-disconnected` are not among them,
so both fall through to `error`. That would report:

- a control that is simply **not applicable** in the session state the server reported —
  a `CREATED` session admits none of pause/resume/stop/reset — as a **failed read**; and
- a **degraded market-data feed**, which is a true and correctly-reported condition of the
  data, as a **failed read**.

Both are worse than what ships today. `error` means "this read did not complete"; neither
of these is a read that did not complete. This is the same class of defect
`production-launch-hardening` existed to remove — a panel making a claim that is not the
claim the server made.

## 3. The guard that makes this a spec change, not an implementation task

```
tests/unit/hooks/usePanelState.test.js:85
  it('names exactly §11.1's eight, and no others', ...)
```

Adding two states fails that assertion. Editing it to pass is precisely what
`retail-ui-simplification`'s rules forbid — *"A failing guard is never skipped, widened, or
deferred"* — and §11.1 is an approved document that enumerates the eight. So the amendment
has to be approved before the code moves, in that order.

`ALL_PANEL_STATES` (`:112`) and `STATES_WITHOUT_CHILDREN` (`:119`) both derive from the
same object, so the mechanical change is small. The approval is the expensive part.

## 4. `disabled` is not Paper Trading-specific

Worth knowing before this is dismissed as one page's problem:
`pages/SignalTrace.jsx:2272` and `:2281` already hand-roll
`disabledReason="No signals in view to export."` on an export control. That page is fully
migrated and still needed the concept, and it solved it locally because the vocabulary has
no word for it. That is two independent pages inventing the same missing state.

`feed-disconnected` is narrower — it is a market-data condition, so it plausibly belongs to
the trading pages only (`LiveTrading`, `PaperTrading`, `SignalTrace`).

## 5. Options

| # | option | spec change | cost |
|---|---|---|---|
| A | Add `disabled` + `feed-disconnected` to §11.1 and `ds/Panel` | **yes** — §11.1, Req 17, one guard | one primitive 11 pages render; additive, defaults to `ready` |
| B | Map both onto `unavailable` with distinct reasons | no | `data-panel-state="unavailable"` for a non-applicable control; **breaks** `PaperTrading.test.jsx`'s `REQUIRED_PANEL_STATES` completeness gate, which is what stops a ninth state appearing unnoticed |
| C | Keep `PanelBody` for those two, `ds/Panel` for the other six | no | two status renderers on one page — the single property `PaperTrading.jsx` explicitly holds ("there is no second status renderer on this page") |
| D | Do nothing | no | cosmetic only; every distinction stays, panels keep their own chrome |

## 6. Recommendation

**Option A, as its own commit, not inside a page migration.** The docblock already
predicted this shape: *"what would make the structural reading available is a collection
content model on the shared panels plus a state vocabulary that admits this page's eight —
changes to `components/trading/*` and to §11.1, not to this page."*

Sequenced:

1. Amend §11.1 to ten states; record `disabled` and `feed-disconnected` with the reason each
   exists and the evidence above.
2. `hooks/usePanelState.js` — two entries in `PANEL_STATES`, both added to
   `STATES_WITHOUT_CHILDREN`, both added to `PAPER_TRADING_STATE_TO_PANEL_STATE`. Update
   `usePanelState.test.js:85` **in the same commit as the amendment**, so the guard moves
   with the document rather than to make a page pass.
3. `ds/Panel.jsx` — `disabled: {reason}` and `feedDisconnected: {feedState, note}`, both
   with a required reason, mirroring `unavailable`'s contract.
4. Optionally add `code` to `unavailable` so §1's one real loss disappears.
5. Only then migrate Paper Trading's panels, and repoint `SignalTrace`'s local
   `disabledReason` at the shared state.

**Option D is a defensible hold.** Nothing is broken today; the cost is that one page's
panels do not share `ds/Panel`'s chrome and `data-panel-state` contract. If the answer is
"not now", the useful output of this document is that the gap is two states wide and
written down, rather than "Paper Trading never migrated" with no reason attached.

## 7. What was shipped instead

PRs #417 and #427 took everything that did **not** require this decision: ordering, weight,
progressive disclosure, absence copy confined to its own state, and the page header onto the
shared `ds/PageHeader`. Regression held by
`tests/unit/pages/paperTradingRetailLayout.test.jsx` (24 declarations on order, disclosure
state and weight) and `src/pages/__tests__/PaperTrading.test.jsx` (49, unchanged across both
PRs).

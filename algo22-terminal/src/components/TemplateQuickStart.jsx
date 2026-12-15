/**
 * components/TemplateQuickStart.jsx — F1: start from a template, then a guided first run.
 *
 * Three steps, each a real server call and nothing simulated:
 *
 *   1. **Choose** a template, its market and its timeframe (`GET /api/strategy-templates`).
 *   2. **Create** it: the template's graph (`GET /api/strategy-templates/{id}/graph`) is
 *      saved through the ordinary `POST /api/strategies`, so the server compiles it, counts it
 *      against the plan's strategy quota and records version 1, exactly as for a hand-built one.
 *   3. **Backtest** that saved version on the version-backtest pipeline the Backtester uses
 *      (`strategiesApi.executeBacktest`), then hand off to the strategy page, where paper
 *      deployment goes through the existing preflight. Nothing here deploys or places orders.
 *
 * A backtest that fails does not undo the strategy: it was saved, and the hand-off still
 * offers it, with the failure said in words.
 */

import { useCallback, useMemo, useState } from "react";
import { CheckCircle, LayoutTemplate } from "lucide-react";

import { api } from "../api";
import { apiErrorMessage } from "../design/apiErrors";
import { readRefusal } from "../design/entitlements";
import { usePanelState } from "../hooks/usePanelState";
import { UpgradePrompt } from "./gates/UpgradePrompt";
import { Alert } from "./ds/Alert";
import { CommandButton } from "./ds/CommandButton";
import { Field } from "./ds/Field";
import { Metric } from "./ds/Metric";
import { Panel } from "./ds/Panel";

/** How far back the first backtest looks, by timeframe: enough bars to trade, quick to run. */
export const BACKTEST_DAYS_BY_TIMEFRAME = Object.freeze({
  "1m": 7,
  "5m": 30,
  "15m": 60,
  "30m": 90,
  "1h": 180,
  "4h": 365,
  "1d": 730,
});

const PHASE = Object.freeze({
  PICK: "pick",
  CREATING: "creating",
  BACKTESTING: "backtesting",
  DONE: "done",
});

const STYLE_LABEL = Object.freeze({
  trend: "Trend following",
  mean_reversion: "Mean reversion",
  breakout: "Breakout",
});

const isoDate = (date) => date.toISOString().slice(0, 10);

/** `{start_date, end_date}` ending today, `days` long. Exported for the test. */
export function backtestWindow(timeframe, now = new Date()) {
  const days = BACKTEST_DAYS_BY_TIMEFRAME[timeframe] ?? 90;
  const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { start_date: isoDate(start), end_date: isoDate(now) };
}

const strategyIdOf = (created) =>
  created?.id ?? created?.data?.id ?? created?.strategy?.id ?? null;

/** The run's metrics: `executeBacktest` answers with `{results: {...}}`. */
const resultsOf = (run) => (run && typeof run.results === "object" && run.results) || null;

/**
 * @param {Object} props
 * @param {(strategy: {id: string, name: string}) => void} [props.onCreated] Called once the
 *   strategy is saved (before the backtest), so a list can refresh.
 * @param {(strategyId: string) => void} props.onOpenStrategy Hand-off to the strategy page.
 * @param {string} [props.className]
 */
export function TemplateQuickStart({ onCreated, onOpenStrategy, className = "" }) {
  const catalog = usePanelState(() => api.strategyTemplates.list(), { deps: [] });
  const templates = useMemo(() => {
    const body = catalog.data?.data ?? catalog.data;
    return Array.isArray(body?.templates) ? body.templates : [];
  }, [catalog.data]);

  const [selectedId, setSelectedId] = useState(null);
  const [symbol, setSymbol] = useState("");
  const [timeframe, setTimeframe] = useState("");
  const [phase, setPhase] = useState(PHASE.PICK);
  const [error, setError] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [created, setCreated] = useState(null);
  const [run, setRun] = useState(null);
  const [runError, setRunError] = useState(null);

  const selected = templates.find((t) => t.id === selectedId) ?? null;

  const choose = useCallback((template) => {
    setSelectedId(template.id);
    setSymbol(template.default_symbol);
    setTimeframe(template.default_timeframe);
    setError(null);
    setRefusal(null);
  }, []);

  const start = useCallback(async () => {
    if (!selected) return;
    setError(null);
    setRefusal(null);
    setPhase(PHASE.CREATING);

    let strategy;
    try {
      const body = await api.strategyTemplates.graph(selected.id, { symbol, timeframe });
      const saved = await api.strategies.create(body?.data ?? body);
      const id = strategyIdOf(saved);
      if (!id) throw new Error("The strategy was not saved: the server returned no id.");
      strategy = { id, name: saved?.name ?? body?.name ?? selected.name };
    } catch (err) {
      const planRefusal = readRefusal(err);
      if (planRefusal) setRefusal(planRefusal);
      else setError(apiErrorMessage(err, "The strategy could not be created."));
      setPhase(PHASE.PICK);
      return;
    }

    setCreated(strategy);
    if (onCreated) onCreated(strategy);

    setPhase(PHASE.BACKTESTING);
    try {
      const result = await api.strategies.executeBacktest(strategy.id, {
        ...backtestWindow(timeframe),
        initial_capital: 10000,
      });
      setRun(result);
    } catch (err) {
      setRunError(apiErrorMessage(err, "The backtest could not be run."));
    }
    setPhase(PHASE.DONE);
  }, [selected, symbol, timeframe, onCreated]);

  const reset = useCallback(() => {
    setPhase(PHASE.PICK);
    setSelectedId(null);
    setCreated(null);
    setRun(null);
    setRunError(null);
  }, []);

  const metrics = resultsOf(run);

  return (
    <Panel
      title="Start from a template"
      state={catalog.state}
      loading={{ kind: "skeleton-table", rows: 3, columns: 1 }}
      empty={{ icon: LayoutTemplate, headline: "No templates are published", body: "Open the strategy builder to draw one instead." }}
      error={{ error: catalog.error, onRetry: catalog.refetch }}
      className={className}
      data-testid="template-quick-start"
    >
      {phase === PHASE.DONE && created ? (
        <div className="flex flex-col gap-3" data-testid="template-first-run">
          <div className="flex items-center gap-2 text-body text-content-primary">
            <CheckCircle size={18} aria-hidden="true" className="text-status-live" />
            <span>
              Saved <strong>{created.name}</strong> as version 1.
            </span>
          </div>
          {runError ? (
            <Alert severity="warning" title="The first backtest did not finish">
              {runError} The strategy is saved; you can backtest it from its page.
            </Alert>
          ) : metrics ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Metric label="Total return" value={metrics.total_return_pct} format="percent" precision={1} tier={2} />
              <Metric label="Win rate" value={metrics.win_rate_pct} format="percent" precision={1} tier={2} />
              <Metric label="Max drawdown" value={metrics.max_drawdown_pct} format="percent" precision={1} tier={2} />
              <Metric label="Trades" value={metrics.total_trades} format="integer" tier={2} />
            </div>
          ) : (
            <Alert severity="info" title="The backtest reported no figures">
              The run finished without metrics. Open the strategy to run it over another window.
            </Alert>
          )}
          <p className="text-body text-content-secondary">
            Past results do not predict future returns. Next, paper trade it: it runs on live
            prices with simulated money, and nothing reaches an exchange.
          </p>
          <div className="flex flex-wrap gap-2">
            <CommandButton intent="primary" onClick={() => onOpenStrategy(created.id)}>
              Open strategy and paper trade
            </CommandButton>
            <CommandButton intent="secondary" onClick={reset}>
              Start another
            </CommandButton>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {refusal ? <UpgradePrompt refusal={refusal} variant="banner" /> : null}
          {error ? (
            <Alert severity="error" title="Could not create the strategy">
              {error}
            </Alert>
          ) : null}
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-3" aria-label="Strategy templates">
            {templates.map((template) => {
              const active = template.id === selectedId;
              return (
                <li key={template.id}>
                  <button
                    type="button"
                    onClick={() => choose(template)}
                    aria-pressed={active}
                    data-testid={`template-${template.id}`}
                    className={`flex h-full w-full flex-col gap-1 rounded-lg border p-3 text-left ${
                      active ? "border-brand bg-surface-raised" : "border-line-default bg-surface-panel"
                    }`}
                  >
                    <span className="text-body font-semibold text-content-primary">{template.name}</span>
                    <span className="text-small text-content-secondary">
                      {STYLE_LABEL[template.style] ?? template.style} · {template.difficulty}
                    </span>
                    <span className="text-body text-content-secondary">{template.summary}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          {selected ? (
            <div className="flex flex-col gap-3 rounded-lg border border-line-default bg-surface-panel p-3">
              <p className="text-body text-content-secondary">{selected.how_it_works}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  id="template-symbol"
                  label="Market"
                  hint="Spot pair, e.g. BTC/USDT"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                />
                <Field
                  id="template-timeframe"
                  label="Timeframe"
                  options={(selected.timeframes ?? []).map((tf) => ({ value: tf, label: tf }))}
                  value={timeframe}
                  onChange={(e) => setTimeframe(e.target.value)}
                />
              </div>
              <p className="text-small text-content-secondary">
                Risk per trade: {Math.round((selected.risk?.position_size_pct ?? 0) * 100)}% of equity,
                stop loss {Math.round((selected.risk?.stop_loss_pct ?? 0) * 1000) / 10}%, take profit{" "}
                {Math.round((selected.risk?.take_profit_pct ?? 0) * 1000) / 10}%. You can change any of it
                in the builder afterwards.
              </p>
              <CommandButton
                intent="primary"
                onClick={start}
                disabled={!symbol.trim()}
                disabledReason="Enter a market first."
                loading={phase !== PHASE.PICK}
                loadingLabel={phase === PHASE.BACKTESTING ? "Backtesting the saved strategy" : "Creating the strategy"}
                className="justify-center"
              >
                Create and backtest
              </CommandButton>
            </div>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

export default TemplateQuickStart;

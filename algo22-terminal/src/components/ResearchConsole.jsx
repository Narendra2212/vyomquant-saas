/**
 * Research Console — parameter search, walk-forward, Monte Carlo and sensitivity for ONE
 * strategy's stored version.
 *
 * OPT-04. The previous console could not have worked against this API:
 *  - it posted `execution_graph: strat.blueprint`, a key the strategy route does not return,
 *    so every run was a 422;
 *  - its parameters (`rsi_window`, `macd_fast`, …) were hardcoded names tied to no block, so
 *    a working backend would have varied nothing;
 *  - it waited on one synchronous request, which the load balancer cuts at 60 s;
 *  - a failed run only reached `console.error`, so the button simply stopped spinning.
 *
 * Now the searchable parameters come from `GET .../optimize/parameters` (this strategy's
 * own blocks and risk), the run starts with `POST .../optimize/start` and is polled, every
 * refusal is shown with the server's reason, and the latest stored report loads on open.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import { Activity, AlertTriangle, CheckCircle, Play } from "lucide-react";
import { PanelTitle } from "./common/primitives";
import { token } from "../design/tokens";
import { alpha } from "../design/alpha";
import { errorLine } from "../design/errorLine";
import { Button } from "./ui/Button";
import { Card } from "./ui/Card";
import { Field } from "./ds/Field";
import { get, post } from "../api";

const POLL_MS = 3000;
/** A job that has not advanced in this long is treated as lost (a deploy restarts workers). */
const STALE_MS = 15 * 60 * 1000;
const JOB_STORAGE_PREFIX = "vq_optimize_job:";

const RESULT_TABS = [
  ["optimization", "Optimization"],
  ["walk_forward", "Walk forward"],
  ["monte_carlo", "Monte Carlo"],
  ["sensitivity", "Sensitivity"],
  ["score", "Score"],
];

/** The server's own reason when it gave one, else the authored copy. */
export function researchErrorText(err) {
  const data = err?.data ?? err?.response?.data;
  const message = data?.message || data?.detail?.message;
  if (typeof message === "string" && message.trim()) return message;
  return errorLine(err, "strategies");
}

function isoDay(date) {
  return date.toISOString().slice(0, 10);
}

/** Default window: the 90 days ending yesterday. */
function defaultDates() {
  const end = new Date(Date.now() - 24 * 3600 * 1000);
  const start = new Date(end.getTime() - 90 * 24 * 3600 * 1000);
  return { start_date: isoDay(start), end_date: isoDay(end) };
}

/** Candidate values for one selected parameter, mirroring the server's rounding. */
export function candidateValues(param, sel) {
  const min = Number(sel.min);
  const max = Number(sel.max);
  const points = Math.max(1, Math.floor(Number(sel.points)));
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return [];
  const raw = points === 1 ? [min] : Array.from({ length: points }, (_, i) => min + ((max - min) * i) / (points - 1));
  if (param.kind === "integer") return Array.from(new Set(raw.map((v) => Math.round(v))));
  return raw.map((v) => Number(v.toPrecision(10)));
}

/** A sensible starting range around the current value, inside the declared bounds. */
export function defaultSelection(param) {
  const v = Number(param.value);
  const clamp = (x) => {
    let out = x;
    if (param.min != null) out = Math.max(out, Number(param.min));
    if (param.max != null) out = Math.min(out, Number(param.max));
    return out;
  };
  let min = Number.isFinite(v) ? clamp(v * 0.5) : clamp(Number(param.min ?? 0));
  let max = Number.isFinite(v) ? clamp(v * 1.5) : clamp(Number(param.max ?? 1));
  if (param.kind === "integer") {
    min = Math.round(min);
    max = Math.round(max);
  }
  if (min === max && Number.isFinite(v) && v === 0) max = clamp(1);
  return { enabled: false, min: String(min), max: String(max), points: "3" };
}

/** Walk-forward windows that fit the chosen span (training ≥ 30 days, test ≥ 7). */
export function walkForwardWindows(startDate, endDate) {
  const span = Math.round((new Date(endDate) - new Date(startDate)) / (24 * 3600 * 1000));
  if (!Number.isFinite(span) || span <= 0) return null;
  const training = Math.max(30, Math.floor(span * 0.5));
  const test = Math.max(7, Math.floor(span * 0.15));
  if (training + test > span) return null;
  return { training_window_days: training, test_window_days: test, validation_window_days: test };
}

function fmt(value, digits = 2, suffix = "") {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n)) return "—";
  return `${n.toFixed(digits)}${suffix}`;
}

const tooltipStyle = () => ({ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 8 });

function Figure({ label, value, tone }) {
  return (
    <div style={{ background: token.surface.inset, padding: 12, borderRadius: 8 }}>
      <div style={{ fontSize: token.text.micro, color: token.content.muted, textTransform: "uppercase", marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: token.text.section, fontWeight: 700, color: tone || token.content.primary }}>{value}</div>
    </div>
  );
}

function Notice({ tone = "warning", children }) {
  const fg = tone === "error" ? token.status.loss.fg : token.status.warning.fg;
  return (
    <div role={tone === "error" ? "alert" : "status"} style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: 12, borderRadius: 8, border: `1px solid ${fg}`, background: alpha(fg, 13), color: token.content.primary, fontSize: token.text.body }}>
      <AlertTriangle size={16} style={{ color: fg, flexShrink: 0, marginTop: 2 }} />
      <div>{children}</div>
    </div>
  );
}

const ResearchConsole = ({ strategyId }) => {
  const [params, setParams] = useState(null);
  const [paramsError, setParamsError] = useState(null);
  const [selection, setSelection] = useState({});
  const [method, setMethod] = useState("grid_search");
  const [randomTrials, setRandomTrials] = useState("20");
  const [dates, setDates] = useState(defaultDates);
  const [flags, setFlags] = useState({ run_walk_forward: true, run_monte_carlo: true, run_sensitivity: false, run_benchmark: true });
  const [nMonteCarlo, setNMonteCarlo] = useState("500");
  const [capital, setCapital] = useState("10000");

  const [job, setJob] = useState(null);
  const [runError, setRunError] = useState(null);
  const [report, setReport] = useState(null);
  const [reportMeta, setReportMeta] = useState(null);
  const [activeTab, setActiveTab] = useState("optimization");
  const pollRef = useRef(null);

  const storageKey = `${JOB_STORAGE_PREFIX}${strategyId}`;

  // ── Load: searchable parameters, and the latest stored report ──────────
  useEffect(() => {
    let cancelled = false;
    setParams(null);
    setParamsError(null);
    get(`/api/strategies/${strategyId}/optimize/parameters`)
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data?.parameters) ? data.parameters : [];
        setParams({ ...data, parameters: list });
        const initial = {};
        list.forEach((p, i) => {
          initial[p.key] = { ...defaultSelection(p), enabled: i === 0 && !p.key.startsWith("risk.") };
        });
        setSelection(initial);
      })
      .catch((err) => !cancelled && setParamsError(researchErrorText(err)));
    get(`/api/strategies/${strategyId}/research`, { cache: false })
      .then((data) => {
        if (cancelled) return;
        const latest = Array.isArray(data?.research_reports) ? data.research_reports[0] : null;
        if (latest) {
          setReport(latest);
          setReportMeta({ created_at: latest.created_at, stored: true });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [strategyId]);

  // ── Polling ────────────────────────────────────────────────────────────
  const stopPolling = useCallback(() => {
    if (pollRef.current) clearTimeout(pollRef.current);
    pollRef.current = null;
  }, []);

  const poll = useCallback(
    async (jobId) => {
      try {
        const state = await get(`/api/strategies/${strategyId}/optimize/jobs/${jobId}`, { cache: false });
        if (state?.status === "completed") {
          const rep = state.result?.research_report;
          setReport(rep || null);
          setReportMeta({ created_at: state.finished_at, stored: false });
          setJob(null);
          try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
          return;
        }
        if (state?.status === "failed") {
          setRunError(state.error || "The optimisation failed.");
          setJob(null);
          try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
          return;
        }
        const updated = Date.parse(state?.updated_at || "");
        if (Number.isFinite(updated) && Date.now() - updated > STALE_MS) {
          setRunError("This run stopped reporting progress (the server may have restarted). Start it again.");
          setJob(null);
          try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
          return;
        }
        setJob((prev) => ({ ...(prev || {}), ...state, job_id: jobId }));
      } catch (err) {
        if (err?.status === 404) {
          setRunError("This run is no longer available (it may have expired). Start it again.");
          setJob(null);
          try { sessionStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
          return;
        }
        // A transient read failure: keep polling.
      }
      pollRef.current = setTimeout(() => poll(jobId), POLL_MS);
    },
    [strategyId, storageKey],
  );

  // Resume a run started before the tab was left.
  useEffect(() => {
    let saved = null;
    try { saved = sessionStorage.getItem(storageKey); } catch { /* storage unavailable */ }
    if (saved) {
      setJob({ job_id: saved, status: "running" });
      poll(saved);
    }
    return stopPolling;
  }, [storageKey, poll, stopPolling]);

  // ── The request ────────────────────────────────────────────────────────
  const paramList = params?.parameters || [];
  const chosen = paramList.filter((p) => selection[p.key]?.enabled);
  const valuesByKey = useMemo(() => {
    const out = {};
    chosen.forEach((p) => {
      out[p.key] = candidateValues(p, selection[p.key]);
    });
    return out;
  }, [chosen, selection]);
  const gridSize = chosen.reduce((n, p) => n * Math.max(valuesByKey[p.key]?.length || 0, 0), chosen.length ? 1 : 0);
  const trials = method === "grid_search" ? gridSize : Math.max(1, Math.floor(Number(randomTrials) || 0));
  const wf = walkForwardWindows(dates.start_date, dates.end_date);

  const problems = [];
  if (!chosen.length) problems.push("Choose at least one parameter to search.");
  chosen.forEach((p) => {
    const vals = valuesByKey[p.key] || [];
    if (!vals.length) problems.push(`${p.label}: enter a valid min and max (min ≤ max).`);
    const lo = p.min != null ? Number(p.min) : null;
    const hi = p.max != null ? Number(p.max) : null;
    if (vals.some((v) => (lo != null && v < lo) || (hi != null && v > hi))) {
      problems.push(`${p.label}: values must stay within ${p.min ?? "−∞"} – ${p.max ?? "∞"}.`);
    }
    if (vals.length > (params?.max_points_per_parameter || 50)) problems.push(`${p.label}: too many points.`);
  });
  if (!(dates.start_date < dates.end_date)) problems.push("The start date must be before the end date.");

  const startRun = async () => {
    setRunError(null);
    if (problems.length) return;
    const parameters = {};
    chosen.forEach((p) => {
      parameters[p.key] = { values: valuesByKey[p.key] };
    });
    const body = {
      optimization_method: method,
      validation_method: "time_series_cv",
      parameters,
      n_iterations: trials,
      n_trials: Math.min(Math.max(trials, 1), 100),
      start_date: dates.start_date,
      end_date: dates.end_date,
      initial_capital: Number(capital) || 10000,
      run_walk_forward: Boolean(flags.run_walk_forward && wf),
      run_monte_carlo: flags.run_monte_carlo,
      n_monte_carlo: Math.min(Math.max(Math.floor(Number(nMonteCarlo) || 100), 10), 1000),
      run_sensitivity: flags.run_sensitivity,
      run_benchmark: flags.run_benchmark,
      ...(wf || {}),
    };
    try {
      const started = await post(`/api/strategies/${strategyId}/optimize/start`, body);
      if (!started?.job_id) throw new Error("The server did not return a run id.");
      try { sessionStorage.setItem(storageKey, started.job_id); } catch { /* storage unavailable */ }
      setJob({ ...started, backtests_run: 0, started_at: new Date().toISOString() });
      setActiveTab("optimization");
      poll(started.job_id);
    } catch (err) {
      setRunError(researchErrorText(err));
    }
  };

  const labelFor = (key) => paramList.find((p) => p.key === key)?.label || key;

  // ── Renderers ──────────────────────────────────────────────────────────
  const setSel = (key, patch) => setSelection((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));

  const renderSetup = () => (
    <Card className="p-5">
      <PanelTitle title="Search setup" sub={params ? `${params.symbol || ""} ${params.timeframe || ""} · version ${params.version || "current"}` : "Loading the strategy's parameters…"} />
      {paramsError && <div style={{ marginTop: 12 }}><Notice tone="error">{paramsError}</Notice></div>}
      {params && !paramList.length && (
        <div style={{ marginTop: 12 }}><Notice>This strategy has no numeric parameters to search.</Notice></div>
      )}
      {paramList.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}>
          {paramList.map((p) => {
            const sel = selection[p.key] || defaultSelection(p);
            const vals = valuesByKey[p.key];
            return (
              <div key={p.key} style={{ display: "grid", gridTemplateColumns: "minmax(180px, 1.4fr) repeat(3, minmax(90px, 1fr))", gap: 8, alignItems: "end", padding: 8, borderRadius: 8, background: sel.enabled ? token.surface.inset : "transparent" }}>
                <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: token.text.body, color: token.content.primary, cursor: "pointer" }}>
                  <input type="checkbox" checked={Boolean(sel.enabled)} onChange={(e) => setSel(p.key, { enabled: e.target.checked })} />
                  <span>
                    {p.label}
                    <span style={{ display: "block", fontSize: token.text.micro, color: token.content.muted }}>
                      now {fmt(p.value, p.kind === "integer" ? 0 : 4)}
                      {sel.enabled && vals?.length ? ` · tries ${vals.slice(0, 6).join(", ")}${vals.length > 6 ? "…" : ""}` : ""}
                    </span>
                  </span>
                </label>
                {sel.enabled ? (
                  <>
                    <Field label="Min" type="number" value={sel.min} onChange={(e) => setSel(p.key, { min: e.target.value })} />
                    <Field label="Max" type="number" value={sel.max} onChange={(e) => setSel(p.key, { max: e.target.value })} />
                    <Field label="Points" type="number" value={sel.points} onChange={(e) => setSel(p.key, { points: e.target.value })} />
                  </>
                ) : <div style={{ gridColumn: "span 3" }} />}
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, marginTop: 16 }}>
        <Field label="Method" value={method} onChange={(e) => setMethod(e.target.value)}
          options={[{ value: "grid_search", label: "Grid (every combination)" }, { value: "random_search", label: "Random sample" }]} />
        {method === "random_search" && (
          <Field label="Random trials" type="number" value={randomTrials} onChange={(e) => setRandomTrials(e.target.value)} />
        )}
        <Field label="Start date" type="date" value={dates.start_date} onChange={(e) => setDates((d) => ({ ...d, start_date: e.target.value }))} />
        <Field label="End date" type="date" value={dates.end_date} onChange={(e) => setDates((d) => ({ ...d, end_date: e.target.value }))} />
        <Field label="Starting capital" type="number" unit="USD" value={capital} onChange={(e) => setCapital(e.target.value)} />
        <Field label="Monte Carlo resamples" type="number" value={nMonteCarlo} onChange={(e) => setNMonteCarlo(e.target.value)} />
      </div>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginTop: 12, fontSize: token.text.body, color: token.content.primary }}>
        {[
          ["run_walk_forward", "Walk-forward"],
          ["run_monte_carlo", "Monte Carlo"],
          ["run_sensitivity", "Sensitivity"],
          ["run_benchmark", "Buy & hold benchmark"],
        ].map(([key, label]) => (
          <label key={key} style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
            <input type="checkbox" checked={flags[key]} onChange={(e) => setFlags((f) => ({ ...f, [key]: e.target.checked }))} />
            {label}
          </label>
        ))}
      </div>
      {flags.run_walk_forward && !wf && (
        <div style={{ marginTop: 8, fontSize: token.text.body, color: token.content.muted }}>
          Walk-forward needs at least 37 days (30 training + 7 test); it will be skipped for this range.
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 16, flexWrap: "wrap" }}>
        <div style={{ fontSize: token.text.body, color: token.content.secondary }}>
          {chosen.length ? `${trials} trial${trials === 1 ? "" : "s"}` : "No parameters chosen"}
          {wf && flags.run_walk_forward ? ` · walk-forward ${wf.training_window_days}d train / ${wf.test_window_days}d test` : ""}
          {" · uses 1 optimisation from your monthly allowance"}
        </div>
        <Button variant="primary" size="sm" Icon={Play} onClick={startRun} disabled={Boolean(job) || problems.length > 0 || !params}>
          {job ? "Running…" : "Run optimisation"}
        </Button>
      </div>
      {problems.length > 0 && chosen.length > 0 && (
        <ul style={{ marginTop: 8, paddingLeft: 18, fontSize: token.text.body, color: token.status.warning.fg }}>
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}
    </Card>
  );

  const renderProgress = () => {
    if (!job) return null;
    const done = Number(job.backtests_run || 0);
    const total = Number(job.estimated_backtests || 0);
    const pct = total ? Math.min(100, Math.round((done / total) * 100)) : null;
    return (
      <Card className="p-4">
        <div role="status" aria-live="polite" style={{ fontSize: token.text.body, color: token.content.primary }}>
          Running · {done}{total ? ` of ~${total}` : ""} backtests{pct !== null ? ` (${pct}%)` : ""}. You can leave this tab; the run continues.
        </div>
        {pct !== null && (
          <div style={{ marginTop: 8, height: 6, borderRadius: 3, background: token.surface.inset }}>
            <div style={{ width: `${pct}%`, height: 6, borderRadius: 3, background: token.brand.base }} />
          </div>
        )}
      </Card>
    );
  };

  const trialsSorted = useMemo(() => {
    const list = Array.isArray(report?.optimization_results) ? [...report.optimization_results] : [];
    const score = (r) => {
      const s = Number(r?.metrics?.sharpe_ratio);
      return Number.isFinite(s) ? s : -Infinity;
    };
    return list.sort((a, b) => score(b) - score(a));
  }, [report]);

  const renderOptimization = () => (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Card className="p-5">
        <PanelTitle title="Best parameters" sub="Highest Sharpe ratio in this search" />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginTop: 12 }}>
          {Object.entries(report.best_parameters || {}).map(([key, value]) => (
            <Figure key={key} label={labelFor(key)} value={typeof value === "number" ? String(Number(value.toPrecision(8))) : String(value)} />
          ))}
        </div>
      </Card>
      <Card className="p-5">
        <PanelTitle title="Trials" sub={`${trialsSorted.length} completed, best first`} />
        <div style={{ overflowX: "auto", marginTop: 12 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: token.text.body }}>
            <thead>
              <tr style={{ color: token.content.muted, textAlign: "left" }}>
                <th style={{ padding: 6 }}>Parameters</th>
                <th style={{ padding: 6, textAlign: "right" }}>Sharpe</th>
                <th style={{ padding: 6, textAlign: "right" }}>Return</th>
                <th style={{ padding: 6, textAlign: "right" }}>Max DD</th>
                <th style={{ padding: 6, textAlign: "right" }}>Trades</th>
              </tr>
            </thead>
            <tbody>
              {trialsSorted.map((r) => (
                <tr key={r.trial_id} style={{ borderTop: `1px solid ${token.line.default}`, color: token.content.primary }}>
                  <td style={{ padding: 6 }}>{Object.entries(r.parameters || {}).map(([k, v]) => `${labelFor(k)} = ${typeof v === "number" ? Number(v.toPrecision(6)) : v}`).join(" · ")}</td>
                  <td style={{ padding: 6, textAlign: "right" }}>{fmt(r.metrics?.sharpe_ratio)}</td>
                  <td style={{ padding: 6, textAlign: "right" }}>{fmt(r.metrics?.total_return_pct, 2, "%")}</td>
                  <td style={{ padding: 6, textAlign: "right" }}>{fmt(r.metrics?.max_drawdown_pct, 2, "%")}</td>
                  <td style={{ padding: 6, textAlign: "right" }}>{fmt(r.metrics?.total_trades, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );

  const renderWalkForward = () => {
    const rows = report.walk_forward_results || [];
    if (!rows.length) return <Notice>Walk-forward was not run for this report.</Notice>;
    return (
      <Card className="p-5">
        <PanelTitle title="Walk-forward" sub="Each window re-fits on its training period, then is tested unchanged on the next" />
        <div style={{ height: 300, marginTop: 12 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows.map((r) => ({ iteration: r.iteration, train: Number(r.train_metrics?.total_return_pct) || 0, test: Number(r.test_metrics?.total_return_pct) || 0 }))}>
              <CartesianGrid strokeDasharray="3 3" stroke={token.line.default} />
              <XAxis dataKey="iteration" stroke={token.content.muted} />
              <YAxis stroke={token.content.muted} unit="%" />
              <Tooltip contentStyle={tooltipStyle()} />
              <Legend />
              <Bar dataKey="train" fill={token.brand.base} name="Training return %" />
              <Bar dataKey="test" fill={token.status.profit.fg} name="Test return %" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>
    );
  };

  const renderMonteCarlo = () => {
    const mc = (report.monte_carlo_results || [])[0];
    if (!mc) return <Notice>Monte Carlo was not run for this report.</Notice>;
    if (!mc.n_simulations) {
      return <Notice>No Monte Carlo distribution: {mc.scenario_params?.reason || "the best trial had too few closed trades to resample."}</Notice>;
    }
    const ret = mc.confidence_intervals?.total_return_pct || [];
    const dd = mc.confidence_intervals?.max_drawdown_pct || [];
    return (
      <Card className="p-5">
        <PanelTitle
          title="Monte Carlo (trade bootstrap)"
          sub={`${mc.n_simulations} resamples of the best trial's ${mc.scenario_params?.n_trades ?? "?"} closed trades · seed ${mc.scenario_params?.seed ?? "—"}`}
        />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginTop: 12 }}>
          <Figure label="Mean return" value={fmt(mc.metrics?.total_return_pct, 2, "%")} />
          <Figure label="5th pct return" value={fmt(ret[0], 2, "%")} tone={token.status.warning.fg} />
          <Figure label="95th pct return" value={fmt(ret[1], 2, "%")} tone={token.status.profit.fg} />
          <Figure label="Chance of a loss" value={fmt(mc.metrics?.probability_of_loss_pct, 1, "%")} />
          <Figure label="Mean max drawdown" value={fmt(mc.metrics?.max_drawdown_pct, 2, "%")} />
          <Figure label="95th pct drawdown" value={fmt(dd[1], 2, "%")} tone={token.status.loss.fg} />
        </div>
        <div style={{ marginTop: 12, fontSize: token.text.body, color: token.content.muted }}>
          The band shows how much the result depends on which trades happened and in what order. It does not model market conditions the backtest never saw.
        </div>
      </Card>
    );
  };

  const renderSensitivity = () => {
    const rows = report.sensitivity_results || [];
    if (!rows.length) return <Notice>Sensitivity was not run for this report.</Notice>;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {rows.map((result) => (
          <Card key={result.parameter_name} className="p-5">
            <PanelTitle title={labelFor(result.parameter_name)} sub="Other parameters held at their best values" />
            <div style={{ height: 250, marginTop: 12 }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={(result.parameter_values || []).map((val, i) => ({
                  value: Number(Number(val).toPrecision(6)),
                  sharpe: result.metrics_surface?.sharpe_ratio?.[i] ?? null,
                  return: result.metrics_surface?.total_return_pct?.[i] ?? null,
                }))}>
                  <CartesianGrid strokeDasharray="3 3" stroke={token.line.default} />
                  <XAxis dataKey="value" stroke={token.content.muted} />
                  <YAxis stroke={token.content.muted} />
                  <Tooltip contentStyle={tooltipStyle()} />
                  <Legend />
                  <Line type="monotone" dataKey="sharpe" stroke={token.brand.base} strokeWidth={2} name="Sharpe" />
                  <Line type="monotone" dataKey="return" stroke={token.status.profit.fg} strokeWidth={2} name="Return %" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Card>
        ))}
      </div>
    );
  };

  const renderScore = () => {
    const score = report.strategy_score || {};
    const approved = Boolean(report.deployment_approved);
    return (
      <Card className="p-5">
        <PanelTitle title="Quality score" sub={`Overall ${fmt((Number(report.overall_quality_score) || 0) * 100, 0, "%")}`} />
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 12, marginTop: 12 }}>
          {Object.entries(score).map(([key, value]) => (
            <Figure key={key} label={key.replace(/_/g, " ")} value={fmt((Number(value) || 0) * 100, 0)} />
          ))}
        </div>
        {Array.isArray(report.warnings) && report.warnings.length > 0 && (
          <div style={{ marginTop: 16 }}>
            <Notice>
              <strong>Warnings</strong>
              <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{report.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </Notice>
          </div>
        )}
        <div style={{ marginTop: 16, display: "flex", gap: 8, alignItems: "center", fontSize: token.text.body, color: approved ? token.status.profit.fg : token.status.loss.fg }}>
          {approved ? <CheckCircle size={18} /> : <AlertTriangle size={18} />}
          <span>{approved ? "Passes the research gate" : "Does not pass the research gate"} — {report.deployment_gate_reason || "quality score ≥ 60% and no warnings"}</span>
        </div>
      </Card>
    );
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Activity size={24} style={{ color: token.brand.base }} />
        <span style={{ fontSize: token.text.section, fontWeight: 700, color: token.content.primary }}>Research</span>
      </div>

      {renderSetup()}
      {renderProgress()}
      {runError && <Notice tone="error">{runError}</Notice>}

      {report && (
        <>
          <div style={{ fontSize: token.text.body, color: token.content.muted }}>
            {reportMeta?.stored ? "Latest saved report" : "This run's report"}
            {reportMeta?.created_at ? ` · ${new Date(reportMeta.created_at).toLocaleString()}` : ""}
          </div>
          <div role="tablist" style={{ display: "flex", gap: 4, flexWrap: "wrap", borderBottom: `1px solid ${token.line.default}`, paddingBottom: 12 }}>
            {RESULT_TABS.map(([id, label]) => (
              <button
                key={id}
                role="tab"
                aria-selected={activeTab === id}
                onClick={() => setActiveTab(id)}
                style={{
                  padding: "8px 16px",
                  background: activeTab === id ? token.surface.inset : "transparent",
                  border: activeTab === id ? `1px solid ${token.line.default}` : "1px solid transparent",
                  borderRadius: 6,
                  fontSize: token.text.title,
                  fontWeight: 600,
                  color: activeTab === id ? token.content.primary : token.content.muted,
                  cursor: "pointer",
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {activeTab === "optimization" && renderOptimization()}
          {activeTab === "walk_forward" && renderWalkForward()}
          {activeTab === "monte_carlo" && renderMonteCarlo()}
          {activeTab === "sensitivity" && renderSensitivity()}
          {activeTab === "score" && renderScore()}
        </>
      )}

      {!report && !job && (
        <div style={{ textAlign: "center", padding: 24, color: token.content.muted, fontSize: token.text.title }}>
          No research report yet. Choose parameters above and run an optimisation.
        </div>
      )}
    </div>
  );
};

export default ResearchConsole;

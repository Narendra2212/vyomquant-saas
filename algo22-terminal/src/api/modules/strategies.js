/**
 * Strategies API Module
 * 
 * Endpoints: /api/strategies/*
 */
import { get, post, put, del } from '../../apiClient';

/** Five minutes: long enough for a large synchronous backtest, short enough to still fail. */
export const BACKTEST_EXECUTE_TIMEOUT_MS = 300000;
/**
 * BT-504-01: an error shaped like the API client's (`status`, `data.detail`), so the page's
 * `runFailureMessage` reads a failed or timed-out run the same way it reads a refusal.
 */
const backtestRunError = (message, status, detail) => {
  const err = new Error(message);
  err.status = status;
  err.data = { detail };
  return err;
};
/** BT-504-01: how often a started backtest's result is polled. */
export const BACKTEST_POLL_INTERVAL_MS = 2000;

/**
 * @typedef {Object} StrategyNode
 * @property {string} id
 * @property {string} type
 * @property {string} label
 * @property {Object} [params]
 */

/**
 * @typedef {Object} BacktestPayload
 * @property {string[]} strategies - Strategy names (e.g., ["rsi", "macd"])
 * @property {string[]} symbols - Trading pairs (e.g., ["BTCUSDT"])
 * @property {string} timeframe
 * @property {number} initial_capital
 * @property {number} trade_size_pct - Decimal (0.1 = 10%)
 * @property {number} stop_loss_pct - Decimal (0.02 = 2%)
 * @property {number} take_profit_pct - Decimal (0.04 = 4%)
 * @property {number} ml_threshold
 * @property {Object} [params] - Extra params including DAG config
 */

/**
 * @typedef {Object} BacktestResult
 * @property {number} total_return_pct
 * @property {number} final_equity
 * @property {number} total_trades
 * @property {number} win_rate_pct
 * @property {number} total_pnl
 * @property {number} max_drawdown_pct
 * @property {number} profit_factor
 * @property {number} sharpe_ratio
 * @property {number} sortino_ratio
 * @property {number} calmar_ratio
 * @property {Array} equity
 */

/**
 * @typedef {Object} DeployResponse
 * @property {string} status
 * @property {string} message
 */

/**
 * @typedef {Object} BacktestExecuteBody
 * @property {string} [version_id] - Immutable version to execute; omitted means "current".
 * @property {string} start_date - ISO date.
 * @property {string} end_date - ISO date.
 * @property {number} initial_capital
 * @property {number} [commission]
 * @property {number} [slippage]
 * @property {number} [spread]
 * @property {number} [risk_per_trade]
 * @property {number} [max_drawdown]
 * @property {number} [daily_loss_limit]
 */

/**
 * @typedef {Object} BacktestExecuteResponse
 * @property {string} backtest_id - The persisted `strategy_backtests` row.
 * @property {string} status
 * @property {Object} results - Metrics, `charts`, and `trades`, as computed for this run.
 * @property {string} strategy_id
 * @property {string} version_id
 * @property {string} version
 * @property {Object} configuration - The configuration the engine actually applied.
 * @property {string[]} ignored_fields
 */

/**
 * An equity point's value, or `null` when the wire did not carry one.
 *
 * **Not `0`.** vyomquant-ui-redesign task 23.2: this read was `Number(value.equity ?? 0)`,
 * which turned an omitted equity into a genuine-looking zero — a point that reads as the
 * account crashing to nothing, and one no downstream consumer could tell from a real zero.
 * It is the shape `lib/drawdownSeries.js` is built to carry: an unreadable point derives
 * `drawdown: null`, which draws as a GAP in both tier-2 curves instead of a spike to the
 * full depth of the peak. The coercion that mattered is kept — the wire's numbers may
 * arrive as decimal strings — and everything that is not a finite number is `null`.
 *
 * `0` itself still passes through as `0`: a simulated account that really did reach zero is
 * a reading, and Requirement 14.5 is about fabricated values, not measured ones.
 *
 * @param {unknown} raw
 * @returns {number|null}
 */
const equityPointValue = (raw) => {
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
};

/**
 * The equity series the UI charts, read off an execute response.
 *
 * `BacktestRuntime` publishes the curve under `results.charts.equity_curve`, whose
 * `values` are either `{timestamp, equity}` records or bare numbers paired positionally
 * with `timestamps`. Both forms are read; neither is invented. An absent curve yields an
 * empty series rather than a fabricated one (Requirement 8.4, 9.4), and a point whose
 * equity is absent yields `null` rather than `0` — see {@link equityPointValue}.
 *
 * The point is KEPT rather than dropped, so the series stays the same length as the curve
 * the engine published and the two tier-2 charts stay aligned point for point.
 *
 * @param {Object} [metrics] - The `results` object of a {@link BacktestExecuteResponse}.
 * @returns {Array<{timestamp: (string|number), equity: (number|null)}>}
 */
export const equitySeriesFromBacktestResults = (metrics) => {
  const curve = metrics?.charts?.equity_curve;
  const values = Array.isArray(curve?.values) ? curve.values : [];
  const timestamps = Array.isArray(curve?.timestamps) ? curve.timestamps : [];

  return values.map((value, index) => {
    if (value !== null && typeof value === 'object') {
      return {
        timestamp: value.timestamp ?? timestamps[index] ?? index,
        equity: equityPointValue(value.equity),
      };
    }
    return { timestamp: timestamps[index] ?? index, equity: equityPointValue(value) };
  });
};

/**
 * Adapt one execute response to the shape the Backtester already renders.
 *
 * The extended endpoint answers `{backtest_id, status, results, version, ...}` in a single
 * synchronous response, while the page reads its metrics off one flat object (and the
 * legacy job-queue path used to hand it exactly that). This is the only translation
 * between the two: the metric keys are the engine's own — nothing is renamed, defaulted,
 * or computed here — plus the charted `equity` series and the run's provenance
 * (`backtest_id`, `version`, the applied `configuration`), so the page can state what
 * produced the numbers.
 *
 * @param {BacktestExecuteResponse} [response]
 * @returns {Object|null} `null` when there is nothing to render.
 */
export const mapBacktestExecutionToUI = (response) => {
  if (!response || typeof response !== 'object') return null;
  const metrics = response.results && typeof response.results === 'object' ? response.results : {};

  return {
    ...metrics,
    equity: equitySeriesFromBacktestResults(metrics),
    backtest_id: response.backtest_id ?? null,
    run_status: response.status ?? null,
    strategy_id: response.strategy_id ?? null,
    version_id: response.version_id ?? null,
    version: response.version ?? null,
    configuration: response.configuration ?? null,
    ignored_fields: Array.isArray(response.ignored_fields) ? response.ignored_fields : [],
    // The dates the simulation really covered (BT-05); null when the server did not report them.
    data_coverage: response.data_coverage && typeof response.data_coverage === 'object' ? response.data_coverage : null,
  };
};

/**
 * One row of `GET /api/strategies`.
 *
 * `routers/strategies._LIST_COLUMNS` narrowed to the columns the table actually has, plus the
 * lifted `_dag_*` keys, the archival pair, and BC-3's / BC-4's two timestamps. Documented
 * because `design.md §7.2` names four fields that are NOT here — `current_version` (spelled
 * `version`), `exchange_status` (spelled `deployed_exchange`), `most_recent_deployment`, and
 * `pnl`/`win_rate`/`max_dd`/`health` (on no strategy projection at all) — and a page pointed
 * at one of those renders `undefined` or, as `Strategies.jsx` did with
 * `row.health ?? "healthy"`, a cheerful default for a field nothing reports.
 * `src/design/pageFields.js` records the verdict for each.
 *
 * @typedef {Object} StrategyListRow
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {string} symbol
 * @property {string} timeframe
 * @property {string} status
 * @property {boolean} is_active
 * @property {string} deployed_exchange
 * @property {string} version
 * @property {Object} buy_logic
 * @property {Array} tags
 * @property {string} created_at
 * @property {string} updated_at
 * @property {boolean} is_archived
 * @property {string|null} archived_at
 * @property {string|null} last_signal_at - BC-3. ISO instant of this strategy's most recent
 *   signal, off the strategy row's own column — the same key the dashboard strategy
 *   projection reads. ALWAYS PRESENT, and `null` in three cases a client cannot tell apart:
 *   the strategy has never signalled, or migration
 *   `backend_app/migrations/015_strategy_last_signal_at.sql` has not been applied by hand yet
 *   (the column then does not exist and `backend/strategy_last_signal.py` has nothing to
 *   write to; the backend logs a warning naming 015).
 * @property {string|null} last_execution_at - BC-4. `MAX(created_at)` over `execution_records`
 *   grouped by `strategy_id`, read once per page. ALWAYS PRESENT, and `null` when the strategy
 *   has never executed and also when that one grouped read failed — the router logs a warning
 *   and reports `null` for every row rather than a guessed timestamp.
 */

export const strategiesApi = {
  /**
   * Get all strategies
   *
   * `GET /api/strategies` → `{strategies: StrategyListRow[], total, include_archived,
   * archived_total}`.
   *
   * @returns {Promise<any[]>}
   */
  list: () => get('/api/strategies'),

  /**
   * Get strategy by ID
   * @param {string} id
   * @returns {Promise<any>}
   */
  getById: (id) => get(`/api/strategies/${id}`),

  /**
   * Save a new strategy
   * @param {Object} payload - Strategy data
   * @returns {Promise<{strategy_id: string, status: string}>}
   */
  create: (payload) => post('/api/strategies', payload),

  /**
   * Update a strategy
   * @param {string} id
   * @param {Object} payload
   * @returns {Promise<any>}
   */
  update: (id, payload) => put(`/api/strategies/${id}`, payload),

  /**
   * Rename a strategy. Touches its display name and nothing else (task 16.2).
   *
   * `PUT /api/strategies/{id}/rename` (`strategies.rename_strategy`, added by task 5.3).
   * The page used to issue this same path and body through a raw `fetch` against a route
   * that did not exist anywhere in the backend, so every rename failed; the path was
   * right, the backend has caught up, and the call now travels the shared client like
   * every other strategy action (Requirement 2.6).
   *
   * The name is measured and stored **after** leading/trailing whitespace is removed:
   * 1-100 characters trimmed is accepted, anything else is a 422 carrying
   * `error: "STRATEGY_NAME_INVALID"` and a `reason` saying which bound was missed. An
   * archived strategy's identifier is a 409 `STRATEGY_ARCHIVED`, and one that is not the
   * caller's is a 404 — the same answer a non-existent id gets (Requirement 20.2).
   *
   * Only `strategies.name` is written, so every version, backtest, deployment and signal
   * record for that strategy is left as it was.
   *
   * @param {string} id
   * @param {string} name - Sent as submitted; the server trims it and stores the trimmed form.
   * @returns {Promise<any>} The updated strategy record.
   */
  rename: (id, name) => put(`/api/strategies/${encodeURIComponent(id)}/rename`, { name }),

  /**
   * Clone a strategy into a new one owned by the caller. Quota-gated server-side
   * (`check_strategy_quota`), so a refusal is a 403 with the plan's upgrade payload.
   * @param {string} id
   */
  clone: (id) => post(`/api/strategies/${encodeURIComponent(id)}/clone`, {}),

  /**
   * Delete a strategy
   * @param {string} id
   * @returns {Promise<{status: string, deleted: string}>}
   */
  delete: (id) => del(`/api/strategies/${id}`),

  /**
   * Deploy/start a strategy
   * @param {string} id
   * @param {Object} [body={}]
   * @param {Object} [options={}] - Optional config including idempotencyKey
   * @returns {Promise<DeployResponse>}
   */
  deploy: (id, body = {}, options = {}) => {
    const headers = {};
    if (options.idempotencyKey) {
      headers['Idempotency-Key'] = options.idempotencyKey;
    }
    return post(`/api/strategies/${id}/deploy`, body, { headers });
  },

  /**
   * Deploy one immutable version through the Deployment_Gate (task 16.1).
   *
   * `POST /api/strategies/{id}/versions/{version}/deploy`
   * (`strategy_operations.deploy_version`). This is the endpoint Requirement 11.5 names:
   * it runs `evaluate_binding`, the same gate the preflight below reports on, and it
   * records the Deployment_Binding — version, exchange account, risk configuration,
   * execution configuration and mode — as one row (Requirement 13.1). It replaces
   * {@link strategiesApi.deploy}, the legacy `POST /api/strategies/{id}/deploy` path,
   * which binds nothing and does not travel that gate.
   *
   * `body` is the server's `DeploymentBindingRequest`, which declares `extra="forbid"`:
   * a field outside `{mode, exchange_account_id, risk_config_id, execution_config,
   * gap_strategy}` is a 422 rather than a silently dropped setting. Build it with
   * `deployBindingBody()` from `src/lib/deployPreflight.js` so the deploy and the
   * preflight describe the same deployment.
   *
   * `environment` is the legacy column and rides the query string, because the request
   * model has no field for it; `mode` in the body is the constrained one.
   *
   * PATH NOTE — deliberately `/api/strategies/...`, not
   * `/api/strategy-operations/strategies/...`. The router is mounted at `prefix="/api"`
   * (`backend_app/main.py`) and `deploy_version` declares exactly one route,
   * `@router.post("/strategies/{strategy_id}/versions/{version}/deploy")`, with no
   * `strategy-operations` alias — unlike `preflight_deploy_version` below (whose
   * `_PREFLIGHT_PATHS` registers both spellings) and `execute_backtest` (two decorators).
   * So the prefixed spelling resolves to nothing. This is the **second** instance of that
   * trap in this file: see the same note on {@link strategiesApi.listBacktests}, where the
   * prefixed `/api/strategy-operations/backtests` 404'd on every load and the failure was
   * silent. Here it was worse than silent-but-symmetric: because the preflight *does*
   * answer on both spellings, the gate passed and the Deploy button enabled, and only the
   * POST 404'd.
   *
   * **No credential travels here.** An exchange account is named by id; its keys are
   * resolved inside the execution process (Requirement 12.5).
   *
   * @param {string} strategyId
   * @param {string} version - The version label, e.g. `"1.2"`.
   * @param {{mode?: string, exchange_account_id?: string, risk_config_id?: string,
   *   execution_config?: Object, gap_strategy?: string}} [body]
   * @param {{environment?: string}} [options]
   * @returns {Promise<any>} `{deployment, binding, success, message}`.
   */
  deployVersion: (strategyId, version, body = {}, options = {}) =>
    post(
      `/api/strategies/${encodeURIComponent(strategyId)}` +
        `/versions/${encodeURIComponent(version)}/deploy`,
      body,
      options.environment ? { params: { environment: options.environment } } : {},
    ),

  /**
   * Every mandatory deployment condition for one version, each with its own verdict
   * (task 8.2, consumed by tasks 16.1 and 18.1).
   *
   * `GET /api/strategy-operations/strategies/{id}/versions/{version}/deploy/preflight`
   * (`strategy_operations.preflight_deploy_version`) answers `{deployable, conditions:
   * [{name, status, detail?, code?, message?, reason?}]}`, where `status` is `passed`,
   * `failed` or `pending`. It is read-only and side-effect-free by contract — no
   * deployment row, no quota reservation, no exchange call — which is what makes it safe
   * to poll while the deploy modal is open (Requirements 13.4-13.6).
   *
   * `deployable: false` arrives as a **200**. Only a question the endpoint cannot answer
   * is a non-200: 404 for a version that is not the caller's (identical to the answer for
   * one that does not exist), 409 for an archived strategy, 422 for an
   * `execution_config` that is not an object.
   *
   * The query names the deployment being checked, so it must carry the same values the
   * deploy body will: `mode`, `exchange_account_id`, `risk_config_id`, `gap_strategy`,
   * `execution_config` and the legacy `environment`. `execution_config` is a JSON object
   * on the wire — encoded here, so callers hand over the same object they would deploy
   * with and only one place knows the transport form.
   *
   * The response cache is bypassed deliberately: Requirement 13.6 turns on this call
   * reporting a condition that has *just* started failing, which a 60-second cached body
   * could not do.
   *
   * @param {string} strategyId
   * @param {string} version
   * @param {{mode?: string, environment?: string, exchange_account_id?: string,
   *   risk_config_id?: string, gap_strategy?: string,
   *   execution_config?: Object}} [query]
   * @returns {Promise<{deployable: boolean, conditions: Array<Object>}>}
   */
  deployPreflight: (strategyId, version, query = {}) => {
    const params = {};
    for (const [key, value] of Object.entries(query)) {
      if (value === null || value === undefined || value === '') continue;
      params[key] = key === 'execution_config' && typeof value === 'object'
        ? JSON.stringify(value)
        : value;
    }
    return get(
      `/api/strategy-operations/strategies/${encodeURIComponent(strategyId)}` +
        `/versions/${encodeURIComponent(version)}/deploy/preflight`,
      { params, cache: false },
    );
  },

  /**
   * Every deployment one strategy has (task 19.1).
   *
   * `GET /api/strategies/{id}/deployments`
   * (`strategy_operations.list_deployments`) answers `{strategy_id, deployments:
   * [{deployment_id, status, environment, worker, started_at, health}], total}`, scoped
   * to the caller's own deployments.
   *
   * The Signal_Trace_Page reads this to compose its subscriptions: `SIGNAL_FAMILY` is
   * scoped to `deployment_id`, so a page filtered by strategy holds one
   * `signal.{deployment_id}` channel per deployment that strategy currently has
   * (Requirements 17.4, 18.2).
   *
   * **Known limitation, not compensated for here.** This handler lists
   * `deployment_manager`'s in-process registry, which does not contain a deployment
   * started through `deploy_version` — `strategy_operations.get_deployment` says as much
   * where it reports `runtime_attached: false` for exactly those. So this can answer with
   * fewer deployments than the `strategy_deployments` table holds. Callers that must not
   * miss one union this with the `deployment_id`s their own data already names; see
   * `lib/signalTraceRealtime.deploymentIdsFromSignals`.
   *
   * PATH NOTE — deliberately `/api/strategies/...`, not
   * `/api/strategy-operations/strategies/...`. The router is mounted at `prefix="/api"`
   * (`backend_app/main.py`) and `list_deployments` declares exactly one route,
   * `@router.get("/strategies/{strategy_id}/deployments")`, with no `strategy-operations`
   * alias — so the prefixed spelling resolves to nothing. This is the **third** instance
   * of that trap in this file: see the same note on {@link strategiesApi.deployVersion}
   * and on {@link strategiesApi.listBacktests}. Here the 404 surfaced as a Signal_Trace
   * page that subscribed to no `signal.{deployment_id}` channel at all — the deployment
   * list came back empty-by-error and the page had nothing to compose subscriptions from.
   * `components/DeploymentConsole.jsx` already read the unprefixed spelling directly, so
   * the two callers of the same endpoint disagreed about its address.
   *
   * `tests/unit/guards/api-paths.test.js` now checks **every** `/api/…` path the client
   * constructs — not just this prefix — against the routes the routers declare at the
   * mount prefixes `backend_app/main.py` gives them, and checks each call's query string
   * against the route's required `Query(...)` parameters as well. So a fourth instance of
   * this trap, and of the missing-parameter variant beside it, fails CI rather than
   * shipping.
   *
   * @param {string} strategyId
   * @returns {Promise<{strategy_id: string, deployments: Array<Object>, total: number}>}
   */
  listDeployments: (strategyId) =>
    get(
      `/api/strategies/${encodeURIComponent(strategyId)}/deployments`,
    ),

  /**
   * Start a strategy (alias for deploy)
   * @param {string} id
   * @param {Object} [body={}]
   * @param {Object} [options={}] - Optional config including idempotencyKey
   * @returns {Promise<DeployResponse>}
   */
  start: (id, body = {}, options = {}) => strategiesApi.deploy(id, body, options),

  /**
   * Stop a strategy
   * @param {string} id
   * @returns {Promise<{status: string}>}
   */
  stop: (id) => post(`/api/strategies/${id}/stop`),

  /**
   * Stop ONE deployment — the row {@link strategiesApi.listDeployments} lists (task 20.3).
   *
   * `POST /api/deployments/{deployment_id}/stop` (`stop_deployment`, 100/minute). The router is
   * mounted at `prefix="/api"` and declares the route as `/deployments/{deployment_id}/stop`,
   * so this is the whole address — `components/DeploymentConsole.jsx` already calls exactly
   * this path, and the PATH NOTE on {@link strategiesApi.listDeployments} is why it is spelled
   * without a `strategy-operations` segment.
   *
   * NOT `strategiesApi.stop`. That one is `POST /api/strategies/{id}/stop`, which is the
   * STRATEGY-level legacy surface: it stops the fleet bot for the strategy's symbol and flips
   * the `strategies` row. This one moves a single deployment's binding, which is what a row in
   * the deployment list is.
   *
   * WHAT THE SERVER REPORTS DOING, AND WHAT IT DOES NOT MENTION
   * ----------------------------------------------------------
   * `strategy_service.transition_deployment` is explicit about its five steps: read the row
   * scoped to the caller, gate the transition, ask the in-process runtime **best effort** (a
   * runtime that never heard of this deployment is a warning and never blocks a stop), write
   * `status` plus `stopped_at` with the reason preserved, then move the version and audit it.
   *
   * Nothing in that path closes an open position and nothing in it cancels an order already
   * resting at a venue, and the response reports neither. Callers must not tell a trader that
   * either happened — see `pages/LiveTrading.jsx`'s stop confirmation, which states only what
   * this endpoint says and points at the separate cancel controls for the rest.
   *
   * Stopping an already-stopped deployment is idempotent: a 200 carrying `idempotent: true`
   * and a message naming the current state, not a failure.
   *
   * @param {string} deploymentId
   * @param {string} [reason] Why the stop was requested. `DeploymentTransitionRequest` is
   *   `extra="forbid"` and carries this ONE field, capped at 500 characters; it is preserved on
   *   the row's `error_message` and in the audit record, so "why is this stopped?" has an
   *   answer. Omitted, the server records its own `"stop requested by …"` sentence.
   * @returns {Promise<{status: string, deployment_id: string, binding_state: string,
   *   action: string, previous_state: string, idempotent: boolean, audit_id: (string|null)}>}
   */
  stopDeployment: (deploymentId, reason) =>
    post(
      `/api/deployments/${encodeURIComponent(deploymentId)}/stop`,
      reason ? { reason } : {},
    ),

  /**
   * Pause a strategy
   * @param {string} id
   * @returns {Promise<{status: string}>}
   */
  pause: (id) => post(`/api/strategies/${id}/pause`),

  /**
   * Resume a paused strategy: its PAUSED deployments continue (same mode and account).
   * PAUSE-01 — 409 `NOTHING_TO_RESUME` when no deployment is paused.
   * @param {string} id
   * @returns {Promise<{status: string, resumed: number}>}
   */
  resume: (id) => post(`/api/strategies/${id}/resume`),

  /**
   * Run backtest
   * @param {BacktestPayload} payload
   * @returns {Promise<BacktestResult>}
   */
  backtest: async (payload) => {
    const res = await post('/api/strategies/backtest', payload);
    if (res && res.job_id && (res.status === 'queued' || res.status === 'running')) {
      const pollInterval = 1000;
      const maxAttempts = 60;
      for (let i = 0; i < maxAttempts; i++) {
        await new Promise((r) => setTimeout(r, pollInterval));
        const statusRes = await get(`/api/strategies/backtest/${res.job_id}`);
        if (statusRes && statusRes.status === 'completed') {
          return statusRes.result;
        }
        if (statusRes && statusRes.status === 'failed') {
          throw new Error(statusRes.error || 'Backtest execution failed');
        }
      }
      throw new Error('Backtest timed out waiting for worker');
    }
    return res;
  },

  /**
   * Every persisted version of one strategy, newest first.
   *
   * `GET /api/strategies/{id}/versions` (`strategy_operations.get_version_history`). Answers
   * an empty list for a strategy that does not exist or is not the caller's — the same
   * answer a strategy with no versions gets (Requirement 20.2).
   *
   * @param {string} strategyId
   * @returns {Promise<{strategy_id: string, versions: any[], total: number}>}
   */
  versions: (strategyId) => get(`/api/strategies/${encodeURIComponent(strategyId)}/versions`),

  /**
   * Backtest one immutable version through the canonical runtime (task 17.1).
   *
   * `POST /api/strategy-operations/strategies/{id}/backtests/execute` runs
   * `Strategy_Version → Strategy_Compiler → DAG_Engine → BacktestEngine (VectorBT) →
   * RiskEngine → BacktestService` — the same pipeline and the same persisted
   * `compiled_plan` the live runtime consumes (Requirements 5.1, 5.2). It replaces
   * {@link strategiesApi.backtest}, the legacy job-queue path, for the Backtester page.
   *
   * Three consequences for callers, all deliberate:
   *
   * * **No graph is sent.** The version's own persisted canonical graph is executed, so a
   *   client-serialized `dag` payload is neither needed nor read (Requirement 5.7).
   * * **No market is sent.** Symbol and timeframe come from the version's DATA block and
   *   the venue is the server's public feed. The request model forbids unknown fields, so
   *   an `exchange`, `symbol` or `api_key` key is a 422 rather than a silent ignore.
   * * **No polling.** The endpoint runs synchronously and returns the persisted result, so
   *   there is no `job_id` to follow.
   *
   * @param {string} strategyId
   * @param {BacktestExecuteBody} body
   * @returns {Promise<BacktestExecuteResponse>}
   */
  executeBacktest: async (strategyId, body, { pollIntervalMs = BACKTEST_POLL_INTERVAL_MS } = {}) => {
    // BT-504-01. The synchronous `.../execute` answer was cut at the load balancer's 60 s idle
    // timeout, so a long window showed a 504 for a run that went on to finish. The run is now
    // STARTED (202 + the `strategy_backtests` id) and its full execute-shaped result is
    // collected from `.../backtests/{id}/result`, which answers `status: "running"` until it
    // is done. Refusals that precede the run (ownership, archive, quota, a bad body) still come
    // back from `start` itself as the same errors `execute` raised.
    const sid = encodeURIComponent(strategyId);
    const started = await post(`/api/strategy-operations/strategies/${sid}/backtests/start`, body);
    const backtestId = started?.backtest_id;
    if (!backtestId) return started;
    const deadline = Date.now() + BACKTEST_EXECUTE_TIMEOUT_MS;
    for (;;) {
      const result = await get(
        `/api/strategy-operations/strategies/${sid}/backtests/${encodeURIComponent(backtestId)}/result`,
        { cache: false },
      );
      const status = result?.status;
      if (status && status !== 'running') {
        if (status === 'failed' && result.error && !result.saved_row) {
          throw backtestRunError(
            (result.error && result.error.message) || 'The backtest could not be run.',
            result.status_code || 422, result.error,
          );
        }
        return result;
      }
      if (Date.now() > deadline) {
        const still = 'The backtest is still running. It will appear in Saved Backtest History when it finishes.';
        throw backtestRunError(still, 504, { message: still });
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  },

  /**
   * The caller's own persisted backtest runs, newest first (task 17.2).
   *
   * `GET /api/backtests` (`strategy_operations.list_backtests`, backed by
   * `BacktestService.list_backtests` — `.eq("user_id", …)` on top of RLS, so another
   * tenant's run is simply absent rather than refused, per Requirement 20.2). Each row is
   * a `strategy_backtests` record: `created_at`, `version`, `dataset`, `status`, the
   * metrics, `equity_curve`, `trades`, and the `blueprint` the run executed.
   *
   * This is what "Saved Backtest History" reads, and after task 17.2 it is the *only*
   * thing that puts a run there: `POST .../backtests/execute` creates and completes the
   * row server-side, so a successful run is already persisted by the time it answers
   * (Requirement 10.1). The page re-reads this list on completion rather than appending a
   * locally-assembled row, so the history shows what the database holds.
   *
   * PATH NOTE — deliberately `/api/backtests`, not `/api/strategy-operations/backtests`.
   * The router is mounted at `prefix="/api"` and this route is declared as `/backtests`
   * with no `strategy-operations` alias (unlike `.../backtests/execute`, which declares
   * both). The raw `fetch` this replaced used the prefixed spelling, which resolves to
   * nothing — it 404'd on every load, and because the handler only checked `res.ok` the
   * history silently stayed empty.
   *
   * @param {{strategyId?: string, limit?: number}} [params]
   * @returns {Promise<{backtests: any[], total: number}>}
   */
  listBacktests: ({ strategyId, limit } = {}) => {
    const query = new URLSearchParams();
    if (strategyId) query.set('strategy_id', strategyId);
    if (limit !== undefined) query.set('limit', String(limit));
    const suffix = query.toString();
    return get(`/api/backtests${suffix ? `?${suffix}` : ''}`);
  },

  /**
   * Delete one saved backtest. `DELETE /api/backtests/{backtest_id}`.
   *
   * WHAT THE SERVER DOES, because two of its properties shape how a caller must treat
   * the answer. `routers/strategy_operations.delete_backtest` →
   * `BacktestService.delete_backtest`:
   *
   *   * the statement is `.delete().eq("id", id).eq("user_id", user.id)`, so the
   *     ownership predicate IS the authorization — another tenant's row is not matched
   *     rather than refused (Requirement 20.1);
   *   * it runs through the SERVICE-ROLE client, which is what makes it work at all:
   *     migration 074 (MKT-10) took `DELETE` off `authenticated` for
   *     `strategy_backtests`, so a direct PostgREST delete from the browser would now
   *     match nothing.
   *
   * THE RESPONSE IS ALWAYS `{success: true}` AND MUST NOT BE READ AS "a row was
   * removed". Requirement 20.2 requires "this backtest is not yours" and "there is no
   * such backtest" to be indistinguishable, so the handler deliberately does not
   * forward whether the predicate matched. A caller that treats the body as
   * confirmation would report success for a row that never existed.
   *
   * So the only honest way to know the list changed is to RE-READ it — `listBacktests`
   * above — which is also what keeps the history showing what the database holds rather
   * than what the page assumed.
   *
   * PATH NOTE: `/api/backtests/{id}`, with no `strategy-operations` alias, matching
   * `listBacktests`. The route is declared as `/backtests/{backtest_id}` on a router
   * mounted at `prefix="/api"`; the prefixed spelling resolves to nothing, which is the
   * mistake that silently 404'd the history read before task 17.2.
   *
   * @param {string} backtestId
   * @returns {Promise<{success: boolean}>}
   */
  deleteBacktest: (backtestId) =>
    del(`/api/backtests/${encodeURIComponent(backtestId)}`),

  /**
   * Validate DAG-based strategy
   * @param {Object} payload - DAG configuration
   * @returns {Promise<any>}
   */
  validate: (payload) => post('/api/strategies/validate', payload),

  /**
   * Compile a canonical StrategyGraph into a Compiled_Plan. Persists nothing.
   *
   * The body is `{blueprint, version, metadata}` where `blueprint` is a canonical
   * `schema_version: 2` graph from `lib/canonicalGraph.js` (`StrategyCompileRequest` in
   * `backend_app/routers/strategy_operations.py`). The response carries `compiled_plan`,
   * `dag_hash`, `warmup_bars` and `execution_graph`.
   *
   * @param {{blueprint: Object, version: string, metadata?: Object}} payload
   * @returns {Promise<any>}
   */
  compile: (payload) => post('/api/strategies/compile', payload),

  /**
   * Preview what one node produces, computed by the executors that run it (task 5.7,
   * Requirements 24.7 and 24.8).
   *
   * `POST /api/strategy-operations/strategies/{strategyId}/nodes/{nodeId}/preview`
   * (`backend_app/routers/strategy_operations.py`) runs the previewed node's upstream closure
   * through the real validator, the real compiler, the real `plan_to_engine_graph` and the real
   * `DAGEngine` over a **server-bounded** historical window, and answers the last N values of
   * every declared output port — plus, for a FEATURE_MATRIX, every produced column name.
   *
   * The body is `{blueprint, bars}` and the request model forbids unknown fields: an
   * `exchange`, `api_key` or account id here is a 422, not a silently ignored key (SB-06,
   * Requirement 12.1). The market comes from the graph's own DATA block; the venue is a
   * deployment fact the server resolves and never accepts or returns.
   *
   * `bars` is a *hint*. The server clamps it and states both the applied figure and the
   * ceiling, so an unbounded preview cannot be requested into existence.
   *
   * @param {string} strategyId
   * @param {string} nodeId
   * @param {{blueprint?: Object, bars?: number}} [body]
   * @returns {Promise<any>}
   */
  previewNode: (strategyId, nodeId, body = {}) =>
    post(
      `/api/strategy-operations/strategies/${encodeURIComponent(strategyId)}` +
        `/nodes/${encodeURIComponent(nodeId)}/preview`,
      body,
    ),

  /**
   * Train ML model
   * @param {string} strategyId - Strategy ID
   * @param {Object} params - Training parameters
   * @returns {Promise<{status: string, message: string}>}
   */
  trainMl: (strategyId, params) => post(`/api/strategies/${strategyId}/train`, params),

  // `getBlocks: () => get('/api/strategies/blocks')` was removed by task 3.6. That endpoint is
  // deprecated server-side and advertises its own replacement: it publishes three of the seven
  // block categories and one generic `window` parameter form for every indicator, which is
  // SB-03 and SB-04 in a single response. Block descriptors now come from
  // `src/lib/registryClient.js` → `GET /api/strategy-operations/registry/blocks`, and nothing
  // in the frontend may reach the alias again.
};

// Legacy compatibility
export const strategyEndpoints = strategiesApi;
export const strategiesEndpoints = strategiesApi;

/**
 * 🔴 STEP 5: Generate unique idempotency key for strategy deployment
 * Prevents duplicate execution when retrying failed requests
 * 
 * @param {string} strategyId - Strategy identifier
 * @returns {string} Unique idempotency key
 */
export const generateIdempotencyKey = (strategyId) => {
  // Use CSPRNG (crypto.randomUUID) — Math.random() is not cryptographically secure
  return `deploy_${strategyId}_${crypto.randomUUID()}`;
};

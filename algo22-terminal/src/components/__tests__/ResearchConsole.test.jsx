/**
 * OPT-04 — the Research console's search-space helpers and the strategy page envelope.
 */
import { describe, it, expect } from "vitest";
import {
  candidateValues,
  defaultSelection,
  walkForwardWindows,
  researchErrorText,
} from "../ResearchConsole";
import { normalizeStrategyDetail } from "../../pages/StrategyDetail";

describe("candidateValues", () => {
  it("rounds and de-duplicates integer parameters, as the server does", () => {
    expect(candidateValues({ kind: "integer" }, { min: "10", max: "11", points: "5" })).toEqual([10, 11]);
  });
  it("spaces number parameters evenly", () => {
    expect(candidateValues({ kind: "number" }, { min: "0.01", max: "0.03", points: "3" })).toEqual([0.01, 0.02, 0.03]);
  });
  it("returns nothing for an inverted or blank range", () => {
    expect(candidateValues({ kind: "number" }, { min: "5", max: "1", points: "3" })).toEqual([]);
    expect(candidateValues({ kind: "number" }, { min: "", max: "x", points: "3" })).toEqual([]);
  });
});

describe("defaultSelection", () => {
  it("starts around the current value and stays inside the declared bounds", () => {
    const sel = defaultSelection({ kind: "integer", value: 20, min: 2, max: 1000 });
    expect(sel).toMatchObject({ enabled: false, min: "10", max: "30", points: "3" });
    const clamped = defaultSelection({ kind: "number", value: 0.8, min: 0.001, max: 1 });
    expect(Number(clamped.max)).toBeLessThanOrEqual(1);
  });
});

describe("walkForwardWindows", () => {
  it("fits windows to the chosen span", () => {
    expect(walkForwardWindows("2024-01-01", "2024-04-01")).toEqual({
      training_window_days: 45, test_window_days: 13, validation_window_days: 13,
    });
  });
  it("is null when the span cannot hold 30 training + 7 test days", () => {
    expect(walkForwardWindows("2024-01-01", "2024-01-20")).toBeNull();
  });
});

describe("researchErrorText", () => {
  it("prefers the server's own reason", () => {
    expect(researchErrorText({ data: { message: "This grid has 27 combinations" } })).toBe("This grid has 27 combinations");
    expect(researchErrorText({ data: { detail: { message: "nested" } } })).toBe("nested");
  });
  it("falls back to authored copy, never blank", () => {
    expect(researchErrorText(new Error("x")).length).toBeGreaterThan(0);
  });
});

describe("normalizeStrategyDetail", () => {
  const row = { id: "s1", name: "Momentum", symbol: "SOL/USDT", current_version: "v2.0" };
  it("builds the page envelope from the flat strategy row", () => {
    const out = normalizeStrategyDetail(
      row,
      { versions: [{ id: "v1", version: "v1.0" }, { id: "v2", version: "v2.0", is_current: true }] },
      { backtests: [{ id: "b1" }] },
    );
    expect(out.strategy.name).toBe("Momentum");
    expect(out.version.id).toBe("v2");
    expect(out.backtests).toEqual([{ id: "b1" }]);
    expect(out.deployments).toEqual([]);
  });
  it("tolerates the side reads failing", () => {
    const out = normalizeStrategyDetail(row, null, null);
    expect(out.strategy.id).toBe("s1");
    expect(out.version).toEqual({});
    expect(out.backtests).toEqual([]);
  });
  it("passes an envelope through unchanged", () => {
    const env = { strategy: { id: "s1" }, version: { id: "v" }, deployments: [], backtests: [] };
    expect(normalizeStrategyDetail(env, null, null)).toBe(env);
  });
});

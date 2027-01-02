import { describe, expect, it } from "vitest";
import { judgeStatusOr } from "../scripts/status-or.js";

// Intent: verify-org may confirm the multi-status monitor search only from
// totals that a search ignoring or misreading the query could not return.
describe("judgeStatusOr", () => {
  // The totals of the first real run: seven monitors, all in "No Data".
  const real = { alert: 0, noData: 7, ok: 0, alertOrNoData: 7, alertOrOk: 0, every: 7 };

  it("confirms totals that add up while a search left monitors out", () => {
    expect(judgeStatusOr(real).verdict).toBe("confirmed");
  });

  it("reports a search that ignored its query, or read OR as AND", () => {
    expect(judgeStatusOr({ ...real, alertOrOk: 7 }).verdict).toBe("differs");
    expect(judgeStatusOr({ ...real, alertOrNoData: 0 }).verdict).toBe("differs");
  });

  it("draws no conclusion from an org without monitors or from a failed search", () => {
    const none = { alert: 0, noData: 0, ok: 0, alertOrNoData: 0, alertOrOk: 0, every: 0 };
    expect(judgeStatusOr(none).verdict).toBe("skipped");
    expect(judgeStatusOr({ ...real, ok: undefined }).verdict).toBe("skipped");
  });
});

import { describe, expect, it } from "vitest";
import { severityPlacement } from "../scripts/incident-fields.js";

// Intent: a severity check reports "skipped" unless an incident really carries a severity (review of #63).
describe("incident severity sampling", () => {
  it("does not count an empty fields.severity as a sample", () => {
    expect(severityPlacement([{ fields: { severity: {} } }, { state: "active" }])).toEqual({
      sampled: 0,
      resolved: 0,
      topLevel: 0,
    });
  });

  it("does not count a nested severity whose value is null or empty", () => {
    const attrs = [
      { fields: { severity: { type: "dropdown", value: null } } },
      { fields: { severity: { type: "dropdown", value: "" } } },
    ];
    expect(severityPlacement(attrs)).toEqual({ sampled: 0, resolved: 0, topLevel: 0 });
  });

  it("counts severity at the top level and under fields", () => {
    const out = severityPlacement([{ severity: "SEV-2" }, { fields: { severity: { value: "SEV-1" } } }]);
    expect(out).toEqual({ sampled: 2, resolved: 2, topLevel: 1 });
  });

  it("counts an empty top-level severity as absent so the nested value is the sample", () => {
    const out = severityPlacement([{ severity: "", fields: { severity: { value: "SEV-2" } } }]);
    expect(out).toEqual({ sampled: 1, resolved: 1, topLevel: 0 });
  });
});

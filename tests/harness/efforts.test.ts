// From Plush (packages/harness/test/efforts.test.ts), Apache-2.0.
import { describe, expect, it } from "vitest";
import { effortsOf } from "../../server/ai/harness/util";

describe("effortsOf", () => {
	it("orders efforts low to max whatever order the CLI lists them in", () => {
		expect(
			effortsOf(["high", "low", "max", "medium", "high", "bogus"]),
		).toEqual(["low", "medium", "high", "max"]);
		expect(effortsOf(null)).toEqual([]);
	});
});

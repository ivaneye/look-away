import { describe, expect, it } from "vitest";
import { parseAssertions, parseAssertionsFile } from "../src/focus";

/** 真实 Assertions.json 的结构（只保留用得到的部分） */
const ACTIVE = JSON.stringify({
	data: [
		{
			storeAssertionRecords: [
				{
					assertionUUID: "1111",
					assertionDetails: {
						assertionDetailsModeIdentifier: "com.apple.donotdisturb.mode.default",
						assertionDetailsReason: "user-action",
					},
				},
			],
			invalidationRequestRecords: [],
		},
	],
});

const INACTIVE = JSON.stringify({
	data: [
		{
			storeInvalidationRecords: [
				{
					invalidationAssertion: { assertionUUID: "2222" },
					invalidationReason: "user-changed-state",
				},
			],
			invalidationRequestRecords: [{ invalidationRequestReason: "user-changed-state" }],
		},
	],
});

const INVALIDATED = JSON.stringify({
	data: [
		{
			storeAssertionRecords: [
				{
					assertionUUID: "3333",
					invalidationSource: { assertionClientIdentifier: "com.apple.focus.activity-manager" },
					invalidationDateTimestamp: 812079259.4,
					assertionDetails: { assertionDetailsModeIdentifier: "com.apple.donotdisturb.mode.default" },
				},
			],
		},
	],
});

describe("专注模式解析", () => {
	it("有生效断言 → 专注中，并带上模式标识", () => {
		const state = parseAssertionsFile(ACTIVE);
		expect(state.active).toBe(true);
		expect(state.reason).toContain("donotdisturb");
	});

	it("只有失效记录（没开专注）→ 不拦截", () => {
		expect(parseAssertionsFile(INACTIVE).active).toBe(false);
	});

	it("断言已被系统失效 → 不算专注中", () => {
		expect(parseAssertionsFile(INVALIDATED).active).toBe(false);
	});

	it("脏数据不抛异常", () => {
		expect(parseAssertionsFile("not json").active).toBe(false);
		expect(parseAssertions(null).active).toBe(false);
		expect(parseAssertions({ data: [] }).active).toBe(false);
		expect(parseAssertions({ data: [{ storeAssertionRecords: "oops" }] }).active).toBe(false);
	});

	it("优先命中 assertionRecords 桶，跳过 invalidation 桶", () => {
		const mixed = {
			data: [
				{
					storeInvalidationRecords: [{ assertionUUID: "x" }],
					storeAssertionRecords: [
						{ assertionDetails: { assertionDetailsModeIdentifier: "com.apple.sleep.mode" } },
					],
				},
			],
		};
		const state = parseAssertions(mixed);
		expect(state.active).toBe(true);
		expect(state.reason).toBe("com.apple.sleep.mode");
	});
});

import { describe, expect, it } from "vitest";
import { emptyCounters, GAP_RESET_MS, MAX_TICK_SEC, tick } from "../src/core";
import type { Counters } from "../src/core";

const LIMITS = { obsidianLimitSec: 1200, screenLimitSec: 1800 };

function step(
	state: Counters,
	nowMs: number,
	lastTickMs: number,
	obsidianActive: boolean,
	screenActive: boolean,
) {
	return tick(state, { nowMs, lastTickMs, obsidianActive, screenActive, limits: LIMITS });
}

/** 连续跑 n 个 1 秒 tick，返回最终状态与触发记录 */
function run(seconds: number, obsidianActive: boolean, screenActive: boolean, limits = LIMITS) {
	let state = emptyCounters();
	const fired: string[] = [];
	let now = 0;
	let last = 0;
	for (let i = 0; i < seconds; i += 1) {
		now += 1000;
		const r = tick(state, { nowMs: now, lastTickMs: last, obsidianActive, screenActive, limits });
		state = r.counters;
		if (r.fired) fired.push(`${r.fired}@${(now / 60000).toFixed(2)}`);
		last = now;
	}
	return { state, fired };
}

describe("tick", () => {
	it("只在活跃时累计", () => {
		const r = run(10, true, false);
		expect(r.state.obsidianSec).toBeCloseTo(10, 5);
		expect(r.state.screenSec).toBe(0);
	});

	it("Obsidian 到 20 分钟触发，并同时清零屏幕计时", () => {
		const r = run(20 * 60, true, true);
		expect(r.fired).toEqual(["obsidian@20.00"]);
		expect(r.state.obsidianSec).toBe(0);
		expect(r.state.screenSec).toBe(0);
	});

	it("只用别的 App：屏幕到 30 分钟触发，Obsidian 计时也为 0", () => {
		const r = run(30 * 60, false, true);
		expect(r.fired).toEqual(["screen@30.00"]);
		expect(r.state.screenSec).toBe(0);
		expect(r.state.obsidianSec).toBe(0);
	});

	it("在 Obsidian 里连续 60 分钟 → 每 20 分钟一次，屏幕的 30 分钟永远轮不到", () => {
		const r = run(60 * 60, true, true);
		expect(r.fired).toEqual(["obsidian@20.00", "obsidian@40.00", "obsidian@60.00"]);
	});

	it("切到浏览器后，剩下的是屏幕自己的 30 分钟", () => {
		// 先在 Obsidian 里用 10 分钟（屏幕也累计 10 分钟）
		let state = emptyCounters();
		let now = 0;
		let last = 0;
		const fired: string[] = [];

		const advance = (seconds: number, obsidianActive: boolean) => {
			for (let i = 0; i < seconds; i += 1) {
				now += 1000;
				const res = tick(state, {
					nowMs: now,
					lastTickMs: last,
					obsidianActive,
					screenActive: true,
					limits: LIMITS,
				});
				state = res.counters;
				if (res.fired) fired.push(`${res.fired}@${(now / 60000).toFixed(2)}`);
				last = now;
			}
		};

		advance(10 * 60, true);
		expect(state.screenSec).toBeCloseTo(600, 5);
		// 离开 Obsidian 转去浏览器
		advance(20 * 60, false);
		expect(fired).toEqual(["screen@30.00"]);
	});

	it("两个阈值同时越过时只触发一次 both", () => {
		const r = run(10 * 60, true, true, { obsidianLimitSec: 600, screenLimitSec: 600 });
		expect(r.fired).toEqual(["both@10.00"]);
	});

	it("关闭共享清零时只清自己那一个", () => {
		let state = emptyCounters();
		let last = 0;
		let fired: string[] = [];
		for (let now = 1000; now <= 30 * 60 * 1000; now += 1000) {
			const res = tick(state, {
				nowMs: now,
				lastTickMs: last,
				obsidianActive: true,
				screenActive: true,
				limits: LIMITS,
				sharedReset: false,
			});
			state = res.counters;
			if (res.fired) fired.push(`${res.fired}@${(now / 60000).toFixed(2)}`);
			last = now;
		}
		// 20 分只清 Obsidian，屏幕计时继续走到 30 分再清
		expect(fired).toEqual(["obsidian@20.00", "screen@30.00"]);
	});

	it("间隔过大（休眠）静默清零", () => {
		const state = { obsidianSec: 900, screenSec: 1500 };
		const r = tick(state, {
			nowMs: GAP_RESET_MS + 5000,
			lastTickMs: 0,
			obsidianActive: true,
			screenActive: true,
			limits: LIMITS,
		});
		expect(r.resetByGap).toBe(true);
		expect(r.fired).toBeNull();
		expect(r.counters).toEqual({ obsidianSec: 0, screenSec: 0 });
	});

	it("单次 tick 最多累计 5 秒，防止时钟跳变", () => {
		const r = tick(emptyCounters(), {
			nowMs: 30_000,
			lastTickMs: 0,
			obsidianActive: true,
			screenActive: true,
			limits: LIMITS,
		});
		expect(r.counters.obsidianSec).toBe(MAX_TICK_SEC);
		expect(r.counters.screenSec).toBe(MAX_TICK_SEC);
	});

	it("时间回拨不产生负累计", () => {
		const r = tick({ obsidianSec: 100, screenSec: 200 }, {
			nowMs: 500,
			lastTickMs: 5000,
			obsidianActive: true,
			screenActive: true,
			limits: LIMITS,
		});
		expect(r.counters.obsidianSec).toBe(100);
		expect(r.counters.screenSec).toBe(200);
	});
});

describe("step helper", () => {
	it("works", () => {
		const r = step(emptyCounters(), 1000, 0, true, true);
		expect(r.counters.obsidianSec).toBeCloseTo(1, 5);
	});
});

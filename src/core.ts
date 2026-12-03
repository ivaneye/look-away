/**
 * 纯计时逻辑：不依赖 Obsidian / Electron / DOM，可单独测试。
 *
 * 两个计数器：
 *   obsidianSec —— Obsidian 窗口处于前台时累计
 *   screenSec   —— 屏幕亮着且人没离开时累计（通常是 obsidianSec 的超集）
 *
 * 共享清零：任意一个到阈值触发提醒后，两个计数器同时归零。
 */

export type ReminderReason = "obsidian" | "screen" | "both";

export interface Counters {
	obsidianSec: number;
	screenSec: number;
}

export interface EngineLimits {
	obsidianLimitSec: number;
	screenLimitSec: number;
}

export interface TickInput {
	nowMs: number;
	lastTickMs: number;
	obsidianActive: boolean;
	screenActive: boolean;
	limits: EngineLimits;
	/** 触发后是否把另一个计时器也清零（默认 true）——避免刚提醒完另一个立刻又提醒 */
	sharedReset?: boolean;
}

export interface TickResult {
	counters: Counters;
	fired: ReminderReason | null;
	/** 两次 tick 间隔过大（休眠 / 进程挂起），已静默清零 */
	resetByGap: boolean;
}

/** 单次 tick 最多累计这么多秒，防止系统时间跳变把计时器一次冲爆 */
export const MAX_TICK_SEC = 5;

/** 间隔超过这个值就认为发生过休眠/挂起，直接清零重来 */
export const GAP_RESET_MS = 120_000;

export function emptyCounters(): Counters {
	return { obsidianSec: 0, screenSec: 0 };
}

function crossed(value: number, limit: number): boolean {
	return limit > 0 && value >= limit;
}

export function applyReset(counters: Counters, fired: ReminderReason, shared: boolean): Counters {
	if (shared || fired === "both") return emptyCounters();
	return {
		obsidianSec: fired === "obsidian" ? 0 : counters.obsidianSec,
		screenSec: fired === "screen" ? 0 : counters.screenSec,
	};
}

export function tick(prev: Counters, input: TickInput): TickResult {
	const rawDeltaMs = input.nowMs - input.lastTickMs;

	if (rawDeltaMs >= GAP_RESET_MS) {
		return { counters: emptyCounters(), fired: null, resetByGap: true };
	}

	if (rawDeltaMs <= 0) {
		return {
			counters: { obsidianSec: prev.obsidianSec, screenSec: prev.screenSec },
			fired: null,
			resetByGap: false,
		};
	}

	const deltaSec = Math.min(rawDeltaMs / 1000, MAX_TICK_SEC);
	const obsidianSec = prev.obsidianSec + (input.obsidianActive ? deltaSec : 0);
	const screenSec = prev.screenSec + (input.screenActive ? deltaSec : 0);

	const hitObsidian = crossed(obsidianSec, input.limits.obsidianLimitSec);
	const hitScreen = crossed(screenSec, input.limits.screenLimitSec);

	let fired: ReminderReason | null = null;
	if (hitObsidian && hitScreen) {
		fired = "both";
	} else if (hitObsidian) {
		fired = "obsidian";
	} else if (hitScreen) {
		fired = "screen";
	}

	if (fired) {
		// 默认规则：任一触发，两个计时同时清零
		const shared = input.sharedReset !== false;
		const reset = applyReset({ obsidianSec, screenSec }, fired, shared);
		return { counters: reset, fired, resetByGap: false };
	}

	return { counters: { obsidianSec, screenSec }, fired, resetByGap: false };
}

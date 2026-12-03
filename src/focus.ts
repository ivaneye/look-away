import { Platform } from "obsidian";
import { requireNode } from "./electron";

/**
 * macOS 专注模式 / 勿扰模式探测。
 *
 * 系统的「专注状态」没有公开 API 给第三方（Focus Filter 是给系统扩展用的），
 * 但 Big Sur 之后的状态会落到 ~/Library/DoNotDisturb/DB/Assertions.json。
 * 里面的 `storeAssertionRecords` 就是当前生效的断言——有这个数组且非空就是开着专注。
 *
 * 两个注意点：
 *   - 文件读失败一律当作「没开专注」，宁可多提醒也不要静默不提醒
 *   - 每 15 秒才读一次盘，别每个 tick 都读
 */

export interface FocusState {
	active: boolean;
	reason?: string;
}

const CACHE_MS = 15_000;
let cache: { at: number; state: FocusState } | null = null;

/** 单测 / 切换设置后强制下次重新读 */
export function resetFocusCache(): void {
	cache = null;
}

export function readFocusState(nowMs = Date.now()): FocusState {
	if (!Platform.isDesktopApp || !Platform.isMacOS) return { active: false };
	if (cache && nowMs - cache.at < CACHE_MS) return cache.state;

	const state = probeFocus();
	cache = { at: nowMs, state };
	return state;
}

function probeFocus(): FocusState {
	const fs = requireNode("fs");
	const os = requireNode("os");
	if (typeof fs?.readFileSync !== "function" || typeof os?.homedir !== "function") {
		return { active: false };
	}

	try {
		const path = `${os.homedir()}/Library/DoNotDisturb/DB/Assertions.json`;
		if (typeof fs.existsSync === "function" && !fs.existsSync(path)) return { active: false };
		return parseAssertionsFile(fs.readFileSync(path, "utf8"));
	} catch {
		return { active: false };
	}
}

export function parseAssertionsFile(raw: string): FocusState {
	try {
		return parseAssertions(JSON.parse(raw));
	} catch {
		return { active: false };
	}
}

/**
 * 只认「断言记录」这几个桶，且排除 invalidation 桶和已经失效的记录。
 * 不同 macOS 版本字段名略有差异，所以按键名匹配而不是硬编码。
 */
export function parseAssertions(json: unknown): FocusState {
	const root = (json as any)?.data?.[0];
	if (!root || typeof root !== "object") return { active: false };

	for (const key of Object.keys(root)) {
		if (!/assertionrecords$/i.test(key) || /invalidation/i.test(key)) continue;

		const records = (root as any)[key];
		if (!Array.isArray(records)) continue;

		const live = records.filter((record: any) => record && !record.invalidationSource && !record.invalidationDate);
		if (live.length === 0) continue;

		const modeId = live[0]?.assertionDetails?.assertionDetailsModeIdentifier;
		return { active: true, reason: typeof modeId === "string" ? modeId : "专注模式" };
	}

	return { active: false };
}

export function describeFocus(state: FocusState): string {
	if (!Platform.isMacOS) return "仅 macOS 支持";
	if (state.active) return `专注中（${state.reason ?? "专注模式"}）`;
	return "未开启";
}

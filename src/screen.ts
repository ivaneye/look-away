import { Platform } from "obsidian";
import { getRemote, remoteModule } from "./electron";

/**
 * 屏幕状态探测：拿到「用户已经多久没动」的秒数。
 *
 * 优先级：
 *   1. powerMonitor.getSystemIdleTime()  —— Electron 跨平台，最准
 *   2. macOS: ioreg HIDIdleTime          —— remote 不可用时的兜底
 *   3. Linux: xprintidle                 —— 同上
 *   4. unavailable                       —— 退化为「一直算亮屏」，设置页会说明
 */

export type ProbeMode = "powerMonitor" | "ioreg" | "xprintidle" | "unavailable";

export interface ScreenSample {
	/** 用户空闲秒数；null 表示探测不到 */
	idleSec: number | null;
	mode: ProbeMode;
	atMs: number;
}

const POWER_CACHE_MS = 2_000;
const SHELL_CACHE_MS = 5_000;
const SHELL_TIMEOUT_MS = 3_000;

/**
 * 惰性拿 child_process：不在模块顶层 require，移动端加载插件时不会直接抛错。
 */
function runShell(file: string, args: string[]): string | null {
	try {
		const req = (window as any).require;
		if (typeof req !== "function") return null;
		const cp = req("child_process");
		if (!cp?.execFileSync) return null;
		return cp.execFileSync(file, args, { encoding: "utf8", timeout: SHELL_TIMEOUT_MS }) as string;
	} catch (err) {
		return null;
	}
}

export function describeMode(mode: ProbeMode): string {
	switch (mode) {
		case "powerMonitor":
			return "Electron powerMonitor（推荐）";
		case "ioreg":
			return "macOS ioreg HIDIdleTime";
		case "xprintidle":
			return "Linux xprintidle";
		default:
			return "探测不可用（退化为始终计时）";
	}
}

function readMacIdleSec(): number | null {
	const out = runShell("ioreg", ["-c", "IOHIDSystem"]);
	if (!out) return null;
	const match = /"HIDIdleTime"\s*=\s*(\d+)/.exec(out);
	if (!match) return null;
	// HIDIdleTime 单位是纳秒
	return Number(match[1]) / 1e9;
}

function readXprintIdleSec(): number | null {
	const out = runShell("xprintidle", []);
	if (out === null) return null;
	const ms = Number(out.trim());
	return Number.isFinite(ms) ? ms / 1000 : null;
}

export type ResetListener = (why: "lock-screen" | "suspend") => void;

export class ScreenStateMonitor {
	mode: ProbeMode = "unavailable";
	private cached: ScreenSample | null = null;
	private powerMonitor: any = null;
	private readonly boundEvents: Array<[string, () => void]> = [];

	init(onReset: ResetListener): ProbeMode {
		const pm = remoteModule(getRemote(), "powerMonitor");
		if (pm && typeof pm.getSystemIdleTime === "function") {
			this.powerMonitor = pm;
			this.mode = "powerMonitor";
			this.bindPowerEvents(pm, onReset);
			return this.mode;
		}

		if (Platform.isMacOS) {
			this.mode = readMacIdleSec() === null ? "unavailable" : "ioreg";
			return this.mode;
		}

		if (Platform.isLinux) {
			this.mode = readXprintIdleSec() === null ? "unavailable" : "xprintidle";
			return this.mode;
		}

		this.mode = "unavailable";
		return this.mode;
	}

	destroy(): void {
		for (const [event, handler] of this.boundEvents) {
			try {
				this.powerMonitor?.removeListener?.(event, handler);
			} catch (err) {
				/* ignore */
			}
		}
		this.boundEvents.length = 0;
		this.powerMonitor = null;
		this.cached = null;
	}

	read(): ScreenSample {
		const now = Date.now();
		const ttl = this.mode === "powerMonitor" ? POWER_CACHE_MS : SHELL_CACHE_MS;
		if (this.cached && now - this.cached.atMs < ttl) return this.cached;

		let idleSec: number | null = null;
		switch (this.mode) {
			case "powerMonitor":
				idleSec = this.readPowerIdle();
				break;
			case "ioreg":
				idleSec = readMacIdleSec();
				break;
			case "xprintidle":
				idleSec = readXprintIdleSec();
				break;
			default:
				idleSec = null;
		}

		this.cached = { idleSec, mode: this.mode, atMs: now };
		return this.cached;
	}

	private readPowerIdle(): number | null {
		try {
			const value = this.powerMonitor?.getSystemIdleTime?.();
			return typeof value === "number" && Number.isFinite(value) ? value : null;
		} catch (err) {
			return null;
		}
	}

	private bindPowerEvents(pm: any, onReset: ResetListener): void {
		const handle = (why: "lock-screen" | "suspend") => () => {
			this.cached = null;
			onReset(why);
		};
		const pairs: Array<["lock-screen" | "suspend", () => void]> = [
			["lock-screen", handle("lock-screen")],
			["suspend", handle("suspend")],
		];
		for (const [event, handler] of pairs) {
			try {
				pm.on(event, handler);
				this.boundEvents.push([event, handler]);
			} catch (err) {
				/* 某些平台没有该事件，忽略 */
			}
		}
	}
}

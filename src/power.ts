import { Platform } from "obsidian";
import { getRemote, remoteModule, requireNode } from "./electron";

/**
 * 电源状态探测：用于「插电才开摄像头」这类策略。
 *
 * 优先级：
 *   1. macOS: `pmset -g batt`（系统自己的回答，不被 remote 代理影响）
 *   2. 其它平台: Electron powerMonitor.isOnBatteryPower()（只认 boolean）
 *   3. Linux: /sys/class/power_supply 下的 online 标志
 *   4. 都拿不到 → unknown（调用方决定：unknown 时保守不动）
 */

export type PowerSource = "ac" | "battery" | "unknown";

/** 电源状态是哪条路探到的：出错时能一眼看出是谁在说谎 */
export type PowerVia = "powerMonitor" | "pmset" | "sysfs" | "none";

export interface PowerProbe {
	source: PowerSource;
	via: PowerVia;
	/** 原始细节（powerMonitor 的返回值 / pmset 的那一行 / sysfs 的 online 值），写进诊断 */
	detail: string;
}

const CACHE_MS = 15_000;
let cache: { at: number; probe: PowerProbe } | null = null;

export function resetPowerCache(): void {
	cache = null;
}

/**
 * 探一次电源。
 *
 * 默认走 15 秒缓存（tick 每秒都会问）。但「能不能开摄像头」这个门槛必须用
 * `force = true`：缓存可能是在拔掉电源之前填的，15 秒里足够偷偷开一次摄像头。
 */
export function readPowerProbe(nowMs = Date.now(), force = false): PowerProbe {
	if (!force && cache && nowMs - cache.at < CACHE_MS) return cache.probe;
	const probe = probePower();
	cache = { at: nowMs, probe };
	return probe;
}

export function readPowerSource(nowMs = Date.now(), force = false): PowerSource {
	return readPowerProbe(nowMs, force).source;
}

/** macOS `pmset -g batt` 的输出 → 电源类型 */
export function parsePmsetOutput(output: string): PowerSource {
	// 只看 `Now drawing from '...'` 这一行：
	// 电池详情行里也可能出现 Power/charging 字样，拿整段做正则匹配会误判
	const line = drawingLine(output);
	if (!line) return "unknown";
	if (/AC Power/i.test(line)) return "ac";
	if (/Battery Power/i.test(line)) return "battery";
	return "unknown";
}

function drawingLine(output: string): string | null {
	for (const line of output.split("\n")) {
		if (/Now drawing from/i.test(line)) return line.trim();
	}
	return null;
}

/** Linux /sys/class/power_supply/<dev>/online 的取值集合 → 电源类型 */
export function parsePowerSupplyOnline(onlineValues: string[]): PowerSource {
	const values = onlineValues.map((value) => value.trim());
	if (values.some((value) => value === "1")) return "ac";
	if (values.some((value) => value === "0")) return "battery";
	return "unknown";
}

function probePower(): PowerProbe {
	const monitor = probeMonitor();

	// macOS 以 pmset 为准：它是系统自己的回答，而 powerMonitor 要走 @electron/remote，
	// 代理层给出错误值（比如电池上也说 false）时我们没有任何办法纠正。
	// 「错说成 AC」的代价是把摄像头开了，所以这里只信 pmset，powerMonitor 只当参考/兜底。
	if (Platform.isMacOS) {
		const pmset = probePmset();
		if (pmset.source !== "unknown") {
			const note =
				monitor && monitor.source !== pmset.source
					? `；⚠️ powerMonitor 说 ${monitor.source}（${monitor.detail}），以 pmset 为准`
					: "";
			return { ...pmset, detail: `${pmset.detail}${note}` };
		}
		return monitor ?? pmset;
	}

	if (monitor) return monitor;

	if (Platform.isLinux) {
		const fs = requireNode("fs");
		if (typeof fs?.readdirSync === "function") {
			try {
				const base = "/sys/class/power_supply";
				const entries: string[] = fs.readdirSync(base) ?? [];
				const onlineValues: string[] = [];
				for (const entry of entries) {
					const file = `${base}/${entry}/online`;
					try {
						onlineValues.push(String(fs.readFileSync(file, "utf8")));
					} catch {
						/* 不是 AC 设备（比如电池本身没有 online 文件） */
					}
				}
				return {
					source: parsePowerSupplyOnline(onlineValues),
					via: "sysfs",
					detail: onlineValues.length > 0 ? `online = ${onlineValues.join(",")}` : "没有 online 文件",
				};
			} catch (err) {
				return { source: "unknown", via: "none", detail: `读 sysfs 失败：${String(err)}` };
			}
		}
		return { source: "unknown", via: "none", detail: `读不了 sysfs` };
	}

	return { source: "unknown", via: "none", detail: "没有平台探测手段" };
}

/** Electron powerMonitor。只认真正的 boolean：`undefined ? ac : battery` 那种写法会把"拿不到"当"在充电" */
function probeMonitor(): PowerProbe | null {
	const powerMonitor = remoteModule(getRemote(), "powerMonitor");
	if (typeof powerMonitor?.isOnBatteryPower !== "function") return null;
	try {
		const onBattery = powerMonitor.isOnBatteryPower();
		if (typeof onBattery !== "boolean") return null;
		return {
			source: onBattery ? "battery" : "ac",
			via: "powerMonitor",
			detail: `isOnBatteryPower() = ${onBattery}`,
		};
	} catch {
		return null;
	}
}

function probePmset(): PowerProbe {
	const cp = requireNode("child_process");
	if (typeof cp?.execFileSync !== "function") {
		return { source: "unknown", via: "none", detail: "没有 child_process，调不了 pmset" };
	}
	try {
		const output = String(cp.execFileSync("/usr/bin/pmset", ["-g", "batt"], { timeout: 2000 }));
		const line = drawingLine(output);
		const source = parsePmsetOutput(output);
		return {
			source,
			via: source === "unknown" ? "none" : "pmset",
			detail: line ?? "pmset 没给出 Now drawing from 行",
		};
	} catch (err) {
		return { source: "unknown", via: "none", detail: `pmset 失败：${String(err)}` };
	}
}

export function powerViaLabel(via: PowerVia): string {
	switch (via) {
		case "powerMonitor":
			return "Electron powerMonitor";
		case "pmset":
			return "pmset";
		case "sysfs":
			return "sysfs";
		default:
			return "无探测手段";
	}
}

export interface CameraGateDecision {
	allowed: boolean;
	/** 给用户看的一句话（诊断面板 / Notice 都用它） */
	reason: string;
	probe: PowerProbe;
}

/**
 * 「现在能不能开摄像头」的唯一判定。
 *
 * 所有会亮指示灯的地方（定时采样、测一次、存调试图、单独运行 helper）都必须过这道门，
 * 只拦住定时采样是不够的——用户要的是"没插电就别碰摄像头"。
 * `unknown` 一律当"不能开"：宁可少采一次，也不要偷偷吃电池。
 */
export function evaluateCameraGate(opts: {
	enabled: boolean;
	onlyOnPower: boolean;
	manual?: boolean;
	probe: PowerProbe;
}): CameraGateDecision {
	const { enabled, onlyOnPower, probe } = opts;
	if (!enabled) return { allowed: false, reason: "摄像头监控已关闭", probe };
	if (!onlyOnPower) {
		return { allowed: true, reason: `没开电源门槛（${describePower(probe.source)}）`, probe };
	}
	if (probe.source === "ac") {
		return { allowed: true, reason: `电源供电（${powerViaLabel(probe.via)}）`, probe };
	}
	const why = probe.source === "battery" ? "电池供电" : "拿不到电源状态";
	const tail = opts.manual ? "。要临时放行，到设置里关掉「仅在电源供电时运行」" : "";
	return {
		allowed: false,
		reason: `${why}，按设置不开摄像头（${powerViaLabel(probe.via)}）${tail}`,
		probe,
	};
}

export function describePower(source: PowerSource): string {
	switch (source) {
		case "ac":
			return "电源供电";
		case "battery":
			return "电池供电";
		default:
			return "未知（拿不到电源状态）";
	}
}

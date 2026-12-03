import { requireNode } from "./electron";

/**
 * 原生摄像头 helper（native/lookaway-camera.swift 编译出来的 bin/lookaway-camera）。
 *
 * 为什么需要它：Obsidian 的 Chromium 采集管线在 macOS 上会给出"活着的轨道 + 零帧"，
 * 摄像头指示灯都不亮。这个 helper 直接用 AVFoundation 抓帧、Vision 做人脸关键点，
 * 完全绕开 Electron 的媒体栈。也顺带比 FaceDetector + 亮度启发式准得多。
 */

export interface NativeCameraResult {
	ok: boolean;
	frames: number;
	faceRatio: number;
	distanceCm: number | null;
	blinksPerMin: number | null;
	/** 实际数到的眨眼次数，窗口太短时只有这个有意义 */
	blinkCount?: number;
	/** 计入眨眼的采样窗口（秒），blinksPerMin 的真实分母 */
	blinkWindowSec?: number;
	/** 每次眨眼的时间戳（相对采样开始，秒）：调试用，能看出是"数错了"还是"没数到" */
	blinkEvents?: number[];
	/** 越过阈值的总帧数：信号很脏（一直在跳）时这个值会很大 */
	dipFrames?: number;
	/** helper 自己（IOKit）看到的电源状态：ac / battery / unknown */
	power?: string;
	seconds: number;
	device?: string;
	hfov?: number;
	earMedian?: number;
	contrastMedian?: number;
	darkRatioMedian?: number;
	/** helper 看到的系统授权状态：authorized / denied / denied-by-user / notDetermined / restricted */
	authStatus?: string;
	error?: string;
}

export interface NativeCameraDevice {
	id: string;
	name: string;
}

interface RunResult {
	code: number | null;
	stdout: string;
	stderr: string;
}

function pluginBase(vaultBasePath: string, manifestDir: string | undefined, configDir: string): string {
	// 配置目录可能被用户改成其它名字（`.obsidian` 只是默认），所以由调用方传入 vault.configDir
	const dir = (manifestDir || `${configDir}/plugins/look-away`).replace(/^\/+|\/+$/g, "");
	const base = vaultBasePath.replace(/\/+$/, "");
	return `${base}/${dir}`;
}

/** 插件目录 → helper 可执行文件路径（manifest.dir 是相对 vault 的路径） */
export function resolveHelperPath(vaultBasePath: string, manifestDir: string | undefined, configDir: string): string {
	return `${pluginBase(vaultBasePath, manifestDir, configDir)}/bin/lookaway-camera`;
}

/** 插件目录 → .app bundle 路径（优先用它：TCC 才能正确归属） */
export function resolveBundlePath(vaultBasePath: string, manifestDir: string | undefined, configDir: string): string {
	return `${pluginBase(vaultBasePath, manifestDir, configDir)}/bin/LookAwayCamera.app`;
}

export function helperExists(path: string): boolean {
	const fs = requireNode("fs");
	try {
		if (typeof fs?.existsSync !== "function") return false;
		if (!fs.existsSync(path)) return false;
		const stat = fs.statSync?.(path);
		return !stat || (stat.mode & 0o111) !== 0;
	} catch {
		return false;
	}
}

function runHelper(path: string, args: string[], timeoutMs: number): Promise<RunResult> {
	return new Promise((resolve) => {
		const cp = requireNode("child_process");
		if (typeof cp?.spawn !== "function") {
			resolve({ code: null, stdout: "", stderr: "当前环境没有 child_process" });
			return;
		}

		let stdout = "";
		let stderr = "";
		let done = false;

		let child: any;
		try {
			child = cp.spawn(path, args, { stdio: ["ignore", "pipe", "pipe"] });
		} catch (err) {
			resolve({ code: null, stdout: "", stderr: `启动失败：${String(err)}` });
			return;
		}

		const timer = window.setTimeout(() => {
			if (done) return;
			try {
				child.kill?.("SIGKILL");
			} catch {
				/* 忽略 */
			}
		}, timeoutMs);

		const finish = (code: number | null) => {
			if (done) return;
			done = true;
			window.clearTimeout(timer);
			resolve({ code, stdout, stderr });
		};

		child.stdout?.on?.("data", (chunk: any) => {
			stdout += String(chunk);
		});
		child.stderr?.on?.("data", (chunk: any) => {
			stderr += String(chunk);
		});
		child.on?.("error", (err: any) => {
			stderr += String(err);
			finish(null);
		});
		child.on?.("close", (code: number | null) => finish(code));
	});
}

/** helper 会往 stdout 打一行 JSON；Vision 的日志走 stderr，不干扰解析 */
export function parseHelperOutput(stdout: string): Record<string, unknown> | null {
	const lines = stdout
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.startsWith("{") && line.endsWith("}"));
	if (lines.length === 0) return null;
	try {
		return JSON.parse(lines[lines.length - 1]);
	} catch {
		return null;
	}
}

/** JSON 里的数字数组（眨眼时间戳）；类型不对就当没有 */
export function parseNumberArray(raw: unknown): number[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const values = raw.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
	return values.length > 0 ? values : undefined;
}

export async function probeHelper(
	path: string,
): Promise<{ ok: boolean; version?: string; power?: string; error?: string }> {
	if (!helperExists(path)) return { ok: false, error: "没找到 helper 可执行文件" };
	const result = await runHelper(path, ["--version"], 5000);
	const parsed = parseHelperOutput(result.stdout);
	if (!parsed) return { ok: false, error: result.stderr.trim().slice(0, 200) || "helper 没有输出" };
	return {
		ok: true,
		version: typeof parsed.version === "string" ? parsed.version : "?",
		power: typeof parsed.power === "string" ? parsed.power : undefined,
	};
}

function emptyNativeResult(error: string): NativeCameraResult {
	return { ok: false, frames: 0, faceRatio: 0, distanceCm: null, blinksPerMin: null, seconds: 0, error };
}
/**
 * 用 `open` 启动 .app bundle 采样。
 *
 * 为什么不用 spawn：Obsidian 的 Renderer/Plugin helper 没有 NSCameraUsageDescription，
 * 子进程的责任进程是它 → TCC 静默拒绝，连弹窗都不给，系统设置里也看不到 Obsidian。
 * 用 open 启动 bundle 时，bundle 自己就是责任进程，权限会正常弹窗并记在它名下。
 */
async function sampleViaBundle(
	bundlePath: string,
	options: { seconds: number; deviceId?: string; snapshotPath?: string; requireAC?: boolean },
): Promise<NativeCameraResult> {
	const os = requireNode("os");
	const fs = requireNode("fs");
	const cp = requireNode("child_process");
	if (typeof cp?.execFile !== "function" || typeof fs?.readFileSync !== "function") {
		return emptyNativeResult("当前环境没有 child_process / fs");
	}

	const seconds = Math.max(1, Math.min(60, Math.round(options.seconds)));
	const outPath = `${os.tmpdir()}/lookaway-camera-${Date.now()}-${Math.floor(Math.random() * 1e6)}.json`;
	const args = ["-n", "-g", "-W", "-a", bundlePath, "--args", "--duration", String(seconds), "--out", outPath];
	if (options.requireAC) args.push("--require-ac");
	if (options.deviceId?.trim()) args.push("--device", options.deviceId.trim());
	if (options.snapshotPath) args.push("--snapshot", options.snapshotPath);

	const timeoutMs = (seconds + 20) * 1000;
	try {
		await new Promise<void>((resolve) => {
			try {
				const child = cp.execFile("/usr/bin/open", args, { timeout: timeoutMs }, () => resolve());
				child?.on?.("error", () => resolve());
			} catch {
				resolve();
			}
		});

		if (!fs.existsSync(outPath)) {
			return emptyNativeResult("helper 没有写出结果（可能被 Gatekeeper 拦下，或权限弹窗还没处理）");
		}
		const parsed = parseHelperOutput(fs.readFileSync(outPath, "utf8"));
		try {
			fs.unlinkSync(outPath);
		} catch {
			/* 忽略 */
		}
		if (!parsed) return emptyNativeResult("helper 输出的 JSON 解析失败");
		return {
			ok: parsed.ok === true,
			frames: Number(parsed.frames) || 0,
			faceRatio: Number(parsed.faceRatio) || 0,
			distanceCm: typeof parsed.distanceCm === "number" ? parsed.distanceCm : null,
			blinksPerMin: typeof parsed.blinksPerMin === "number" ? parsed.blinksPerMin : null,
			blinkCount: typeof parsed.blinkCount === "number" ? parsed.blinkCount : undefined,
			blinkWindowSec: typeof parsed.blinkWindowSec === "number" ? parsed.blinkWindowSec : undefined,
			blinkEvents: parseNumberArray(parsed.blinkEvents),
			dipFrames: typeof parsed.dipFrames === "number" ? parsed.dipFrames : undefined,
			seconds: Number(parsed.seconds) || 0,
			device: typeof parsed.device === "string" ? parsed.device : undefined,
			hfov: typeof parsed.hfov === "number" ? parsed.hfov : undefined,
			earMedian: typeof parsed.earMedian === "number" ? parsed.earMedian : undefined,
			contrastMedian: typeof parsed.contrastMedian === "number" ? parsed.contrastMedian : undefined,
			darkRatioMedian: typeof parsed.darkRatioMedian === "number" ? parsed.darkRatioMedian : undefined,
			authStatus: typeof parsed.authStatus === "string" ? parsed.authStatus : undefined,
			power: typeof parsed.power === "string" ? parsed.power : undefined,
			error: typeof parsed.error === "string" ? parsed.error : undefined,
		};
	} catch (err) {
		return emptyNativeResult(`启动 bundle 失败：${String(err)}`);
	}
}

/** 采样窗口结束前把 helper 杀掉（拔电源时要立刻灭掉指示灯） */
export function killNativeHelper(): boolean {
	const cp = requireNode("child_process");
	if (typeof cp?.execFile !== "function") return false;
	// bundle 启动的进程命令行是 .../LookAwayCamera.app/Contents/MacOS/lookaway-camera
	// 直接 spawn 的则是 .../bin/lookaway-camera；两个模式都杀掉
	const patterns = ["LookAwayCamera.app/Contents/MacOS/lookaway-camera", "bin/lookaway-camera --duration"];
	let killed = false;
	for (const pattern of patterns) {
		try {
			cp.execFile("/usr/bin/pkill", ["-f", pattern], () => undefined);
			killed = true;
		} catch {
			/* pkill 不在就放弃：进程会自己跑完 duration */
		}
	}
	return killed;
}

/** 采集一次（优先走 .app bundle，其次直接 spawn 可执行文件） */
export async function sampleNative(
	path: string,
	options: { seconds: number; deviceId?: string; bundlePath?: string; snapshotPath?: string; requireAC?: boolean },
): Promise<NativeCameraResult> {
	if (options.bundlePath && helperExists(options.bundlePath)) {
		return sampleViaBundle(options.bundlePath, options);
	}

	const seconds = Math.max(1, Math.min(60, Math.round(options.seconds)));
	const timeoutMs = (seconds + 15) * 1000;
	const args = ["--duration", String(seconds)];
	if (options.requireAC) args.push("--require-ac");
	if (options.deviceId?.trim()) args.push("--device", options.deviceId.trim());
	if (options.snapshotPath) args.push("--snapshot", options.snapshotPath);

	const result = await runHelper(path, args, timeoutMs);
	const parsed = parseHelperOutput(result.stdout);
	if (!parsed) {
		return {
			ok: false,
			frames: 0,
			faceRatio: 0,
			distanceCm: null,
			blinksPerMin: null,
			seconds: 0,
			error: result.stderr.trim().split("\n").pop()?.slice(0, 200) || "helper 没有输出 JSON",
		};
	}

	return {
		ok: parsed.ok === true,
		frames: Number(parsed.frames) || 0,
		faceRatio: Number(parsed.faceRatio) || 0,
		distanceCm: typeof parsed.distanceCm === "number" ? parsed.distanceCm : null,
		blinksPerMin: typeof parsed.blinksPerMin === "number" ? parsed.blinksPerMin : null,
		blinkCount: typeof parsed.blinkCount === "number" ? parsed.blinkCount : undefined,
		blinkWindowSec: typeof parsed.blinkWindowSec === "number" ? parsed.blinkWindowSec : undefined,
		blinkEvents: parseNumberArray(parsed.blinkEvents),
		dipFrames: typeof parsed.dipFrames === "number" ? parsed.dipFrames : undefined,
		seconds: Number(parsed.seconds) || 0,
		device: typeof parsed.device === "string" ? parsed.device : undefined,
		hfov: typeof parsed.hfov === "number" ? parsed.hfov : undefined,
		earMedian: typeof parsed.earMedian === "number" ? parsed.earMedian : undefined,
		authStatus: typeof parsed.authStatus === "string" ? parsed.authStatus : undefined,
		power: typeof parsed.power === "string" ? parsed.power : undefined,
		error: typeof parsed.error === "string" ? parsed.error : undefined,
	};
}

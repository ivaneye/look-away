import { Menu, Notice, Platform, Plugin } from "obsidian";
import { CameraMonitor, faceDetectorLaunchHint, listCameras, probeCameraSupport, queryCameraPermission } from "./camera";
import { requireNode } from "./electron";
import { hasNativeSource, installTargets } from "./distribution";
import type { InstallState, InstallTargets } from "./distribution";
import { helperExists, killNativeHelper, probeHelper, resolveBundlePath, resolveHelperPath, sampleNative } from "./native-camera";
import type { NativeCameraResult } from "./native-camera";
import type { CameraFinding } from "./camera";
import { emptyCounters, tick as tickEngine } from "./core";
import type { Counters, ReminderReason, TickResult } from "./core";
import {
	channelLabel,
	describeNotificationSupport,
	ensureNotificationPermission,
	focusAppWindow,
	systemNotify,
} from "./notify";
import type { NotifyOutcome } from "./notify";
import { closeOverlay, isOverlayOpen, reminderTitle, showEyeRestOverlay } from "./overlay";
import { ScreenStateMonitor } from "./screen";
import type { ProbeMode } from "./screen";
import { DEFAULT_SETTINGS, mergeSettings } from "./settings";
import type { LookAwaySettings } from "./settings";
import { LookAwaySettingTab } from "./settings-tab";
import { describeFocus, readFocusState } from "./focus";
import { detectPresentation } from "./interop";
import { appendRestRecord } from "./journal";
import { DisplayMirrors, mirrorsSupported } from "./multi-overlay";
import { describePower, evaluateCameraGate, powerViaLabel, readPowerProbe, readPowerSource } from "./power";
import type { CameraGateDecision } from "./power";
import { describeSoundSupport, playChime, primeAudio, soundChannelLabel } from "./sound";
import type { SoundOutcome } from "./sound";

interface PersistedCounters {
	obsidianSec: number;
	screenSec: number;
	savedAt: number;
}

/** 一天的记录：提醒了几次、完成几次、跳过几次（key 是本地日期 YYYY-MM-DD） */
interface DailyRecord {
	key: string;
	fired: number;
	completed: number;
	skipped: number;
}

interface PersistedData {
	settings?: Partial<LookAwaySettings>;
	counters?: PersistedCounters;
	/** 旧格式，只在迁移时读 */
	today?: { key: string; count: number };
	daily?: DailyRecord[];
}

/** 重启后多久以内还接着上次的计时，超过就重头开始 */
const RESUME_WINDOW_MS = 5 * 60_000;
const SAVE_DELAY_MS = 3_000;
const SNOOZE_MS = 10 * 60_000;
/** 停手多久算「没在打字」 */
const TYPING_PAUSE_MS = 3_000;
/** 打字中最多推迟这么久，别一直不提醒 */
const DEFER_MAX_MS = 2 * 60_000;
/** 跳过之后下次提醒的间隔缩放（惩罚） */
const SKIP_TIGHTEN_SCALE = 0.7;
/** 每日记录保留天数 */
const DAILY_KEEP_DAYS = 21;

export default class LookAwayPlugin extends Plugin {
	settings: LookAwaySettings = { ...DEFAULT_SETTINGS };
	counters: Counters = emptyCounters();

	readonly screen = new ScreenStateMonitor();

	/** 最近的每日记录（升序，最多 DAILY_KEEP_DAYS 条） */
	daily: DailyRecord[] = [];

	private lastTickMs = 0;
	private snoozeUntil = 0;
	/** 最近一次键鼠输入的时间，用来判断「是不是正在打字」 */
	private lastInputAt = 0;
	/** 因为正在打字而被推迟的提醒 */
	private pendingFire: ReminderReason | null = null;
	private deferDeadline = 0;
	/** 跳过会让下次间隔缩短，完成一次就恢复正常 */
	private thresholdScale = 1;
	private unloading = false;
	private readonly mirrors = new DisplayMirrors();
	readonly camera = new CameraMonitor();
	/** 上次摄像头采样 / 上次摄像头提醒的时间戳 */
	private lastCameraSampleAt = 0;
	private lastCameraWarnAt = 0;
	/** 采样互斥（原生 helper 跑在子进程里，CameraMonitor 的 running 看不到） */
	private cameraBusy = false;
	/** 最近一次采样结果，设置页和诊断要显示 */
	lastCameraFinding: CameraFinding | null = null;
	/** 最近一次查询到的系统摄像头授权状态 */
	lastCameraPermission: string | null = null;
	/** 最近一次枚举到的摄像头列表（授权后才拿得到名字） */
	lastCameras: Array<{ id: string; label: string }> = [];
	/** 原生 helper 的探测结果（路径 / 版本 / 错误） */
	lastNativeHelper: { path: string; ok: boolean; version?: string; power?: string; error?: string } | null = null;
	/** 最近一次原生采样的原始结果 */
	lastNativeSample: NativeCameraResult | null = null;
	/** helper 报告的摄像头授权状态 */
	lastNativeAuthStatus: string | null = null;
	/** 「现在能不能开摄像头」的最近一次判定（诊断面板 / 设置页显示） */
	lastCameraGate: CameraGateDecision | null = null;
	/** 真正开过摄像头的时刻 + 当时的门槛理由：跟指示灯亮的时间对得上 */
	lastCameraAt = 0;
	private lastCameraAtGate = "";
	/** 采样中途被拔电源掐断时记下原因，结果不再当成有效数据 */
	private cameraAbortReason: string | null = null;
	private lastCameraPowerCheckAt = 0;
	/** 门槛探测的节流时间：不能每秒 fork 一次 pmset */
	private lastCameraGateAt = 0;
	/** 多屏镜像的最近一次结果，诊断面板要显示 */
	lastMirror: { ok: boolean; count: number; reason?: string } = { ok: false, count: 0, reason: "还没用过" };
	/** 最近一次提醒的上下文，写日记时用 */
	private lastRestSeconds = 0;
	private lastRestDetail = "";
	private lastFiredAt = 0;
	private statusBarEl: HTMLElement | null = null;
	private saveTimer: number | null = null;
	private dirty = false;
	/** 上次系统通知的结果，诊断面板要显示 */
	lastNotify: NotifyOutcome = { sent: false, channel: "none", reason: "还没发过", attempts: [] };
	/** 上次提示音的结果，诊断面板要显示 */
	lastSound: SoundOutcome = { played: false, channel: "none", reason: "还没播过" };
	private notifyBlockedWarned = false;

	async onload(): Promise<void> {
		await this.loadPluginData();
		this.screen.init((why) => this.onSystemRest(why));
		if (Platform.isDesktopApp) ensureNotificationPermission();

		// 记录输入时刻：既给「打字中推迟提醒」用，也顺手唤醒 AudioContext
		const onInput = () => {
			this.lastInputAt = Date.now();
			primeAudio();
		};
		this.registerDomEvent(activeDocument, "pointerdown", onInput, true);
		this.registerDomEvent(activeDocument, "keydown", onInput, true);

		this.statusBarEl = this.addStatusBarItem();
		this.statusBarEl.addClass("lookaway-status");
		this.registerDomEvent(this.statusBarEl, "click", (evt) => this.showMenu(evt));

		this.addCommand({
			id: "rest-now",
			name: "立即远眺",
			callback: () => {
				this.resetCounters();
				this.fireReminder("obsidian", true);
			},
		});
		this.addCommand({
			id: "reset-counters",
			name: "重置两个计时",
			callback: () => {
				this.resetCounters();
				new Notice("👀 两个计时已清零");
			},
		});
		this.addCommand({
			id: "snooze",
			name: `延后 ${SNOOZE_MS / 60_000} 分钟提醒`,
			callback: () => this.snooze(SNOOZE_MS),
		});
		this.addCommand({
			id: "toggle",
			name: "开启 / 暂停护眼提醒",
			callback: () => void this.toggleEnabled(),
		});
		this.addCommand({
			id: "test-reminder",
			name: "发送一条测试提醒",
			callback: () => this.fireReminder(this.pickTestReason(), true),
		});
		this.addCommand({
			id: "test-system-notify",
			name: "只测系统通知（不弹浮层）",
			callback: () => this.testSystemNotify(),
		});

		this.addSettingTab(new LookAwaySettingTab(this.app, this));

		this.lastTickMs = Date.now();
		// 摄像头：从"现在"开始算间隔，避免刚加载/刚开关就立刻亮灯
		this.lastCameraSampleAt = Date.now();
		void this.refreshNativeHelper();
		this.registerInterval(window.setInterval(() => this.tick(), 1000));
		this.updateStatusBar();

		if (!Platform.isDesktopApp) {
			console.debug("[look-away] 移动端：仅统计 Obsidian 前台时长，屏幕计时不可用");
		}
	}

	onunload(): void {
		// 卸载时关浮层不算「用户跳过」
		this.unloading = true;
		this.mirrors.close();
		this.camera.stop();
		this.flushSave();
		this.screen.destroy();
		if (isOverlayOpen()) closeOverlay(false);
		this.statusBarEl = null;
	}

	// ---------------------------------------------------------------- 计时

	private tick(): void {
		const now = Date.now();
		const lastTickMs = this.lastTickMs;
		this.lastTickMs = now;

		if (!this.settings.enabled || now < this.snoozeUntil) {
			this.updateStatusBar();
			return;
		}

		// 演示中 / 专注模式下：清零并暂停，别在投屏和开会时弹遮罩
		const pause = this.pauseReason();
		if (pause) {
			if (this.hasProgress()) {
				this.counters = emptyCounters();
				this.scheduleSave();
			}
			this.updateStatusBar();
			return;
		}

		// 摄像头采样（电源门控 + 间隔控制都在里面）
		this.maybeRunCamera(now);
		// 已经开始的那一次采样：拔了电源要立刻掐掉，别让指示灯亮完 20 秒
		this.cameraPowerWatch(now);

		// 之前因为「正在打字」推迟掉的提醒，等停手了再弹
		this.resolvePendingFire(now);

		const sample = this.screen.read();
		const idleSec = sample.idleSec;

		// 人已经离开够久，眼睛算休息过了：静默清零，不提醒
		if (idleSec !== null && idleSec >= this.settings.idleResetSeconds && this.hasProgress()) {
			this.counters = emptyCounters();
			this.updateStatusBar();
			this.scheduleSave();
			return;
		}

		const obsidianActive = activeDocument.hasFocus() && activeDocument.visibilityState === "visible";
		// 桌面才有「屏幕」这个概念；移动端窗口不在前台时不该继续累计
		const screenActive = Platform.isDesktopApp
			? idleSec === null || idleSec < this.settings.idlePauseSeconds
			: false;

		const result: TickResult = tickEngine(this.counters, {
			nowMs: now,
			lastTickMs,
			obsidianActive,
			screenActive,
			sharedReset: this.settings.sharedReset,
			limits: {
				obsidianLimitSec: this.obsidianLimitSec(),
				screenLimitSec: this.screenLimitSec(),
			},
		});

		this.counters = result.counters;
		if (result.fired) this.handleFired(result.fired, now);

		this.updateStatusBar();
		this.scheduleSave();
	}

	/** 跳过后间隔缩短，完成一次恢复正常 */
	private obsidianLimitSec(): number {
		return Math.max(1, Math.round(this.settings.obsidianMinutes * 60 * this.thresholdScale));
	}

	private screenLimitSec(): number {
		return Math.max(1, Math.round(this.settings.screenMinutes * 60 * this.thresholdScale));
	}

	/** 摄像头采样：只在需要时开，采完立刻关 */
	private maybeRunCamera(now: number): void {
		if (!this.settings.cameraEnabled) return;
		if (this.cameraBusy || this.camera.isRunning()) return;

		const intervalMs = this.settings.cameraSampleIntervalSec * 1000;
		if (now - this.lastCameraSampleAt < intervalMs) return;

		// 电源门槛必须实时探（绕缓存）：缓存可能是拔电之前填的。
		// 但只有"真该采样了"才探，且有 30 秒节流，否则电池上会每秒 fork 一次 pmset。
		if (now - this.lastCameraGateAt < 30_000) return;
		this.lastCameraGateAt = now;
		const gate = this.cameraGate(false);
		if (!gate.allowed) return;

		this.lastCameraSampleAt = now;
		void this.runCameraSample();
	}

	/**
	 * 「现在能不能开摄像头」。
	 * 所有会亮指示灯的地方（定时采样 / 测一次 / 存调试图 / 单独运行 helper）都过这里，
	 * 否则"没插电不开摄像头"的承诺就会被手动入口绕过去。
	 */
	cameraGate(manual: boolean): CameraGateDecision {
		const gate = evaluateCameraGate({
			enabled: this.settings.cameraEnabled,
			onlyOnPower: this.settings.cameraOnlyOnPower,
			manual,
			// manual 也照样实时探：用户想看数字时才最需要真实状态
			probe: readPowerProbe(Date.now(), true),
		});
		this.lastCameraGate = gate;
		return gate;
	}

	/** 被电源门槛拦住时的统一结果（失败可见：把原因带出去） */
	private cameraBlockedFinding(reason: string): CameraFinding {
		return {
			ok: false,
			frames: 0,
			faceRatio: 0,
			distanceCm: null,
			blinksPerMin: null,
			blinkCount: 0,
			blinkWindowSec: null,
			seconds: 0,
			support: probeCameraSupport(),
			reason,
		};
	}

	/**
	 * 拔电源看门狗。
	 *
	 * 采样时长默认 20 秒，中途拔电如果不管，指示灯会一直亮到这次采样结束。
	 * 每 5 秒硬探一次电源（绕缓存），一旦不是 AC 就立刻收手。
	 */
	private cameraPowerWatch(now: number): void {
		if (!this.settings.cameraEnabled || !this.settings.cameraOnlyOnPower) return;
		if (!this.cameraBusy && !this.camera.isRunning()) return;
		if (now - this.lastCameraPowerCheckAt < 5000) return;
		this.lastCameraPowerCheckAt = now;

		// 这里绕缓存：采样中途拔电要尽快发现，不能等 15 秒缓存过期
		const probe = readPowerProbe(now, true);
		if (probe.source === "ac") return;
		const reason = `${
			probe.source === "battery" ? "电源已断开（电池供电）" : "拿不到电源状态"
		}，立刻停止采样（${powerViaLabel(probe.via)}）`;
		console.debug(`[look-away] ${reason}`);
		this.cameraAbortReason = reason;
		this.lastCameraGate = { allowed: false, reason, probe };
		this.camera.stop();
		killNativeHelper();
	}

	/** 插件目录（绝对路径） */
	pluginDir(): string | null {
		const adapter = this.app.vault.adapter as any;
		const base = typeof adapter?.getBasePath === "function" ? adapter.getBasePath() : null;
		if (!base) return null;
		const dir = (this.manifest.dir ?? `${this.app.vault.configDir}/plugins/look-away`).replace(/^\/+|\/+$/g, "");
		return `${base.replace(/\/+$/, "")}/${dir}`;
	}

	/** bin 目录等安装位置 */
	installTargets(): InstallTargets | null {
		const dir = this.pluginDir();
		return dir ? installTargets(dir) : null;
	}

	/**
	 * 原生组件的安装状态：
	 *   installed       —— 有可用的 bundle / 可执行文件
	 *   dev             —— 没装，但目录里有 swift 源码（本地开发，自己编译即可）
	 *   release-missing —— 没装也没源码（社区安装版，需要去 GitHub 下载）
	 */
	helperInstallState(): InstallState {
		const targets = this.installTargets();
		if (targets && (helperExists(targets.bundle) || helperExists(targets.binary))) return "installed";
		const fs = requireNode("fs");
		const dir = this.pluginDir();
		if (!dir || typeof fs?.existsSync !== "function") return "dev";
		return hasNativeSource(dir, (path: string) => fs.existsSync(path)) ? "dev" : "release-missing";
	}

	/** 原生 helper 的 .app bundle 路径（优先用它启动，TCC 归属才正确） */
	cameraBundlePath(): string | null {
		const adapter = this.app.vault.adapter as any;
		const base = typeof adapter?.getBasePath === "function" ? adapter.getBasePath() : null;
		if (!base) return null;
		return resolveBundlePath(base, this.manifest.dir, this.app.vault.configDir);
	}

	/** 原生 helper 的绝对路径（拿不到返回 null） */
	cameraHelperPath(): string | null {
		const adapter = this.app.vault.adapter as any;
		const base = typeof adapter?.getBasePath === "function" ? adapter.getBasePath() : null;
		if (!base) return null;
		return resolveHelperPath(base, this.manifest.dir, this.app.vault.configDir);
	}

	/** 探测（并缓存）原生 helper 状态 */
	async refreshNativeHelper(): Promise<{ path: string; ok: boolean; version?: string; power?: string; error?: string }> {
		const path = this.cameraHelperPath();
		if (!path) {
			this.lastNativeHelper = { path: "", ok: false, error: "拿不到插件目录" };
			return this.lastNativeHelper;
		}
		if (!helperExists(path)) {
			this.lastNativeHelper = { path, ok: false, error: "还没编译（npm run build:camera）" };
			return this.lastNativeHelper;
		}
		const probe = await probeHelper(path);
		this.lastNativeHelper = { path, ...probe };
		return this.lastNativeHelper;
	}

	/** 当前该不该走原生 helper */
	private shouldUseNative(): boolean {
		const mode = this.settings.cameraSource;
		if (mode === "web") return false;
		if (mode === "native") return true;
		return this.lastNativeHelper?.ok === true;
	}

	/** 原生采样：helper 自己抓 N 秒、算完打印 JSON */
	private async sampleWithNative(path: string): Promise<CameraFinding> {
		const seconds = this.settings.cameraSampleSeconds;
		const bundlePath = this.cameraBundlePath();
	const result = await sampleNative(path, {
			seconds,
			deviceId: this.settings.cameraDeviceId,
			bundlePath: bundlePath && helperExists(bundlePath) ? bundlePath : undefined,
			// 硬保险：helper 自己问 IOKit，电池上直接拒绝开摄像头（不依赖插件侧判断）
			requireAC: this.settings.cameraOnlyOnPower,
		});
		this.lastNativeSample = result;
		this.lastNativeAuthStatus = result.authStatus ?? null;

		// 中途被拔电源掐断：helper 没写完 --out，结果不能当有效数据
		if (this.cameraAbortReason) {
			return {
				ok: false,
				frames: 0,
				faceRatio: 0,
				distanceCm: null,
				blinksPerMin: null,
				blinkCount: 0,
				blinkWindowSec: null,
				seconds: 0,
				support: probeCameraSupport(),
				device: result.device,
				reason: this.cameraAbortReason,
			};
		}

		return {
			ok: result.ok,
			frames: result.frames,
			faceRatio: result.faceRatio,
			distanceCm: result.distanceCm,
			blinksPerMin: result.blinksPerMin,
			blinkCount: result.blinkCount ?? 0,
			blinkWindowSec: result.blinkWindowSec ?? null,
			seconds: result.seconds,
			support: probeCameraSupport(),
			source: `原生 helper（AVFoundation + Vision${result.hfov ? `，hfov ${Math.round(result.hfov)}°` : ""}）`,
			device: result.device,
			reason: result.ok ? undefined : result.error,
		};
	}

	/** 采一次样，然后决定要不要提醒 */
	async runCameraSample(previewEl?: HTMLElement): Promise<CameraFinding> {
		// 最后的兜底门槛：以后新加的调用方漏写了 cameraGate()，也不会把摄像头打开
		const gate = this.cameraGate(Boolean(previewEl));
		if (!gate.allowed) {
			return this.cameraBlockedFinding(gate.reason);
		}
		this.lastCameraAt = Date.now();
		this.lastCameraAtGate = gate.reason;
		if (this.cameraBusy) {
			return {
				ok: false,
				frames: 0,
				faceRatio: 0,
				distanceCm: null,
				blinksPerMin: null,
				blinkCount: 0,
				blinkWindowSec: null,
				seconds: 0,
				support: probeCameraSupport(),
				reason: "上一次采样还没结束",
			};
		}

		this.cameraBusy = true;
		this.cameraAbortReason = null;
		try {
			return await this.sampleInternal(previewEl);
		} finally {
			this.cameraBusy = false;
		}
	}

	private async sampleInternal(previewEl?: HTMLElement): Promise<CameraFinding> {
		let finding: CameraFinding;

		if (this.shouldUseNative()) {
			const path = this.cameraHelperPath();
			const helper = this.lastNativeHelper;
			if (!path || !helper?.ok) {
				finding = {
					ok: false,
					frames: 0,
					faceRatio: 0,
					distanceCm: null,
					blinksPerMin: null,
					blinkCount: 0,
					blinkWindowSec: null,
					seconds: 0,
					support: probeCameraSupport(),
					reason: `原生 helper 不可用：${helper?.error ?? "未编译"}。先跑 npm run build:camera，或在设置里把抓帧来源改成「仅浏览器 API」`,
				};
			} else {
				finding = await this.sampleWithNative(path);
			}
		} else {
			finding = await this.camera.sample({
				seconds: previewEl ? Math.max(3, this.settings.cameraSampleSeconds) : this.settings.cameraSampleSeconds,
				previewEl,
				deviceId: this.settings.cameraDeviceId,
				// 手动测试优先级最高：后台正在采就直接接管
				force: Boolean(previewEl),
			});
		}

		this.lastCameraFinding = finding;

		// 浏览器路线也可能被电源看门狗中途停掉：结果同样不能用
		if (this.cameraAbortReason) {
			const aborted: CameraFinding = { ...finding, ok: false, reason: this.cameraAbortReason };
			this.lastCameraFinding = aborted;
			return aborted;
		}

		if (!finding.ok) {
			if (finding.reason) console.debug(`[look-away] 摄像头采样失败：${finding.reason}`);
			return finding;
		}

		this.evaluateCameraFinding(finding);
		return finding;
	}

	/** 距离过近 / 眨眼过少 → 提醒（带冷却） */
	private evaluateCameraFinding(finding: CameraFinding): void {
		if (finding.faceRatio < 0.3) return; // 人不在画面里，别误报

		const tooClose = finding.distanceCm !== null && finding.distanceCm < this.settings.cameraDistanceCm;
		const blinkLow =
			this.settings.cameraBlinkCheck &&
			finding.blinksPerMin !== null &&
			finding.blinksPerMin < this.settings.cameraBlinksPerMin;
		if (!tooClose && !blinkLow) return;

		const now = Date.now();
		if (now - this.lastCameraWarnAt < this.settings.cameraCooldownSec * 1000) return;
		this.lastCameraWarnAt = now;

		const parts: string[] = [];
		if (tooClose && finding.distanceCm !== null) parts.push(`离屏幕太近（约 ${Math.round(finding.distanceCm)} cm）`);
		if (blinkLow && finding.blinksPerMin !== null) parts.push(`眨眼偏少（约 ${Math.round(finding.blinksPerMin)} 次/分）`);

		const text = parts.join("；");

		new Notice(`📷 ${text}`, 10000);
		if (this.settings.systemNotification) {
			systemNotify({
				title: "Look Away 护眼提醒",
				body: `${text}。`,
				silent: !this.settings.playSound,
				keepOnScreen: Platform.isWin || Platform.isLinux,
			});
		}
		if (this.settings.playSound) void this.playSound();
	}

	/** 设置页切开关时调用：关掉就立刻释放摄像头 */
	applyCameraEnabled(enabled: boolean): void {
		if (!enabled) {
			this.camera.stop();
			return;
		}
		this.lastCameraSampleAt = Date.now();
	}

	/**
	 * 单独把 bundle 跑一次，用来让 macOS 把摄像头权限批给它。
	 * 有些环境下由 Obsidian 间接启动时 TCC 不会弹窗，先手动跑一次最省事。
	 */
	launchHelperForAuth(): boolean {
		const gate = this.cameraGate(true);
		if (!gate.allowed) {
			new Notice(`🚫 不开摄像头：${gate.reason}`, 12000);
			return false;
		}
		const bundle = this.cameraBundlePath();
		const cp = requireNode("child_process");
		if (!bundle || !helperExists(bundle) || typeof cp?.execFile !== "function") return false;
		const args = ["-n", "-a", bundle, "--args", "--duration", "3"];
		if (this.settings.cameraOnlyOnPower) args.push("--require-ac");
		try {
			cp.execFile("/usr/bin/open", args, () => undefined);
			return true;
		} catch {
			return false;
		}
	}

	/** 存一张调试图（带眼睛框），用来确认取景/关键点是否正常 */
	async snapshotForDebug(): Promise<string | null> {
		const gate = this.cameraGate(true);
		if (!gate.allowed) {
			new Notice(`🚫 不开摄像头：${gate.reason}`, 12000);
			return null;
		}
		const bundle = this.cameraBundlePath();
		const path = this.cameraHelperPath();
		if (!path) return null;
		const target = `${path.replace(/\/bin\/lookaway-camera$/, "")}/bin/debug-snapshot.png`;
		await sampleNative(path, {
			seconds: 3,
			deviceId: this.settings.cameraDeviceId,
			bundlePath: bundle && helperExists(bundle) ? bundle : undefined,
			snapshotPath: target,
			requireAC: this.settings.cameraOnlyOnPower,
		});
		return target;
	}

	/** 设置页「刷新列表」：只为了拿到设备名（授权后 label 才有值） */
	async refreshCameraDevices(): Promise<void> {
		this.lastCameraPermission = await queryCameraPermission();
		this.lastCameras = await listCameras();
	}

	/** 设置页「测试摄像头」：采一次并在预览区显示画面 */
	async testCamera(previewEl?: HTMLElement): Promise<void> {
		// 手动入口也要过电源门槛：用户要的是"没插电就别碰摄像头"
		const gate = this.cameraGate(true);
		if (!gate.allowed) {
			new Notice(`🚫 不开摄像头：${gate.reason}`, 15000);
			return;
		}
		await this.refreshNativeHelper();
		const nativeMode = this.shouldUseNative();
		if (nativeMode && previewEl) {
			previewEl.empty?.();
			previewEl.createDiv({ cls: "lookaway-diag-note", text: "原生 helper 模式下没有预览画面（抓帧在 helper 进程里完成）" });
		}
		const finding = await this.runCameraSample(nativeMode ? undefined : previewEl);
		this.lastCameraPermission = await queryCameraPermission();
		// 授权之后设备的 label 才有值，所以每次测完都刷新一遍设备列表
		this.lastCameras = await listCameras();
		if (!finding.ok) {
			const denied = /拒绝|denied|受限|restricted/i.test(finding.reason ?? "");
			const lines = [
				`❌ 摄像头不可用：${finding.reason ?? "没抓到帧（原因未知）"}`,
				denied
					? "修复：系统设置 → 隐私与安全性 → 摄像头 → 勾选 Obsidian；列表里没有 Obsidian 时先在终端跑\n" +
						"tccutil reset Camera md.obsidian\n然后重新点「测一次」，等系统弹窗出现再点允许"
					: null,
				finding.device ? `设备：${finding.device}` : null,
				`系统授权：${this.lastCameraPermission}`,
				finding.device?.includes("muted") || finding.device?.includes("未知")
					? "对话框里换个设备再试（默认可能是「连续互通相机」/iPhone 或虚拟摄像头）"
					: null,
			].filter(Boolean);
			new Notice(lines.join("\n"), 20000);
			return;
		}
		if (finding.faceRatio < 0.1) {
			new Notice(
				`⚠️ 采样到了（${finding.frames} 帧），但没检测到人脸 → 距离/眨眼都算不出来\n` +
					"检查：摄像头是否对着你的正脸、光线够不够、有没有被别的窗口挡住",
				18000,
			);
			return;
		}
		if (finding.distanceCm === null && (finding.blinkCount ?? 0) === 0) {
			new Notice(`⚠️ 摄像头通了（${finding.seconds.toFixed(1)}s / ${finding.frames} 帧），但${finding.reason ?? "检测不到数据"}`, 15000);
			return;
		}
		const distance = finding.distanceCm === null ? "未知" : `约 ${Math.round(finding.distanceCm)} cm`;
		const blinks = this.describeBlinks(finding);
		const native = this.lastNativeSample;
		const signals: string[] = [];
		if (native && (native.contrastMedian !== undefined || native.darkRatioMedian !== undefined)) {
			signals.push(`对比度 ${native.contrastMedian?.toFixed(1) ?? "—"}｜暗比 ${native.darkRatioMedian?.toFixed(3) ?? "—"}`);
		}
		// 眨眼时间戳 + 超阈帧数：能直接看出是"没数到"还是"数错了"
		if (native?.blinkEvents) {
			signals.push(`眨眼时刻 ${native.blinkEvents.map((t) => `${t.toFixed(1)}s`).join(" ")}`);
		} else if (native?.dipFrames !== undefined && native.dipFrames > 0) {
			signals.push(`信号越阈 ${native.dipFrames} 帧但都没落到合法眨眼（多半是头动/眼镜反光）`);
		}
		const extra = signals.length > 0 ? `\n${signals.join("｜")}` : "";
		new Notice(
			`📷 采样完成：距离${distance}，眨眼${blinks}\n` +
				`帧 ${finding.frames}，人脸占比 ${Math.round(finding.faceRatio * 100)}%${extra}\n` +
				`设备：${finding.device ?? "未知"}｜抓帧：${finding.source ?? "未知"}`,
			18000,
		);
	}

	/**
	 * 眨眼结果的统一文案。
	 *
	 * 为什么不直接显示率：率 = 整数次 × 60 / 窗口，窗口 5 秒时一档就是 12 次/分，
	 * 真实 15 次/分的人会被量成 "0 或 12"。窗口不够长时只报次数，不报率。
	 */
	describeBlinks(finding: CameraFinding): string {
		const count = finding.blinkCount ?? 0;
		const window = finding.blinkWindowSec ?? finding.seconds;
		if (finding.blinksPerMin === null) {
			if (window < 1) return "未知（没采到帧）";
			return `数到 ${count} 次（窗口只有 ${Math.round(window)} 秒，不换算成次/分）`;
		}
		return `约 ${Math.round(finding.blinksPerMin)} 次/分（${Math.round(window)} 秒内数到 ${count} 次）`;
	}

	/** 演示模式状态（OnePage / File Cooker / 自定义选择器） */
	presentationState(): { active: boolean; source: string | null } {
		if (!this.settings.pauseDuringPresentation) return { active: false, source: null };
		return detectPresentation(this.settings.presentationSelector);
	}

	focusState(): { active: boolean; reason?: string } {
		if (!this.settings.respectFocusMode) return { active: false };
		return readFocusState();
	}

	/** 诊断里的一句话抓帧来源说明 */
	describeCameraSource(): string {
		const mode = this.settings.cameraSource;
		const helper = this.lastNativeHelper;
		const helperText = helper?.ok
			? `原生 helper v${helper.version ?? "?"}`
			: `原生 helper 不可用（${helper?.error ?? "未探测"}）`;
		const launch = this.cameraBundlePath() && helperExists(this.cameraBundlePath()!) ? "open .app bundle" : "直接 spawn";
		const helperPower = this.lastNativeHelper?.power ?? "未知";
		return (
			`${mode} → ${this.shouldUseNative() ? `${helperText}（${launch}）` : "浏览器 API"}` +
			`；helper 看到的电源：${helperPower}；${helper?.path ?? ""}`
		);
	}

	/** 诊断里的一句话摄像头状态 */
	describeCamera(): string {
		const support = probeCameraSupport();
		const base = support.getUserMedia
			? support.faceDetector
				? "可用"
				: `可用但没有 FaceDetector（测不了距离/眨眼）；先退出 Obsidian 再执行 ${faceDetectorLaunchHint()}`
			: "不可用";
		const last = this.lastCameraFinding;
		if (!last) return `${base}；还没采样过`;
		if (!last.ok) return `${base}；上次采样失败：${last.reason ?? "未知"}`;
		const distance = last.distanceCm === null ? "—" : `${Math.round(last.distanceCm)}cm`;
		const blinks = last.blinksPerMin === null
			? `${last.blinkCount ?? 0} 次/${Math.round(last.blinkWindowSec ?? last.seconds)}s（窗口太短，不换算）`
			: `${Math.round(last.blinksPerMin)}/分（${last.blinkCount ?? 0} 次）`;
		const device = last.device ? `；设备：${last.device}` : "";
		const source = last.source ? `；抓帧：${last.source}` : "";
		return `${base}；上次：距离 ${distance}、眨眼 ${blinks}、人脸占比 ${Math.round(last.faceRatio * 100)}%${device}${source}`;
	}

	/** 设置页顶部概览用的一句话状态 */
	statusSummary(): string {
		if (!this.settings.enabled) return "已暂停";
		const pause = this.pauseReason();
		if (pause) return pause.replace(/，已暂停$|，稍后提醒$/, "");
		const remaining = this.snoozeUntil - Date.now();
		if (remaining > 0) return `延后中，${formatDuration(remaining / 1000)} 后恢复`;
		if (this.pendingFire) return "有一次提醒在等你停手";
		return "运行中";
	}

	/** 当前是否应该暂停（返回原因文案，没有就是 null） */
	private pauseReason(): string | null {
		const presentation = this.presentationState();
		if (presentation.active) return `📽️ ${presentation.source ?? "演示模式"}，已暂停`;
		const focus = this.focusState();
		if (focus.active) return "🔕 专注模式中，稍后提醒";
		return null;
	}

	/** 到点了：正在打字就先挂起，等停手 */
	private handleFired(reason: ReminderReason, now: number): void {
		if (this.settings.deferWhileTyping && now - this.lastInputAt < TYPING_PAUSE_MS) {
			this.pendingFire = reason;
			this.deferDeadline = now + DEFER_MAX_MS;
			console.debug("[look-away] 正在输入，提醒推迟到停手之后");
			return;
		}
		this.fireReminder(reason, false);
	}

	private resolvePendingFire(now: number): void {
		const reason = this.pendingFire;
		if (!reason) return;
		const stillTyping = now - this.lastInputAt < TYPING_PAUSE_MS;
		if (stillTyping && now < this.deferDeadline) return;
		this.pendingFire = null;
		this.deferDeadline = 0;
		this.fireReminder(reason, false);
	}

	hasProgress(): boolean {
		return this.counters.obsidianSec > 0 || this.counters.screenSec > 0;
	}

	resetCounters(): void {
		this.counters = emptyCounters();
		this.lastTickMs = Date.now();
		this.updateStatusBar();
		this.scheduleSave();
	}

	private onSystemRest(why: "lock-screen" | "suspend"): void {
		if (this.hasProgress()) {
			this.counters = emptyCounters();
			this.updateStatusBar();
			this.scheduleSave();
		}
		console.debug(`[look-away] ${why} → 计时清零`);
	}

	private snooze(ms: number): void {
		this.snoozeUntil = Date.now() + ms;
		this.lastTickMs = Date.now();
		new Notice(`👀 护眼提醒已延后 ${Math.round(ms / 60_000)} 分钟`);
		this.updateStatusBar();
	}

	async toggleEnabled(): Promise<void> {
		this.settings.enabled = !this.settings.enabled;
		this.lastTickMs = Date.now();
		await this.saveSettings();
		new Notice(this.settings.enabled ? "👀 护眼提醒已开启" : "👀 护眼提醒已暂停");
		this.updateStatusBar();
	}

	// ---------------------------------------------------------------- 提醒

	private pickTestReason(): ReminderReason {
		return this.settings.screenMinutes <= this.settings.obsidianMinutes ? "screen" : "obsidian";
	}

	private reasonDetail(reason: ReminderReason): string {
		const o = this.settings.obsidianMinutes;
		const s = this.settings.screenMinutes;
		switch (reason) {
			case "obsidian":
				return `在 Obsidian 里连续用了 ${o} 分钟`;
			case "screen":
				return `屏幕已经亮了 ${s} 分钟`;
			default:
				return `Obsidian ${o} 分钟 + 屏幕 ${s} 分钟，一起到点了`;
		}
	}

	fireReminder(reason: ReminderReason, isTest: boolean): void {
		const seconds = this.settings.countdownSeconds;
		const detail = this.reasonDetail(reason);

		// 计数器归零由调用方处理：自动触发时引擎已经按 sharedReset 规则清过了
		this.lastFiredAt = Date.now();
		if (!isTest) this.recordFired();

		new Notice(`👀 ${detail}，看向 6 米外 ${seconds} 秒`, 8000);

		// 系统通知自己带声音；它没响（关掉了 / 发不出去）就自己补一声
		let soundHandled = false;
		if (this.settings.systemNotification) {
			this.lastNotify = systemNotify({
				title: isTest ? "Look Away 护眼提醒（测试）" : "Look Away 护眼提醒",
				body: `${detail}。看向 6 米外 ${seconds} 秒。`,
				silent: !this.settings.playSound,
				keepOnScreen: Platform.isWin || Platform.isLinux,
				onClick: () => {
					focusAppWindow();
					if (!this.settings.countdownEnabled) new Notice("👀 该远眺了");
				},
			});
			if (this.lastNotify.sent) {
				soundHandled = this.settings.playSound;
			} else {
				this.warnNotifyBlocked();
			}
		}

		if (this.settings.playSound && !soundHandled) void this.playSound();

		this.lastRestSeconds = seconds;
		this.lastRestDetail = detail;

		if (this.settings.countdownEnabled) {
			if (this.settings.multiDisplayOverlay) {
				this.lastMirror = this.mirrors.open({ title: reminderTitle(reason), detail, seconds });
				if (!this.lastMirror.ok) console.debug(`[look-away] 多屏浮层未启用：${this.lastMirror.reason ?? ""}`);
			}

			showEyeRestOverlay({
				seconds,
				reason,
				detail,
				skipHoldSeconds: this.settings.skipHoldSeconds,
				onTick: (remaining) => this.mirrors.update(remaining),
				onClose: (completed) => this.onRestClosed(completed, isTest),
			});
		}

		this.updateStatusBar();
		this.scheduleSave();
	}

	/** 休息记录写进日记（失败只打日志，不影响提醒） */
	private journalRest(completed: boolean): void {
		if (!this.settings.journalEnabled) return;
		void appendRestRecord(this.app, this.settings.journalPath, {
			at: new Date(),
			seconds: this.lastRestSeconds,
			completed,
			detail: this.lastRestDetail,
		}).catch((err) => console.warn("[look-away] 写日记失败：", err));
	}

	/** 播放提示音：异步播，不阻塞提醒流程，但结果要记下来 */
	async playSound(): Promise<void> {
		this.lastSound = await playChime(this.settings.soundVolume);
		if (!this.lastSound.played) console.warn("[look-away] 提示音播不出来：", this.lastSound.reason);
	}

	/** 浮层关闭：完成还是跳过，各自的后果不一样 */
	private onRestClosed(completed: boolean, isTest = false): void {
		this.mirrors.close();
		// 插件卸载时被动关闭，不算用户的决定
		if (this.unloading) return;
		// 测试提醒不记账，也不改间隔
		if (isTest) return;

		if (completed) {
			// 休息完了就是完了，不再弹「可以回来了」——安静记账即可
			this.recordCompleted();
			this.thresholdScale = 1;
		} else {
			this.recordSkipped();
			this.thresholdScale = SKIP_TIGHTEN_SCALE;
			new Notice(`🚶 已跳过，下次提醒提前到约 ${Math.round(this.settings.obsidianMinutes * SKIP_TIGHTEN_SCALE)} 分钟`, 6000);
		}

		this.journalRest(completed);
		this.updateStatusBar();
		this.scheduleSave();
	}

	/** 设置页「试听提示音」：绕过系统通知，单独验提示音 */
	async testSound(): Promise<void> {
		this.lastSound = await playChime(this.settings.soundVolume);
		if (this.lastSound.played) {
			new Notice(`🔔 提示音已播放（${soundChannelLabel(this.lastSound.channel)}）`, 6000);
			return;
		}
		new Notice(`❌ 提示音播不出来：${this.lastSound.reason}`, 15000);
	}

	/** 通知发不出去时提示一次，别每个周期都喷一遍 */
	private warnNotifyBlocked(): void {
		if (this.notifyBlockedWarned) return;
		this.notifyBlockedWarned = true;
		const hint = Platform.isMacOS
			? "去「系统设置 → 通知 → Obsidian」允许通知并选「横幅」，再确认没开专注模式"
			: "去系统设置 → 通知 → Obsidian 允许通知";
		new Notice(`⚠️ 系统通知被拦了，只弹了应用内提示。\n${hint}`, 12000);
		console.warn("[look-away] 系统通知不可用：", this.lastNotify.reason);
	}

	/** 设置页 / 命令调用的通知自检：只测系统通道，不弹全屏浮层 */
	testSystemNotify(): void {
		this.lastNotify = systemNotify({
			title: "Look Away 护眼提醒（测试）",
			body: "看到这条说明系统通知通道是通的。",
			silent: !this.settings.playSound,
			keepOnScreen: Platform.isWin || Platform.isLinux,
			onClick: () => focusAppWindow(),
		});

		if (this.lastNotify.sent) {
			new Notice(`✅ 走${channelLabel(this.lastNotify.channel)}发出，看屏幕右上角 / 通知中心`, 8000);
			return;
		}

		const detail = this.lastNotify.attempts
			.map((a) => `${a.sent ? "✅" : "❌"} ${channelLabel(a.channel) || "通道"}${a.reason ? `：${a.reason}` : ""}`)
			.join("\n");
		const hint = Platform.isMacOS
			? "去「系统设置 → 通知 → Obsidian」允许通知并选「横幅」，再确认没开专注模式"
			: "去系统设置 → 通知 → Obsidian 允许通知";
		new Notice(`❌ 系统通知发不出去\n${detail}\n${hint}`, 20000);
	}

	updateStatusBar(): void {
		const el = this.statusBarEl;
		if (!el) return;

		if (!this.settings.showStatusBar) {
			el.toggleClass("lookaway-hidden", true);
			return;
		}
		el.toggleClass("lookaway-hidden", false);

		const paused = this.pauseReason();
		if (paused) {
			el.setText(paused);
			el.setAttr("aria-label", `${paused}\n恢复后计时从零开始`);
			return;
		}

		const obsLimit = this.obsidianLimitSec();
		const scrLimit = this.screenLimitSec();

		if (!this.settings.enabled) {
			el.setText("👀 已暂停");
			el.setAttr("aria-label", "Look Away 护眼提醒：已暂停");
			return;
		}

		if (Date.now() < this.snoozeUntil) {
			el.setText(`👀 ${formatDuration((this.snoozeUntil - Date.now()) / 1000)} 后恢复`);
			el.setAttr("aria-label", "护眼提醒已延后");
			return;
		}

		const obsLeft = Math.max(0, obsLimit - this.counters.obsidianSec);
		const scrLeft = Math.max(0, scrLimit - this.counters.screenSec);

		if (Platform.isDesktopApp) {
			el.setText(`👀 ${formatDuration(obsLeft)} · ${formatDuration(scrLeft)}`);
		} else {
			el.setText(`👀 ${formatDuration(obsLeft)}`);
		}

		const lines = [
			`Obsidian：已用 ${formatDuration(this.counters.obsidianSec)} / ${this.settings.obsidianMinutes} 分钟`,
		];
		if (Platform.isDesktopApp) {
			lines.push(
				`屏幕：已用 ${formatDuration(this.counters.screenSec)} / ${this.settings.screenMinutes} 分钟`,
				`探测方式：${describeModeShort(this.screen.mode)}`,
			);
		}
		lines.push(
			`今日：提醒 ${this.todayCount} 次，完成 ${this.todayCompleted}，跳过 ${this.todaySkipped}`,
			`连续达标 ${this.streakDays()} 天${this.pendingFire ? "（有一次提醒在等你停手）" : ""}`,
			"点击打开菜单",
		);
		el.setAttr("aria-label", lines.join("\n"));
	}

	private showMenu(evt: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle("立即远眺")
				.setIcon("eye")
				.onClick(() => {
					this.resetCounters();
					this.fireReminder("obsidian", true);
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle("重置两个计时")
				.setIcon("rotate-ccw")
				.onClick(() => {
					this.resetCounters();
					new Notice("👀 两个计时已清零");
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle(`延后 ${SNOOZE_MS / 60_000} 分钟`)
				.setIcon("clock")
				.onClick(() => this.snooze(SNOOZE_MS)),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(`今日完成 ${this.todayCompleted} · 跳过 ${this.todaySkipped} · 连续达标 ${this.streakDays()} 天`)
				.setIcon("bar-chart")
				.setDisabled(true),
		);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle(this.settings.enabled ? "暂停护眼提醒" : "开启护眼提醒")
				.setIcon(this.settings.enabled ? "pause" : "play")
				.onClick(() => void this.toggleEnabled()),
		);
		menu.addItem((item) =>
			item
				.setTitle("打开设置")
				.setIcon("settings")
				.onClick(() => {
					const setting = (this.app as any).setting;
					setting?.open?.();
					setting?.openTabById?.(this.manifest.id);
				}),
		);
		menu.showAtMouseEvent(evt);
	}

	// ---------------------------------------------------------------- 诊断

	diagnostics(): string[] {
		const sample = this.screen.read();
		const lines = [
			`探测方式：${this.screen.mode}`,
			`系统空闲：${sample.idleSec === null ? "未知" : `${Math.round(sample.idleSec)} 秒`}`,
			`通知：${describeNotificationSupport()}`,
			`演示模式：${
				this.presentationState().active ? `是（${this.presentationState().source}），已暂停` : "否"
			}`,
			`专注模式：${describeFocus(this.focusState())}${this.settings.respectFocusMode ? "" : "（联动已关）"}`,
			`多屏浮层：${
				mirrorsSupported()
					? this.lastMirror.ok
						? `可用，上次铺了 ${this.lastMirror.count} 块屏`
						: `可用${this.lastMirror.reason ? `（上次失败：${this.lastMirror.reason}）` : ""}`
					: "不可用（拿不到 Electron remote）"
			}`,
			`电源：${describePower(readPowerSource())}（${powerViaLabel(readPowerProbe().via)}）`,
			`摄像头门槛：${this.lastCameraGate ? `${this.lastCameraGate.allowed ? "✅" : "⛔"} ${this.lastCameraGate.reason}` : "还没判定"}`,
			`上次开摄像头：${
				this.lastCameraAt
					? `${new Date(this.lastCameraAt).toLocaleTimeString()}（门槛：${this.lastCameraAtGate}）`
					: "还没开过"
			}`,
			`helper 看到的电源：${this.lastNativeHelper?.power ?? "未知"}`,
			`摄像头：${this.describeCamera()}`,
			`摄像头授权：${this.lastCameraPermission ?? "还没查询"}`,
			`抓帧来源：${this.describeCameraSource()}`,
			`helper 授权状态：${this.lastNativeAuthStatus ?? "还没跑过"}`,
			`日记记录：${
				this.settings.journalEnabled ? this.settings.journalPath || "跟随核心 Daily Notes" : "关闭"
			}`,
			`提示音：${describeSoundSupport()}`,
			`上次系统通知：${
				this.lastNotify.sent ? `已发送（${channelLabel(this.lastNotify.channel)}）` : `失败（${this.lastNotify.reason ?? "未知"}）`
			}`,
			`上次提示音：${
				this.lastSound.played ? `已播放（${soundChannelLabel(this.lastSound.channel)}）` : `失败（${this.lastSound.reason ?? "未知"}）`
			}`,
			`Obsidian 计时：${formatDuration(this.counters.obsidianSec)} / ${this.settings.obsidianMinutes} 分钟`,
			`屏幕计时：${formatDuration(this.counters.screenSec)} / ${this.settings.screenMinutes} 分钟`,
			`今日：提醒 ${this.todayCount} 次，完成 ${this.todayCompleted}，跳过 ${this.todaySkipped}`,
			`近 7 天完成率：${Math.round(this.completionRate(7) * 100)}%，连续达标 ${this.streakDays()} 天`,
			`间隔缩放：${this.thresholdScale.toFixed(2)}×${this.pendingFire ? "（有一次提醒在等停手）" : ""}`,
			`上次提醒：${this.lastFiredAt ? new Date(this.lastFiredAt).toLocaleTimeString() : "无"}`,
		];
		return lines;
	}

	// ---------------------------------------------------------------- 统计 / 持久化

	get todayKey(): string {
		return localDateKey();
	}

	get todayCount(): number {
		return this.todayRecord().fired;
	}

	get todayCompleted(): number {
		return this.todayRecord().completed;
	}

	get todaySkipped(): number {
		return this.todayRecord().skipped;
	}

	/** 今日记录（没有就建一条） */
	private todayRecord(): DailyRecord {
		return this.ensureDay(localDateKey());
	}

	private ensureDay(key: string): DailyRecord {
		let day = this.daily.find((record) => record.key === key);
		if (!day) {
			day = { key, fired: 0, completed: 0, skipped: 0 };
			this.daily.push(day);
			this.daily.sort((a, b) => a.key.localeCompare(b.key));
			this.trimDaily();
		}
		return day;
	}

	private trimDaily(): void {
		if (this.daily.length > DAILY_KEEP_DAYS) {
			this.daily = this.daily.slice(-DAILY_KEEP_DAYS);
		}
	}

	private recordFired(): void {
		this.todayRecord().fired += 1;
		this.scheduleSave();
	}

	private recordCompleted(): void {
		this.todayRecord().completed += 1;
	}

	private recordSkipped(): void {
		this.todayRecord().skipped += 1;
	}

	/** 最近 count 天（含今天，缺的日子补零），给设置页画柱子用 */
	recentDays(count = 7): DailyRecord[] {
		const out: DailyRecord[] = [];
		const now = new Date();
		for (let offset = count - 1; offset >= 0; offset -= 1) {
			const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
			const key = dateKey(d);
			out.push(this.daily.find((record) => record.key === key) ?? { key, fired: 0, completed: 0, skipped: 0 });
		}
		return out;
	}

	/** 连续达标天数：当天有完成记录就算达标；今天还没完成不算断 */
	streakDays(): number {
		let streak = 0;
		const now = new Date();
		for (let offset = 0; offset < DAILY_KEEP_DAYS + 2; offset += 1) {
			const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
			const record = this.daily.find((r) => r.key === dateKey(d));
			if (record && record.completed > 0) {
				streak += 1;
				continue;
			}
			if (offset === 0) continue; // 今天还没休息过，不算断
			break;
		}
		return streak;
	}

	/** 完成率（0–1），没有任何记录时返回 0 */
	completionRate(count = 7): number {
		const days = this.recentDays(count);
		const completed = days.reduce((sum, d) => sum + d.completed, 0);
		const skipped = days.reduce((sum, d) => sum + d.skipped, 0);
		const total = completed + skipped;
		return total > 0 ? completed / total : 0;
	}

	async loadPluginData(): Promise<void> {
		const raw = (await this.loadData()) as PersistedData | null;
		this.settings = mergeSettings(raw?.settings);

		const saved = raw?.counters;
		if (saved && Date.now() - saved.savedAt <= RESUME_WINDOW_MS) {
			this.counters = {
				obsidianSec: Math.max(0, Number(saved.obsidianSec) || 0),
				screenSec: Math.max(0, Number(saved.screenSec) || 0),
			};
		} else {
			this.counters = emptyCounters();
		}

		this.daily = Array.isArray(raw?.daily) ? raw.daily.map(normalizeDaily).filter((r): r is DailyRecord => r !== null) : [];
		// 旧格式迁移：只有「今日提醒次数」，完成/跳过从 0 开始算
		if (this.daily.length === 0 && raw?.today?.key) {
			this.daily = [
				{ key: raw.today.key, fired: Math.max(0, Number(raw.today.count) || 0), completed: 0, skipped: 0 },
			];
		}
		this.ensureDay(localDateKey());
	}

	async saveSettings(): Promise<void> {
		this.settings = mergeSettings(this.settings);
		this.dirty = true;
		this.flushSave();
		this.updateStatusBar();
	}

	scheduleSave(): void {
		this.dirty = true;
		if (this.saveTimer !== null) return;
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.flushSave();
		}, SAVE_DELAY_MS);
	}

	flushSave(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		if (!this.dirty) return;
		this.dirty = false;

		this.todayRecord();
		this.trimDaily();
		const data: PersistedData = {
			settings: this.settings,
			counters: {
				obsidianSec: this.counters.obsidianSec,
				screenSec: this.counters.screenSec,
				savedAt: Date.now(),
			},
			daily: this.daily,
		};
		void this.saveData(data);
	}
}

// ------------------------------------------------------------------ 工具

function formatDuration(totalSec: number): string {
	const sec = Math.max(0, Math.round(totalSec));
	const m = Math.floor(sec / 60);
	const s = sec % 60;
	return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function localDateKey(): string {
	return dateKey(new Date());
}

function dateKey(d: Date): string {
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 载入时把磁盘上的记录洗干净：坏的丢掉，数字夹到非负整数 */
function normalizeDaily(raw: unknown): DailyRecord | null {
	if (!raw || typeof raw !== "object") return null;
	const record = raw as Partial<DailyRecord>;
	if (typeof record.key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.key)) return null;
	return {
		key: record.key,
		fired: Math.max(0, Math.round(Number(record.fired) || 0)),
		completed: Math.max(0, Math.round(Number(record.completed) || 0)),
		skipped: Math.max(0, Math.round(Number(record.skipped) || 0)),
	};
}

function pad(n: number): string {
	return String(n).padStart(2, "0");
}

function describeModeShort(mode: ProbeMode): string {
	switch (mode) {
		case "powerMonitor":
			return "powerMonitor";
		case "ioreg":
			return "ioreg";
		case "xprintidle":
			return "xprintidle";
		default:
			return "不可用（始终计时）";
	}
}

export interface LookAwaySettings {
	enabled: boolean;
	/** Obsidian 前台累计多少分钟提醒一次 */
	obsidianMinutes: number;
	/** 屏幕亮屏累计多少分钟提醒一次 */
	screenMinutes: number;
	countdownEnabled: boolean;
	countdownSeconds: number;
	systemNotification: boolean;
	/** 提醒是否带提示音。系统通知自带声音，它没响时用应用内提示音兜底 */
	playSound: boolean;
	/** 应用内提示音音量（10–100）。只影响兜底提示音，不影响系统通知 */
	soundVolume: number;
	showStatusBar: boolean;
	/** 空闲超过该秒数就暂停屏幕计时（人可能在看纸质材料/发呆） */
	idlePauseSeconds: number;
	/** 空闲超过该秒数就清零两个计时（眼睛已经休息过了） */
	idleResetSeconds: number;
	/** 提醒后自动把两个计时清零（关掉就变成各自独立的计时） */
	sharedReset: boolean;
	/** 正在连续输入时，把提醒推迟到停手之后 */
	deferWhileTyping: boolean;
	/** 跳过需要长按几秒（0 = 点一下就跳） */
	skipHoldSeconds: number;
	/** 演示模式（OnePage / File Cooker）时暂停计时和提醒 */
	pauseDuringPresentation: boolean;
	/** 自定义的演示状态选择器，命中即视为演示中 */
	presentationSelector: string;
	/** macOS 专注/勿扰模式开着时不提醒 */
	respectFocusMode: boolean;
	/** 其它显示器上也铺倒计时浮层 */
	multiDisplayOverlay: boolean;
	/** 摄像头监控（实验性）：距离过近 / 眨眼过少 */
	cameraEnabled: boolean;
	/** 只在电源供电时运行摄像头采样（电池供电时跳过） */
	cameraOnlyOnPower: boolean;
	/** 抓帧来源：auto（优先原生 helper）/ native / web */
	cameraSource: "auto" | "native" | "web";
	/** 指定摄像头（deviceId），空 = 系统默认 */
	cameraDeviceId: string;
	/** 每多少秒采样一次 */
	cameraSampleIntervalSec: number;
	/** 单次采样多少秒（眨眼是低频事件，短窗口会把 1 次眨成 12 次/分） */
	cameraSampleSeconds: number;
	/** 距离低于多少 cm 提醒 */
	cameraDistanceCm: number;
	/** 是否检查眨眼（Vision 关键点对眨眼不敏感，测量是粗估，默认关） */
	cameraBlinkCheck: boolean;
	/** 每分钟眨眼低于多少提醒 */
	cameraBlinksPerMin: number;
	/** 同类提醒的最短间隔 */
	cameraCooldownSec: number;
	/** 把休息记录写进日记 */
	journalEnabled: boolean;
	/** 日记路径格式（空 = 跟随核心 Daily Notes 插件） */
	journalPath: string;
}

export const DEFAULT_SETTINGS: LookAwaySettings = {
	enabled: true,
	obsidianMinutes: 20,
	screenMinutes: 30,
	countdownEnabled: true,
	countdownSeconds: 20,
	systemNotification: true,
	playSound: true,
	soundVolume: 90,
	showStatusBar: true,
	// 2 分钟内没输入就暂停累计：够长，不至于把「安静读文档」误判成离开
	idlePauseSeconds: 120,
	// 离开 5 分钟算眼睛歇够了，两个计时静默清零
	idleResetSeconds: 300,
	sharedReset: true,
	deferWhileTyping: true,
	skipHoldSeconds: 0,
	pauseDuringPresentation: true,
	presentationSelector: "",
	respectFocusMode: true,
	multiDisplayOverlay: true,
	journalEnabled: false,
	journalPath: "",
	// 摄像头默认关闭：要开只是"愿意付出隐私/耗电代价"，不能替用户决定
	cameraEnabled: false,
	cameraOnlyOnPower: true,
	cameraSource: "auto",
	cameraDeviceId: "",
	cameraSampleIntervalSec: 300,
	cameraSampleSeconds: 20,
	cameraDistanceCm: 50,
	cameraBlinkCheck: false,
	cameraBlinksPerMin: 10,
	cameraCooldownSec: 600,
};

export const SETTINGS_BOUNDS = {
	obsidianMinutes: { min: 1, max: 180, step: 1 },
	screenMinutes: { min: 1, max: 240, step: 1 },
	countdownSeconds: { min: 5, max: 120, step: 1 },
	idlePauseSeconds: { min: 10, max: 600, step: 10 },
	idleResetSeconds: { min: 60, max: 3600, step: 30 },
	soundVolume: { min: 10, max: 100, step: 5 },
	skipHoldSeconds: { min: 0, max: 3, step: 1 },
	cameraSampleIntervalSec: { min: 60, max: 1800, step: 30 },
	cameraSampleSeconds: { min: 5, max: 30, step: 1 },
	cameraDistanceCm: { min: 25, max: 120, step: 5 },
	cameraBlinksPerMin: { min: 3, max: 40, step: 1 },
	cameraCooldownSec: { min: 60, max: 3600, step: 60 },
};

export function mergeSettings(raw: unknown): LookAwaySettings {
	const input = (raw ?? {}) as Partial<LookAwaySettings>;
	const merged = { ...DEFAULT_SETTINGS, ...input };

	merged.enabled = merged.enabled !== false;
	merged.countdownEnabled = merged.countdownEnabled !== false;
	merged.systemNotification = merged.systemNotification !== false;
	merged.playSound = merged.playSound !== false;
	merged.showStatusBar = merged.showStatusBar !== false;
	merged.sharedReset = merged.sharedReset !== false;

	merged.obsidianMinutes = clampInt(merged.obsidianMinutes, SETTINGS_BOUNDS.obsidianMinutes, DEFAULT_SETTINGS.obsidianMinutes);
	merged.screenMinutes = clampInt(merged.screenMinutes, SETTINGS_BOUNDS.screenMinutes, DEFAULT_SETTINGS.screenMinutes);
	merged.countdownSeconds = clampInt(merged.countdownSeconds, SETTINGS_BOUNDS.countdownSeconds, DEFAULT_SETTINGS.countdownSeconds);
	merged.idlePauseSeconds = clampInt(merged.idlePauseSeconds, SETTINGS_BOUNDS.idlePauseSeconds, DEFAULT_SETTINGS.idlePauseSeconds);
	merged.idleResetSeconds = clampInt(merged.idleResetSeconds, SETTINGS_BOUNDS.idleResetSeconds, DEFAULT_SETTINGS.idleResetSeconds);
	merged.soundVolume = clampInt(merged.soundVolume, SETTINGS_BOUNDS.soundVolume, DEFAULT_SETTINGS.soundVolume);
	merged.deferWhileTyping = merged.deferWhileTyping !== false;
	merged.pauseDuringPresentation = merged.pauseDuringPresentation !== false;
	merged.respectFocusMode = merged.respectFocusMode !== false;
	merged.multiDisplayOverlay = merged.multiDisplayOverlay !== false;
	merged.journalEnabled = merged.journalEnabled === true;
	merged.cameraEnabled = merged.cameraEnabled === true;
	merged.cameraOnlyOnPower = merged.cameraOnlyOnPower !== false;
	merged.cameraSampleIntervalSec = clampInt(
		merged.cameraSampleIntervalSec,
		SETTINGS_BOUNDS.cameraSampleIntervalSec,
		DEFAULT_SETTINGS.cameraSampleIntervalSec,
	);
	merged.cameraSampleSeconds = clampInt(
		merged.cameraSampleSeconds,
		SETTINGS_BOUNDS.cameraSampleSeconds,
		DEFAULT_SETTINGS.cameraSampleSeconds,
	);
	merged.cameraDistanceCm = clampInt(merged.cameraDistanceCm, SETTINGS_BOUNDS.cameraDistanceCm, DEFAULT_SETTINGS.cameraDistanceCm);
	merged.cameraBlinkCheck = merged.cameraBlinkCheck === true;
	merged.cameraBlinksPerMin = clampInt(
		merged.cameraBlinksPerMin,
		SETTINGS_BOUNDS.cameraBlinksPerMin,
		DEFAULT_SETTINGS.cameraBlinksPerMin,
	);
	merged.cameraCooldownSec = clampInt(merged.cameraCooldownSec, SETTINGS_BOUNDS.cameraCooldownSec, DEFAULT_SETTINGS.cameraCooldownSec);
	merged.skipHoldSeconds = clampInt(merged.skipHoldSeconds, SETTINGS_BOUNDS.skipHoldSeconds, DEFAULT_SETTINGS.skipHoldSeconds);
	merged.presentationSelector = clampText(merged.presentationSelector, "");
	merged.cameraDeviceId = clampText(merged.cameraDeviceId, "");
	merged.cameraSource =
		merged.cameraSource === "native" || merged.cameraSource === "web" ? merged.cameraSource : "auto";
	merged.journalPath = clampText(merged.journalPath, "");

	// 空闲清零阈值必须大于暂停阈值，否则永远等不到清零
	if (merged.idleResetSeconds <= merged.idlePauseSeconds) {
		merged.idleResetSeconds = merged.idlePauseSeconds + 60;
	}

	return merged;
}

/** 文本设置：去首尾空白、限长，非字符串回落到默认 */
function clampText(value: unknown, fallback: string, maxLength = 200): string {
	if (typeof value !== "string") return fallback;
	return value.trim().slice(0, maxLength);
}

function clampInt(value: number, bounds: { min: number; max: number }, fallback: number): number {
	const n = Math.round(Number(value));
	if (!Number.isFinite(n)) return fallback;
	return Math.min(bounds.max, Math.max(bounds.min, n));
}

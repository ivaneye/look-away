import { Platform } from "obsidian";
import { getRemote, remoteModule } from "./electron";

export interface SystemNotifyOptions {
	title: string;
	body: string;
	/** Windows / Linux 上让通知留在屏幕上，别溜进通知中心 */
	keepOnScreen?: boolean;
	silent?: boolean;
	onClick?: () => void;
}

export type NotifyChannel = "electron" | "web" | "none";

/** 单条通道的尝试结果，诊断时逐条列出来 */
export interface NotifyAttempt {
	channel: NotifyChannel;
	sent: boolean;
	reason?: string;
}

export interface NotifyOutcome {
	sent: boolean;
	channel: NotifyChannel;
	/** 失败原因，给诊断面板和 console 看 */
	reason?: string;
	attempts: NotifyAttempt[];
}

/**
 * 上一条 Electron 通知。必须留着引用：Windows 上被 GC 掉的通知会直接消失；
 * 发新的时再手动收掉旧的，避开先通知中心堆一串。
 */
let liveNotification: any = null;

/** 渲染进程里的 Web Notification 构造器（Electron 同样支持，会走 OS 通知中心） */
function webNotification(): any {
	const ctor = (window as any).Notification;
	return typeof ctor === "function" ? ctor : null;
}

/** 桌面端首次使用时问一下权限；macOS / Windows 都可能拦 */
export function ensureNotificationPermission(): void {
	const ctor = webNotification();
	if (!ctor || typeof ctor.requestPermission !== "function") return;
	if (ctor.permission === "denied") return;
	if (ctor.permission !== "default") return;
	try {
		const result = ctor.requestPermission();
		if (result && typeof result.catch === "function") result.catch(() => {});
	} catch {
		/* 忽略：权限被拒就是弹不出来，诊断面板会显示 */
	}
}

/** 走 Electron 主进程 Notification：能拿到原生点击回调、能在 Win/Linux 上钉住不消失 */
function sendViaElectron(opts: SystemNotifyOptions): NotifyOutcome {
	const remote = getRemote();
	if (!remote) {
		return { sent: false, channel: "none", reason: "拿不到 Electron remote", attempts: [{ channel: "none", sent: false, reason: "拿不到 Electron remote" }] };
	}

	const NotificationCtor = remoteModule(remote, "Notification");
	if (!NotificationCtor) {
		const reason = "remote.Notification 不可用（被禁用或访问报错）";
		return { sent: false, channel: "none", reason, attempts: [{ channel: "none", sent: false, reason }] };
	}

	try {
		if (typeof NotificationCtor.isSupported === "function" && !NotificationCtor.isSupported()) {
			const reason = "Notification.isSupported() = false";
			return { sent: false, channel: "electron", reason, attempts: [{ channel: "electron", sent: false, reason }] };
		}

		const base = { title: opts.title, body: opts.body, silent: !!opts.silent };
		let notification: any;
		try {
			notification = opts.keepOnScreen
				? new NotificationCtor({ ...base, timeoutType: "never" })
				: new NotificationCtor(base);
		} catch {
			// 老版本 Electron 不认识 timeoutType
			notification = new NotificationCtor(base);
		}

		if (opts.onClick && typeof notification.on === "function") {
			notification.on("click", opts.onClick);
		}

		try {
			liveNotification?.close?.();
		} catch {
			/* 忽略 */
		}
		liveNotification = notification;
		notification.show();

		return { sent: true, channel: "electron", attempts: [{ channel: "electron", sent: true }] };
	} catch (err) {
		const reason = `Electron 通知抛错：${String(err)}`;
		return { sent: false, channel: "electron", reason, attempts: [{ channel: "electron", sent: false, reason }] };
	}
}

/** 走渲染进程 Web Notification：remote 被裁掉时的兜底，同样进系统通知中心 */
function sendViaWeb(opts: SystemNotifyOptions): NotifyOutcome {
	const Ctor = webNotification();
	if (!Ctor) {
		const reason = "渲染进程没有 Notification 构造器";
		return { sent: false, channel: "none", reason, attempts: [{ channel: "none", sent: false, reason }] };
	}

	if (Ctor.permission === "denied") {
		const reason = "系统通知权限被拒（permission=denied）";
		return { sent: false, channel: "web", reason, attempts: [{ channel: "web", sent: false, reason }] };
	}

	try {
		const notification = new Ctor(opts.title, {
			body: opts.body,
			silent: !!opts.silent,
			tag: "look-away",
		});
		if (opts.onClick) {
			notification.onclick = () => {
				try {
					window.focus();
					opts.onClick?.();
					notification.close?.();
				} catch {
					/* 忽略 */
				}
			};
		}
		return { sent: true, channel: "web", attempts: [{ channel: "web", sent: true }] };
	} catch (err) {
		const reason = `Web 通知抛错：${String(err)}`;
		return { sent: false, channel: "web", reason, attempts: [{ channel: "web", sent: false, reason }] };
	}
}

/**
 * 系统级通知（仅桌面）。先走 Electron 原生通道，再退到 Web Notification；
 * 两条都不通时返回 sent=false，调用方应保证还有应用内提示。
 */
export function systemNotify(opts: SystemNotifyOptions): NotifyOutcome {
	const Ctor = webNotification();
	// macOS「通知」被关成「不允许」时，两条通道都会静默吞掉，必须显式告知
	const permissionDenied = Ctor?.permission === "denied";

	const viaElectron = sendViaElectron(opts);
	if (viaElectron.sent && !permissionDenied) return viaElectron;

	const viaWeb = sendViaWeb(opts);
	const attempts = [...viaElectron.attempts, ...viaWeb.attempts];

	if (viaWeb.sent && !permissionDenied) {
		if (viaElectron.reason) console.debug(`[look-away] 系统通知降级到 Web 通道：${viaElectron.reason}`);
		return { ...viaWeb, attempts };
	}

	if (permissionDenied) {
		const reason = "系统通知权限被拒（permission=denied），去「系统设置 → 通知 → Obsidian」放行";
		console.warn(`[look-away] ${reason}`);
		return { sent: false, channel: viaElectron.sent ? "electron" : viaWeb.sent ? "web" : "none", reason, attempts };
	}

	const reason = [viaElectron.reason, viaWeb.reason].filter(Boolean).join("；") || "未知原因";
	console.warn("[look-away] 系统通知发不出去", { electron: viaElectron.reason, web: viaWeb.reason });
	return { sent: false, channel: "none", reason, attempts };
}

export function channelLabel(channel: NotifyChannel): string {
	switch (channel) {
		case "electron":
			return "Electron 原生通知";
		case "web":
			return "Web Notification";
		default:
			return "无可用通道";
	}
}

/** 诊断面板用：当前通知系统到底能用哪条路 */
export function describeNotificationSupport(): string {
	const remote = getRemote();
	const hasElectronNotify = !!remoteModule(remote, "Notification");
	const Ctor = webNotification();
	const webPerm = Ctor ? String(Ctor.permission ?? "unknown") : "n/a";
	const parts = [
		`Electron remote：${remote ? "有" : "无"}`,
		`Electron 通知：${hasElectronNotify ? "可用" : "不可用"}`,
		`Web Notification：${Ctor ? `permission=${webPerm}` : "不可用"}`,
	];
	if (hasElectronNotify && Ctor) return `发送通道：Electron 原生优先（${parts.join("，")}）`;
	if (hasElectronNotify) return `发送通道：Electron 原生（${parts.join("，")}）`;
	if (Ctor && Ctor.permission !== "denied") return `发送通道：Web Notification（${parts.join("，")}）`;
	return `发送通道：不可用，只会弹应用内提示（${parts.join("，")}）`;
}

/** 直接跳到系统的通知设置页（权限被拒时最有用）。返回 false 表示得自己去点。 */
export function openNotificationSettings(): boolean {
	const shell = remoteModule(getRemote(), "shell");
	const url = Platform.isMacOS
		? "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
		: Platform.isWin
			? "ms-settings:notifications"
			: null;
	if (!url || !shell?.openExternal) return false;
	try {
		shell.openExternal(url);
		return true;
	} catch {
		return false;
	}
}

/** 把 Obsidian 窗口提到前台（点击系统通知时用） */
export function focusAppWindow(): void {
	const remote = getRemote();
	const app = remoteModule(remote, "app");
	try {
		app?.focus?.({ steal: true });
		return;
	} catch {
		/* 试下无参版本 */
	}
	try {
		app?.focus?.();
		return;
	} catch {
		/* 最后退到渲染进程自己的 focus */
	}
	try {
		(window as any).focus?.();
	} catch {
		/* 忽略 */
	}
}

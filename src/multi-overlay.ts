import { Platform } from "obsidian";
import { getRemote, remoteModule } from "./electron";

/**
 * 多显示器镜像浮层。
 *
 * Obsidian 的 DOM 浮层只能盖住自己的窗口，所以：
 *   - Obsidian 所在的屏 → 仍然用 DOM 浮层（那边有跳过按钮、有交互）
 *   - 其它屏 → 用 Electron 无边框窗口铺一层只读的倒计时镜像
 *   - Obsidian 不在前台时，所有屏都铺镜像窗口
 *
 * 镜像窗口是点击穿透的（setIgnoreMouseEvents），不抢焦点也不会误操作。
 * 拿不到 Electron remote 时直接返回失败，调用方继续用 DOM 浮层即可。
 */

export interface MirrorInput {
	title: string;
	detail: string;
	seconds: number;
}

export interface MirrorResult {
	ok: boolean;
	/** 铺了几块屏 */
	count: number;
	reason?: string;
}

function safeCall(fn: () => unknown): void {
	try {
		fn();
	} catch {
		// 平台不支持 / 窗口已销毁，忽略
	}
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (ch) => {
		switch (ch) {
			case "&":
				return "&amp;";
			case "<":
				return "&lt;";
			case ">":
				return "&gt;";
			case '"':
				return "&quot;";
			default:
				return "&#39;";
		}
	});
}

function buildHtml(input: MirrorInput): string {
	return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent}
body{-webkit-user-select:none;cursor:default}
.wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;
	background:rgba(10,12,16,.82);-webkit-backdrop-filter:blur(6px);
	font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;color:#f2f4f8}
.card{text-align:center;max-width:560px;padding:40px}
.count{font-size:96px;font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums}
.title{font-size:24px;font-weight:600;margin-top:10px}
.detail{font-size:15px;color:rgba(242,244,248,.72);margin-top:10px}
.tip{margin-top:16px;font-size:14px;color:#4ade80}
</style></head><body><div class="wrap"><div class="card">
<div class="count" id="count">${Math.round(input.seconds)}</div>
<div class="title">${escapeHtml(input.title)}</div>
<div class="detail">${escapeHtml(input.detail)}</div>
<div class="tip">看向 6 米外，别盯屏幕</div>
</div></div></body></html>`;
}

export function mirrorsSupported(): boolean {
	if (!Platform.isDesktopApp) return false;
	const remote = getRemote();
	return !!(remoteModule(remote, "BrowserWindow") && remoteModule(remote, "screen"));
}

interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

function centerOf(rect: Rect): { x: number; y: number } {
	return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function containsPoint(rect: Rect, point: { x: number; y: number }): boolean {
	return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
}

/** 选出需要铺镜像的显示器；obWindow 为空表示不知道主窗口在哪，那就全铺 */
export function pickDisplays<T extends { bounds: Rect }>(
	displays: T[],
	obBounds: Rect | null,
	coverAll: boolean,
): T[] {
	if (displays.length === 0) return [];
	if (coverAll || !obBounds) return displays;
	const center = centerOf(obBounds);
	const others = displays.filter((display) => !containsPoint(display.bounds, center));
	// 只有一块屏，或者主窗口不在任何屏里 —— 全铺
	return others.length > 0 ? others : displays;
}

export class DisplayMirrors {
	private windows: any[] = [];

	isOpen(): boolean {
		return this.windows.length > 0;
	}

	open(input: MirrorInput): MirrorResult {
		this.close();

		if (!Platform.isDesktopApp) return { ok: false, count: 0, reason: "仅桌面端可用" };

		const remote = getRemote();
		if (!remote) return { ok: false, count: 0, reason: "拿不到 Electron remote" };

		const BrowserWindow = remoteModule(remote, "BrowserWindow");
		const screen = remoteModule(remote, "screen");
		if (!BrowserWindow || !screen) {
			return { ok: false, count: 0, reason: "remote 上没有 BrowserWindow / screen" };
		}

		let displays: any[] = [];
		let obBounds: Rect | null = null;
		try {
			displays = screen.getAllDisplays() ?? [];
			const current = remoteModule(remote, "getCurrentWindow");
			obBounds = current?.getBounds?.() ?? null;
		} catch (err) {
			return { ok: false, count: 0, reason: `读取显示器失败：${String(err)}` };
		}

		const coverAll = !activeDocument.hasFocus();
		const targets = pickDisplays(displays, obBounds, coverAll);
		if (targets.length === 0) return { ok: false, count: 0, reason: "没有可用显示器" };

		const html = buildHtml(input);
		const url = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

		for (const display of targets) {
			const bounds = display.bounds as Rect;
			try {
				const win = new BrowserWindow({
					x: Math.round(bounds.x),
					y: Math.round(bounds.y),
					width: Math.round(bounds.width),
					height: Math.round(bounds.height),
					show: false,
					frame: false,
					transparent: true,
					backgroundColor: "#00000000",
					focusable: false,
					resizable: false,
					movable: false,
					minimizable: false,
					maximizable: false,
					fullscreenable: false,
					skipTaskbar: true,
					hasShadow: false,
					alwaysOnTop: true,
					webPreferences: {
						nodeIntegration: false,
						contextIsolation: true,
						sandbox: true,
						backgroundThrottling: false,
					},
				});

				// 盖在全屏应用之上；每个调用单独兜住，某个平台不支持也别把整块浮层搞掉
				safeCall(() => win.setAlwaysOnTop?.(true, "screen-saver"));
				safeCall(() => win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true }));
				safeCall(() => win.setIgnoreMouseEvents?.(true));
				void win.loadURL(url);
				safeCall(() => win.showInactive?.());
				this.windows.push(win);
			} catch (err) {
				this.close();
				return { ok: false, count: 0, reason: `创建浮层窗口失败：${String(err)}` };
			}
		}

		return { ok: true, count: this.windows.length };
	}

	update(remaining: number): void {
		const text = String(Math.max(0, Math.round(remaining)));
		for (const win of this.windows) {
			try {
				void win.webContents?.executeJavaScript(
					`var el=document.getElementById("count");if(el){el.textContent=${JSON.stringify(text)}}`,
				);
			} catch {
				// 窗口刚好被销毁，忽略
			}
		}
	}

	close(): void {
		for (const win of this.windows) {
			try {
				win.destroy?.();
			} catch {
				// 已经销毁
			}
		}
		this.windows = [];
	}
}

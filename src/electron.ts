import { Platform } from "obsidian";

/**
 * 桌面端拿到 Electron 能力的唯一入口。
 * 移动端 window.require 不存在；Obsidian 也可能在未来版本收紧 remote，
 * 所以这里全部走可选链 + try/catch，调用方必须能接受 null。
 */

export interface ElectronRemoteLike {
	Notification?: any;
	app?: any;
	powerMonitor?: any;
	screen?: any;
	shell?: any;
	BrowserWindow?: any;
	getCurrentWindow?: any;
}

export interface ElectronLike {
	remote?: ElectronRemoteLike;
}

/** 惰性 require，失败返回 null（移动端 / 被裁掉的模块） */
export function requireNode(name: string): any {
	if (!Platform.isDesktopApp) return null;
	const req = (window as any).require;
	if (typeof req !== "function") return null;
	try {
		return req(name) ?? null;
	} catch {
		return null;
	}
}

export function getElectron(): ElectronLike | null {
	if (!Platform.isDesktopApp) return null;
	return (requireNode("electron") as ElectronLike | null) ?? null;
}

/**
 * remote 的三种来路，按顺序试：
 * 1. electron.remote —— 老版本 Electron 内置
 * 2. @electron/remote —— Electron 14+ 把 remote 拆成了独立包，Obsidian 用的是这个
 * 3. 都没有 → null，调用方必须降级
 */
export function getRemote(): ElectronRemoteLike | null {
	if (!Platform.isDesktopApp) return null;

	const builtin = getElectron()?.remote;
	if (builtin && typeof builtin === "object") return builtin;

	const pkg = requireNode("@electron/remote");
	const candidate = pkg?.default ?? pkg;
	if (candidate && typeof candidate === "object") {
		if (hasRemoteModule(candidate)) return candidate as ElectronRemoteLike;
	}

	return null;
}

/**
 * 判断这个对象像不像 remote。
 * 必须 try/catch：@electron/remote 没 enable 时，访问模块会是抛异常的 getter，
 * 普通可选链（?.）拦不住这种异常。
 */
function hasRemoteModule(candidate: any): boolean {
	for (const name of ["Notification", "app", "powerMonitor", "screen", "shell", "BrowserWindow"]) {
		try {
			if (candidate[name]) return true;
		} catch {
			/* 这个模块被禁用了，试下一个 */
		}
	}
	return false;
}

/**
 * 打开 obsidian:// 协议链接（商店页、插件页等）。
 * 交给系统协议处理器 → 路由回 Obsidian 自己，所以不能在渲染进程里直接改 location。
 */
export function openObsidianUri(uri: string): boolean {
	const shell = remoteModule(getRemote(), "shell");
	try {
		if (shell?.openExternal) {
			shell.openExternal(uri);
			return true;
		}
	} catch {
		/* 落下去试 window.open */
	}
	try {
		window.open(uri);
		return true;
	} catch {
		return false;
	}
}

/** 打开「系统设置 → 隐私与安全性 → 摄像头」 */
export function openCameraPrivacySettings(): boolean {
	if (!Platform.isMacOS) return false;
	const shell = remoteModule(getRemote(), "shell");
	if (!shell?.openExternal) return false;
	const urls = [
		"x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Camera",
		"x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
	];
	for (const url of urls) {
		try {
			shell.openExternal(url);
			return true;
		} catch {
			/* 试下一个 */
		}
	}
	return false;
}

/** 用系统默认浏览器打开外链。拿不到 shell 时退回 window.open。 */
export function openExternalUrl(url: string): boolean {
	const shell = remoteModule(getRemote(), "shell");
	try {
		if (shell?.openExternal) {
			shell.openExternal(url);
			return true;
		}
	} catch {
		/* 落下去试 window.open */
	}
	try {
		window.open(url, "_blank");
		return true;
	} catch {
		return false;
	}
}

/** 从 remote 上安全取模块；拿不到或被禁用都返回 null，绝不抛 */
export function remoteModule<K extends keyof ElectronRemoteLike>(
	remote: ElectronRemoteLike | null,
	name: K,
): ElectronRemoteLike[K] | null {
	if (!remote) return null;
	try {
		return remote[name] ?? null;
	} catch {
		return null;
	}
}

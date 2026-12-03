/**
 * 给单测用的 obsidian 假模块。
 * obsidian 包只发类型不发运行时 JS，所以 vitest.config.ts 把这个文件 alias 成 "obsidian"。
 */

export const Platform = {
	isDesktopApp: true,
	isMacOS: true,
	isWin: false,
	isLinux: false,
	isMobile: false,
};

export class TFile {}

export function normalizePath(path: string): string {
	return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/");
}

export class Notice {
	constructor(
		public readonly message: string,
		public readonly timeout?: number,
	) {}
}

export class Plugin {}
export class PluginSettingTab {}
export class Setting {}
export class Menu {}
export class App {}

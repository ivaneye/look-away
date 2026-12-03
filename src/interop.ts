/**
 * 和「演示模式」类插件/主题的联动。
 *
 * 目前对接两个来源（都是你环境里在用的）：
 *   1. OnePage 主题的演示模式 —— Style Settings 的 class-toggle 给 body 加 `demo-mode`
 *   2. File Cooker（my-plugin）的「开始演示」—— 直接把正文字号写到 body 内联样式（26px）
 * 再加一个兜底：用户自己填一个 CSS 选择器，命中也算演示中。
 *
 * 都是「读现状」，不改别人任何东西。
 */

export interface PresentationState {
	active: boolean;
	source: string | null;
}

/** File Cooker 演示模式把正文设成 26px，20px 以上就认为是放大演示 */
const PRESENTATION_FONT_PX = 20;

/** OnePage：body.demo-mode */
export function isOnepageDemoMode(body: HTMLElement = activeDocument.body): boolean {
	return !!body?.classList?.contains("demo-mode");
}

/** File Cooker：body 内联 --font-text-size >= 20px */
export function isFileCookerPresentation(body: HTMLElement = activeDocument.body): boolean {
	const raw = body?.style?.getPropertyValue("--font-text-size")?.trim() ?? "";
	if (!raw) return false;
	const px = Number.parseFloat(raw);
	return Number.isFinite(px) && px >= PRESENTATION_FONT_PX;
}

/** 自定义选择器：命中 body 本身或它下面的任意元素 */
export function matchesCustomSelector(selector: string, body: HTMLElement = activeDocument.body): boolean {
	const trimmed = selector.trim();
	if (!trimmed) return false;
	try {
		if (body.matches(trimmed)) return true;
		return !!body.querySelector(trimmed);
	} catch {
		// 用户还没写完的半截选择器，别让 tick 崩
		return false;
	}
}

export function detectPresentation(customSelector: string, body: HTMLElement = activeDocument.body): PresentationState {
	if (isOnepageDemoMode(body)) return { active: true, source: "OnePage 演示模式" };
	if (isFileCookerPresentation(body)) return { active: true, source: "File Cooker 演示模式" };
	if (matchesCustomSelector(customSelector, body)) {
		return { active: true, source: `自定义选择器 ${customSelector.trim()}` };
	}
	return { active: false, source: null };
}

// ------------------------------------------------------------------ 来源信息

export interface InteropSource {
	/** 稳定 id，给测试和钥匙用 */
	id: string;
	name: string;
	kind: "主题" | "插件";
	/** 一句话说清它是干什么的，以及和本插件的关系 */
	description: string;
	/** 项目主页（README / 兜底用） */
	url: string;
	/**
	 * Obsidian 商店页：直接在 Obsidian 里打开对应的主题/插件详情。
	 *
	 * 坑：两个 URI 的参数名不一样（Obsidian 内部实现）——
	 *   obsidian://show-plugin?id=<manifest.id>   → 插件浏览器的条目 key 是 id
	 *   obsidian://show-theme?name=<主题 name>     → 主题浏览器的条目 key 是 name（n[c.name]=c）
	 * 主题写 ?id= 会被静默忽略，点了没反应。
	 */
	storeUri: string;
	/** 按钮文案 */
	storeLabel: string;
	/** 命中说明，显示在卡片上 */
	detectedBy: string;
	detect: (body?: HTMLElement) => boolean;
}

/** 设置页「联动来源」卡片的数据源；顺序就是展示顺序 */
export const INTEROP_SOURCES: InteropSource[] = [
	{
		id: "onepage",
		name: "OnePage",
		kind: "主题",
		description:
			"macOS 原生风格的 Obsidian 主题：暖白纸张（浅色）/ 暖棕·冷锚（暗色）双配色。自带「演示模式」——一键放大字号、隐藏侧栏与状态栏，适合投屏阅读。",
		url: "https://github.com/ivaneye/OnePage",
		storeUri: "obsidian://show-theme?name=OnePage",
		storeLabel: "在主题库中查看",
		detectedBy: "body.demo-mode",
		detect: (body) => isOnepageDemoMode(body),
	},
	{
		id: "file-cooker",
		name: "File Cooker",
		kind: "插件",
		description:
			"批量处理笔记的插件：把剪贴板、当前文件、搜索结果、Dataview / Bases 查询结果当食材，一条命令完成移动、重命名、改属性、合并、删除、同步 flomo、加入 Canvas。自带「开始演示」命令。",
		url: "https://github.com/ivaneye/obsidian-files-cooker",
		storeUri: "obsidian://show-plugin?id=obsidian-file-cooker",
		storeLabel: "在插件库中查看",
		detectedBy: "正文字号 ≥ 20px",
		detect: (body) => isFileCookerPresentation(body),
	},
];

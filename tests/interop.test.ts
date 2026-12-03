import { describe, expect, it } from "vitest";
import {
	detectPresentation,
	INTEROP_SOURCES,
	isFileCookerPresentation,
	isOnepageDemoMode,
	matchesCustomSelector,
} from "../src/interop";

/** 造一个假的 body：只需要 classList / style / matches / querySelector */
function fakeBody(options: { classes?: string[]; inlineVars?: Record<string, string>; matched?: string[] } = {}) {
	const classes = new Set(options.classes ?? []);
	const vars = options.inlineVars ?? {};
	const matched = new Set(options.matched ?? []);
	return {
		classList: {
			contains: (name: string) => classes.has(name),
		},
		style: {
			getPropertyValue: (name: string) => vars[name] ?? "",
		},
		matches: (selector: string) => matched.has(selector),
		querySelector: (selector: string) => (matched.has(selector) ? {} : null),
	} as unknown as HTMLElement;
}

describe("演示模式检测", () => {
	it("OnePage：body 有 demo-mode 就是演示中", () => {
		expect(isOnepageDemoMode(fakeBody({ classes: ["demo-mode"] }))).toBe(true);
		expect(isOnepageDemoMode(fakeBody())).toBe(false);
	});

	it("File Cooker：内联字号 >= 20px 算演示（它开始演示时设 26px）", () => {
		expect(isFileCookerPresentation(fakeBody({ inlineVars: { "--font-text-size": "26px" } }))).toBe(true);
		expect(isFileCookerPresentation(fakeBody({ inlineVars: { "--font-text-size": "20px" } }))).toBe(true);
		expect(isFileCookerPresentation(fakeBody({ inlineVars: { "--font-text-size": "16px" } }))).toBe(false);
		expect(isFileCookerPresentation(fakeBody({ inlineVars: { "--font-text-size": "26" } }))).toBe(true);
		expect(isFileCookerPresentation(fakeBody())).toBe(false);
	});

	it("自定义选择器：命中 body 或子元素都算", () => {
		expect(matchesCustomSelector("body.foo", fakeBody({ matched: ["body.foo"] }))).toBe(true);
		expect(matchesCustomSelector(".bar", fakeBody({ matched: [".bar"] }))).toBe(true);
		expect(matchesCustomSelector(".bar", fakeBody())).toBe(false);
	});

	it("空选择器 / 非法选择器不抛异常", () => {
		expect(matchesCustomSelector("   ", fakeBody())).toBe(false);
		const broken = {
			classList: { contains: () => false },
			style: { getPropertyValue: () => "" },
			matches: () => {
				throw new Error("bad selector");
			},
			querySelector: () => null,
		} as unknown as HTMLElement;
		expect(matchesCustomSelector("!!!", broken)).toBe(false);
	});

	it("detectPresentation 给出具体来源，优先级 OnePage > File Cooker > 自定义", () => {
		const onepage = detectPresentation("", fakeBody({ classes: ["demo-mode"] }));
		expect(onepage).toEqual({ active: true, source: "OnePage 演示模式" });

		const cooker = detectPresentation("", fakeBody({ inlineVars: { "--font-text-size": "26px" } }));
		expect(cooker.source).toContain("File Cooker");

		const custom = detectPresentation(".is-presenting", fakeBody({ matched: [".is-presenting"] }));
		expect(custom.source).toContain("自定义选择器");

		expect(detectPresentation("", fakeBody()).active).toBe(false);
	});
});

describe("联动来源卡片数据", () => {
	it("主题 URI 必须带 ?name=（带 ?id= 会被 Obsidian 静默忽略）", () => {
		const theme = INTEROP_SOURCES.find((source) => source.kind === "主题");
		expect(theme?.storeUri).toContain("?name=");
		expect(theme?.storeUri).not.toContain("?id=");
	});

	it("主题用 ?name=、插件用 ?id=，别写反", () => {
		expect(INTEROP_SOURCES.map((source) => source.storeUri)).toEqual([
			"obsidian://show-theme?name=OnePage",
			"obsidian://show-plugin?id=obsidian-file-cooker",
		]);
		expect(INTEROP_SOURCES.map((source) => source.storeLabel)).toEqual([
			"在主题库中查看",
			"在插件库中查看",
		]);
	});

	it("仍然保留项目主页，供 README / 兜底使用", () => {
		expect(INTEROP_SOURCES.map((source) => source.url)).toEqual([
			"https://github.com/ivaneye/OnePage",
			"https://github.com/ivaneye/obsidian-files-cooker",
		]);
	});

	it("名称/类型/说明齐全，说明能说清它是干什么的", () => {
		for (const source of INTEROP_SOURCES) {
			expect(source.name.length).toBeGreaterThan(0);
			expect(["主题", "插件"]).toContain(source.kind);
			expect(source.description.length).toBeGreaterThan(20);
			expect(source.detectedBy.length).toBeGreaterThan(0);
		}
		expect(INTEROP_SOURCES[0].kind).toBe("主题");
		expect(INTEROP_SOURCES[1].kind).toBe("插件");
	});

	it("detect 按各自的方式判断命中", () => {
		expect(INTEROP_SOURCES[0].detect(fakeBody({ classes: ["demo-mode"] }))).toBe(true);
		expect(INTEROP_SOURCES[1].detect(fakeBody({ inlineVars: { "--font-text-size": "26px" } }))).toBe(true);
		expect(INTEROP_SOURCES[0].detect(fakeBody())).toBe(false);
		expect(INTEROP_SOURCES[1].detect(fakeBody())).toBe(false);
	});
});

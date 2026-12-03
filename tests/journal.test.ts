import { describe, expect, it } from "vitest";
import { formatDatePattern, formatRestLine, resolveJournalPath } from "../src/journal";

describe("formatDatePattern", () => {
	const date = new Date(2026, 9, 6, 9, 5, 3); // 2026-10-06 09:05:03

	it("常见 token", () => {
		expect(formatDatePattern("YYYY-MM-DD", date)).toBe("2026-10-06");
		expect(formatDatePattern("YY/M/D", date)).toBe("26/10/6");
		expect(formatDatePattern("HH:mm:ss", date)).toBe("09:05:03");
	});

	it("保留字面量（目录分隔符、下划线）", () => {
		expect(formatDatePattern("日记/2026/YYYY-MM", date)).toBe("日记/2026/2026-10");
		expect(formatDatePattern("YYYY_MM", date)).toBe("2026_10");
	});

	it("MM 不会被 M 抢走", () => {
		expect(formatDatePattern("M-MM", date)).toBe("10-10");
	});
});

describe("formatRestLine", () => {
	const at = new Date(2026, 9, 26, 14, 32);

	it("完成一条", () => {
		expect(formatRestLine({ at, seconds: 20, completed: true })).toBe("- 14:32 远眺 20s ✅\n");
	});

	it("跳过带原因", () => {
		const line = formatRestLine({ at, seconds: 20, completed: false, detail: "屏幕已经亮了 30 分钟" });
		expect(line).toContain("⏭ 跳过");
		expect(line).toContain("（屏幕已经亮了 30 分钟）");
	});
});

describe("resolveJournalPath", () => {
	const now = new Date(2026, 9, 26, 14, 32);

	it("用户填格式时按格式算，并补 .md", () => {
		expect(resolveJournalPath(null, "日记/YYYY-MM-DD", now)).toBe("日记/2026-10-26.md");
		expect(resolveJournalPath(null, "daily/YYYYMMDD.md", now)).toBe("daily/20261026.md");
	});

	it("留空时跟随核心 Daily Notes 配置", () => {
		const app = {
			internalPlugins: {
				getPluginById: () => ({ instance: { options: { folder: "Journals", format: "YYYY-MM-DD" } } }),
			},
		} as any;
		expect(resolveJournalPath(app, "", now)).toBe("Journals/2026-10-26.md");
	});

	it("没有 Daily Notes 就往 vault 根目录放 YYYY-MM-DD.md", () => {
		expect(resolveJournalPath(null, "", now)).toBe("2026-10-26.md");
	});
});

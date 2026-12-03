import { describe, expect, it } from "vitest";
import { pickDisplays } from "../src/multi-overlay";

const display = (id: string, x: number, y: number) => ({
	id,
	bounds: { x, y, width: 1920, height: 1080 },
});

const MAIN = { x: 0, y: 0, width: 1440, height: 900 }; // 落在第一块屏里

describe("pickDisplays", () => {
	const displays = [display("main", 0, 0), display("second", 1920, 0)];

	it("只覆盖 Obsidian 不在的那块屏", () => {
		const picked = pickDisplays(displays, MAIN, false);
		expect(picked.map((d) => d.id)).toEqual(["second"]);
	});

	it("Obsidian 不在前台时全铺", () => {
		const picked = pickDisplays(displays, MAIN, true);
		expect(picked).toHaveLength(2);
	});

	it("不知道主窗口位置时全铺", () => {
		expect(pickDisplays(displays, null, false)).toHaveLength(2);
	});

	it("只有一块屏时不会返回空数组（否则就白铺了）", () => {
		const single = [display("main", 0, 0)];
		expect(pickDisplays(single, MAIN, false)).toHaveLength(1);
	});

	it("主窗口坐标落在屏幕外时也全铺", () => {
		const offscreen = { x: -5000, y: -5000, width: 100, height: 100 };
		expect(pickDisplays(displays, offscreen, false)).toHaveLength(2);
	});

	it("没有显示器就返回空", () => {
		expect(pickDisplays([], MAIN, true)).toEqual([]);
	});
});

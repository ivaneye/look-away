import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/settings";

describe("mergeSettings", () => {
	it("空数据回落到默认值", () => {
		expect(mergeSettings(null)).toEqual(DEFAULT_SETTINGS);
		expect(mergeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
	});

	it("默认开启共享清零，且 20 / 30 分钟", () => {
		const s = mergeSettings(null);
		expect(s.sharedReset).toBe(true);
		expect(s.obsidianMinutes).toBe(20);
		expect(s.screenMinutes).toBe(30);
		expect(s.countdownSeconds).toBe(20);
	});

	it("提示音音量默认 90，越界夹回 10–100", () => {
		expect(mergeSettings(null).soundVolume).toBe(90);
		expect(mergeSettings({ soundVolume: 9999 }).soundVolume).toBe(100);
		expect(mergeSettings({ soundVolume: -5 }).soundVolume).toBe(10);
		expect(mergeSettings({ soundVolume: "abc" as any }).soundVolume).toBe(90);
	});

	it("打字推迟默认开，长按跳过默认 0", () => {
		const s = mergeSettings(null);
		expect(s.deferWhileTyping).toBe(true);
		expect(s.skipHoldSeconds).toBe(0);
		expect(mergeSettings({ skipHoldSeconds: 99 }).skipHoldSeconds).toBe(3);
	});

	it("越界值被夹回合法区间", () => {
		const s = mergeSettings({ obsidianMinutes: 9999, screenMinutes: -5, countdownSeconds: 0 });
		expect(s.obsidianMinutes).toBe(180);
		expect(s.screenMinutes).toBe(1);
		expect(s.countdownSeconds).toBe(5);
	});

	it("非数字回落默认值", () => {
		const s = mergeSettings({ obsidianMinutes: "abc" as any });
		expect(s.obsidianMinutes).toBe(20);
	});

	it("清零阈值必须大于暂停阈值", () => {
		const s = mergeSettings({ idlePauseSeconds: 300, idleResetSeconds: 120 });
		expect(s.idleResetSeconds).toBeGreaterThan(s.idlePauseSeconds);
	});

	it("布尔项写成 false 不会被默认值覆盖", () => {
		const s = mergeSettings({ sharedReset: false, systemNotification: false, enabled: false });
		expect(s.sharedReset).toBe(false);
		expect(s.systemNotification).toBe(false);
		expect(s.enabled).toBe(false);
	});

	it("单次采样时长默认 20 秒，越界夹回 5–30", () => {
		// 短窗口会把 1 次眨眼换算成 12 次/分，默认值必须够长
		expect(mergeSettings(null).cameraSampleSeconds).toBe(20);
		expect(mergeSettings({ cameraSampleSeconds: 1 }).cameraSampleSeconds).toBe(5);
		expect(mergeSettings({ cameraSampleSeconds: 999 }).cameraSampleSeconds).toBe(30);
	});
});

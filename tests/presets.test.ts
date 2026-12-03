import { describe, expect, it } from "vitest";
import { findPreset, matchPreset, PRESET_KEYS, PRESETS } from "../src/presets";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/settings";

describe("预设档位", () => {
	it("三档都在，且都有名字/说明/取值", () => {
		expect(PRESETS.map((p) => p.id)).toEqual(["light", "standard", "strict"]);
		for (const preset of PRESETS) {
			expect(preset.name.length).toBeGreaterThan(0);
			expect(preset.tagline.length).toBeGreaterThan(0);
			expect(preset.description.length).toBeGreaterThan(10);
			expect(Object.keys(preset.values).length).toBeGreaterThan(3);
		}
	});

	it("轻度提醒 = 不弹全屏、可点一下跳过", () => {
		const light = findPreset("light")!;
		expect(light.values.countdownEnabled).toBe(false);
		expect(light.values.skipHoldSeconds).toBe(0);
		expect(light.values.systemNotification).toBe(true);
	});

	it("强制休息 = 全屏 + 长按 3 秒 + 打字也打断", () => {
		const strict = findPreset("strict")!;
		expect(strict.values.countdownEnabled).toBe(true);
		expect(strict.values.skipHoldSeconds).toBe(3);
		expect(strict.values.deferWhileTyping).toBe(false);
	});

	it("默认设置命中「标准 20-20-20」", () => {
		expect(matchPreset(DEFAULT_SETTINGS)).toBe("standard");
	});

	it("应用预设后能匹配回该档位", () => {
		for (const preset of PRESETS) {
			const settings = mergeSettings({ ...DEFAULT_SETTINGS, ...preset.values });
			expect(matchPreset(settings)).toBe(preset.id);
		}
	});

	it("改过细项后变成自定义（null）", () => {
		const settings = mergeSettings({ ...DEFAULT_SETTINGS, skipHoldSeconds: 1 });
		expect(matchPreset(settings)).toBeNull();
	});

	it("预设不影响摄像头/日记这类场景设置", () => {
		for (const preset of PRESETS) {
			for (const key of Object.keys(preset.values)) {
				expect(key.startsWith("camera")).toBe(false);
				expect(key.startsWith("journal")).toBe(false);
			}
		}
	});

	it("判定键都是预设里确实给出的", () => {
		for (const preset of PRESETS) {
			for (const key of PRESET_KEYS) {
				expect(preset.values[key]).toBeDefined();
			}
		}
	});
});

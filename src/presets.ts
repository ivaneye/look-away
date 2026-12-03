import type { LookAwaySettings } from "./settings";

/**
 * 快捷预设：把一堆细粒度设置打包成"一句话能说清"的档位。
 *
 * 只覆盖「提醒强度和打断方式」，不动摄像头、日记、演示联动这些跟场景强相关的开关，
 * 免得用户切档位时把别的东西也顺手重置掉。
 */

export type PresetId = "light" | "standard" | "strict";

export interface Preset {
	id: PresetId;
	name: string;
	tagline: string;
	description: string;
	/** 点一下会写入的设置项 */
	values: Partial<LookAwaySettings>;
}

/** 判定"当前属于哪个档位"时只比对这些键 */
export const PRESET_KEYS: Array<keyof LookAwaySettings> = [
	"countdownEnabled",
	"systemNotification",
	"playSound",
	"skipHoldSeconds",
	"deferWhileTyping",
	"obsidianMinutes",
	"screenMinutes",
	"sharedReset",
];

export const PRESETS: Preset[] = [
	{
		id: "light",
		name: "轻度提醒",
		tagline: "只提醒，不打断",
		description: "不弹全屏遮罩，只用系统通知 + 提示音；点一下就能跳过。适合开会、演示、不想被打断的时候。",
		values: {
			countdownEnabled: false,
			systemNotification: true,
			playSound: true,
			skipHoldSeconds: 0,
			deferWhileTyping: true,
			obsidianMinutes: 20,
			screenMinutes: 30,
			sharedReset: true,
		},
	},
	{
		id: "standard",
		name: "标准 20-20-20",
		tagline: "全屏倒数 20 秒",
		description: "到点全屏盖住屏幕倒数 20 秒，逼你看远处；正在打字时会等停手 3 秒。日常默认。",
		values: {
			countdownEnabled: true,
			systemNotification: true,
			playSound: true,
			skipHoldSeconds: 0,
			deferWhileTyping: true,
			obsidianMinutes: 20,
			screenMinutes: 30,
			sharedReset: true,
		},
	},
	{
		id: "strict",
		name: "强制休息",
		tagline: "打断使用",
		description: "全屏遮罩必须走完；跳过要长按 3 秒；打字中也不推迟。适合明知自己会忽略提醒的时候。",
		values: {
			countdownEnabled: true,
			systemNotification: true,
			playSound: true,
			skipHoldSeconds: 3,
			deferWhileTyping: false,
			obsidianMinutes: 20,
			screenMinutes: 30,
			sharedReset: true,
		},
	},
];

export function findPreset(id: PresetId): Preset | undefined {
	return PRESETS.find((preset) => preset.id === id);
}

/** 当前设置命中哪个预设；都不完全一致就返回 null（说明是自定义） */
export function matchPreset(settings: LookAwaySettings): PresetId | null {
	for (const preset of PRESETS) {
		const matches = PRESET_KEYS.every((key) => settings[key] === preset.values[key]);
		if (matches) return preset.id;
	}
	return null;
}

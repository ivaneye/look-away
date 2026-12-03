import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playChime, resetChimeContext, soundChannelLabel } from "../src/sound";

let ctxInstances = 0;

interface FakeCtxOptions {
	state?: string;
	/** resume 后变成什么状态；传 "suspended" 表示唤醒失败 */
	resumeTo?: string;
	throws?: boolean;
}

/** 假 AudioContext：记录 oscillator 数量、resume 次数 */
function fakeAudioContext(options: FakeCtxOptions = {}) {
	const created: string[] = [];
	/** 记录包络峰值，用来验证音量缩放 */
	const ramps: number[] = [];
	let last: any = null;

	class FakeCtx {
		currentTime = 0;
		destination = {};
		state = options.state ?? "running";
		resumed = 0;

		constructor() {
			ctxInstances += 1;
			last = this;
			if (options.throws) throw new Error("no audio device");
		}
		resume(): Promise<void> {
			this.resumed += 1;
			this.state = options.resumeTo ?? "running";
			return Promise.resolve();
		}
		createOscillator() {
			created.push("oscillator");
			return {
				type: "sine",
				frequency: { setValueAtTime: () => {} },
				connect: () => ({}),
				start: () => {},
				stop: () => {},
			};
		}
		createGain() {
			created.push("gain");
			return {
				gain: {
					value: 1,
					setValueAtTime: () => {},
					exponentialRampToValueAtTime: (value: number) => {
						ramps.push(value);
					},
				},
				connect: () => ({}),
			};
		}
		createDynamicsCompressor() {
			return {
				threshold: { value: 0 },
				knee: { value: 0 },
				ratio: { value: 0 },
				attack: { value: 0 },
				release: { value: 0 },
				connect: () => ({}),
			};
		}
	}

	return { FakeCtx, created, ramps, getCtx: () => last };
}

class FakeAudioElement {
	static played = 0;
	volume = 1;
	constructor(public src: string) {}
	async play(): Promise<void> {
		FakeAudioElement.played += 1;
	}
	pause(): void {}
}

/** 装一个假 window：AudioContext / Audio / require 按需给 */
function installWindow(opts: {
	AudioContext?: any;
	Audio?: any;
	remote?: any;
	requireThrows?: boolean;
}) {
	const requireFn = (name: string) => {
		if (opts.requireThrows) throw new Error(`cannot require ${name}`);
		if (name === "electron") return opts.remote ? { remote: opts.remote } : {};
		return {};
	};
	(globalThis as any).window = {
		AudioContext: opts.AudioContext,
		Audio: opts.Audio,
		require: requireFn,
		// 让 WAKE_TIMEOUT 之类的等待立即完成，测试不用真等
		setTimeout: (fn: any) => fn(),
	};
}

describe("playChime", () => {
	beforeEach(() => {
		ctxInstances = 0;
		FakeAudioElement.played = 0;
		resetChimeContext();
	});

	afterEach(() => {
		resetChimeContext();
		delete (globalThis as any).window;
		vi.restoreAllMocks();
	});

	it("WebAudio 正常时走 WebAudio，每个音叠 3 个谐波（共 6 个 oscillator）", async () => {
		const { FakeCtx, created } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx });

		const out = await playChime();
		expect(out.played).toBe(true);
		expect(out.channel).toBe("webaudio");
		expect(created.filter((c) => c === "oscillator")).toHaveLength(6);
	});

	it("AudioContext 一开始是 suspended 时先 resume 再放音", async () => {
		const { FakeCtx, getCtx, created } = fakeAudioContext({ state: "suspended", resumeTo: "running" });
		installWindow({ AudioContext: FakeCtx });

		const out = await playChime();
		expect(out.channel).toBe("webaudio");
		expect(getCtx().resumed).toBe(1);
		expect(created.filter((c) => c === "oscillator")).toHaveLength(6);
	});

	it("resume 唤不醒时降级到 <audio> 播 WAV", async () => {
		const { FakeCtx } = fakeAudioContext({ state: "suspended", resumeTo: "suspended" });
		installWindow({ AudioContext: FakeCtx, Audio: FakeAudioElement });

		const out = await playChime();
		expect(out.played).toBe(true);
		expect(out.channel).toBe("audio-element");
		expect(FakeAudioElement.played).toBe(1);
	});

	it("没有 AudioContext 时直接用 <audio> 兜底", async () => {
		installWindow({ Audio: FakeAudioElement });

		const out = await playChime();
		expect(out.channel).toBe("audio-element");
	});

	it("两条音频通道都没了就用 Electron shell.beep", async () => {
		const beep = vi.fn();
		installWindow({ remote: { shell: { beep } } });

		const out = await playChime();
		expect(out.channel).toBe("system-beep");
		expect(beep).toHaveBeenCalledOnce();
	});

	it("全都不行时返回失败原因，而不是抛异常", async () => {
		installWindow({ requireThrows: true });

		const out = await playChime();
		expect(out.played).toBe(false);
		expect(out.channel).toBe("none");
		expect(out.reason).toContain("WebAudio");
		expect(out.reason).toContain("系统提示音");
	});

	it("复用同一份 AudioContext，不重复新建", async () => {
		const { FakeCtx, created } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx });

		await playChime();
		await playChime();

		expect(created.filter((c) => c === "oscillator")).toHaveLength(12);
		expect(ctxInstances).toBe(1);
	});

	it("AudioContext 构造抛错时不炸，继续降级", async () => {
		const { FakeCtx } = fakeAudioContext({ throws: true });
		installWindow({ AudioContext: FakeCtx, Audio: FakeAudioElement });

		const out = await playChime();
		expect(out.channel).toBe("audio-element");
	});
});

describe("音量", () => {
	beforeEach(() => {
		ctxInstances = 0;
		resetChimeContext();
	});

	afterEach(() => {
		resetChimeContext();
		delete (globalThis as any).window;
	});

	it("默认音量接近满刻度（和系统提示音一个量级）", async () => {
		const { FakeCtx, ramps } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx });

		await playChime();
		expect(Math.max(...ramps)).toBeGreaterThan(0.9);
	});

	it("音量 50% 时包络峰值减半", async () => {
		const { FakeCtx, ramps } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx });

		const full = await (async () => {
			const peaks: number[] = [];
			await playChime(100);
			peaks.push(...ramps);
			return Math.max(...peaks);
		})();

		resetChimeContext();
		const { FakeCtx: FakeCtx2, ramps: ramps2 } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx2 });
		await playChime(50);

		expect(Math.max(...ramps2)).toBeCloseTo(full / 2, 2);
	});

	it("音量越界会被夹回 10%–100%", async () => {
		const { FakeCtx, ramps } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx });

		await playChime(1);
		expect(Math.max(...ramps)).toBeLessThan(0.15);

		resetChimeContext();
		const { FakeCtx: FakeCtx2, ramps: ramps2 } = fakeAudioContext();
		installWindow({ AudioContext: FakeCtx2 });
		await playChime(9999);
		expect(Math.max(...ramps2)).toBeLessThanOrEqual(1);
	});
});

describe("soundChannelLabel", () => {
	it("给每个通道一个中文名", () => {
		expect(soundChannelLabel("webaudio")).toContain("WebAudio");
		expect(soundChannelLabel("audio-element")).toContain("audio");
		expect(soundChannelLabel("system-beep")).toContain("系统");
		expect(soundChannelLabel("none")).toContain("无");
	});
});

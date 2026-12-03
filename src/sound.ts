import { getRemote, remoteModule } from "./electron";

/**
 * 应用内提示音。
 *
 * 为什么不用音频文件：插件只想发一声「叮咚」，打包 wav/mp3 不划算。
 * 但 WebAudio 在 Electron 里可能因为自动播放策略而「成功调度、实际不出声」，
 * 所以这里做成三级降级 + 明确回报结果，别再静默失败：
 *   1. WebAudio（现场合成）
 *   2. <audio> + 内存里拼出来的 WAV（绕开 AudioContext 状态问题）
 *   3. Electron shell.beep()（macOS 系统提示音）
 * 系统通知自己带声音时不要调这里，否则会响两声。
 *
 * 音色设计：纯正弦在同峰值下听起来比系统提示音弱不少（系统提示音是宽带的）。
 * 所以每个音用 基频 + 2 次 + 3 次谐波 叠出厚度，峰值归一化到接近满刻度，
 * 再挂一个只兜底削波的限幅器——响度向系统提示音看齐，但不削出破音。
 */

interface Note {
	freq: number;
	start: number;
	length: number;
}

/** 提醒音：A5 → D6，第二个音略长，听起来像「叮—咚」 */
const NOTES: Note[] = [
	{ freq: 880, start: 0, length: 0.2 },
	{ freq: 1174.66, start: 0.17, length: 0.32 },
];

/** 谐波配比：基频 + 2 次 + 3 次，叠出来更亮更厚 */
const PARTIALS = [
	{ ratio: 1, amp: 1 },
	{ ratio: 2, amp: 0.32 },
	{ ratio: 3, amp: 0.14 },
];
const PARTIAL_SUM = PARTIALS.reduce((sum, p) => sum + p.amp, 0);

/** 归一化到接近满刻度的峰值，剩下的交给限幅器 */
const MASTER_PEAK = 0.95;

/** 等 resume 生效的最长时间，超时就认为 WebAudio 出不了声 */
const WAKE_TIMEOUT_MS = 300;

export type SoundChannel = "webaudio" | "audio-element" | "system-beep" | "none";

export interface SoundOutcome {
	played: boolean;
	channel: SoundChannel;
	reason?: string;
}

/**
 * 复用同一个 AudioContext：Chromium 对同时存在的 context 数量有限制，
 * 而且每次新建容易撞上自动播放策略（新建的 context 可能是 suspended）。
 */
let sharedCtx: any = null;
let sharedLimiter: any = null;

function getContext(): any {
	if (sharedCtx) return sharedCtx;
	const win = window as any;
	const Ctor = win?.AudioContext ?? win?.webkitAudioContext;
	if (typeof Ctor !== "function") return null;
	try {
		sharedCtx = new Ctor();
		sharedLimiter = null;
	} catch {
		sharedCtx = null;
	}
	return sharedCtx;
}

/** 只做安全削波的限幅器：-2dBFS 起压、20:1，基本听不出音染 */
function getLimiter(ctx: any): any {
	if (sharedLimiter) return sharedLimiter;
	try {
		const limiter = ctx.createDynamicsCompressor();
		limiter.threshold.value = -2;
		limiter.knee.value = 0;
		limiter.ratio.value = 20;
		limiter.attack.value = 0.002;
		limiter.release.value = 0.1;
		limiter.connect(ctx.destination);
		sharedLimiter = limiter;
	} catch {
		sharedLimiter = null;
	}
	return sharedLimiter;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * 在用户第一次点击/按键时把 AudioContext 唤醒。
 * 到点提醒时用户往往不在交互，如果那时才新建 context，会被自动播放策略挂起、
 * 只剩「调度成功但不出声」。
 */
export function primeAudio(): void {
	const ctx = getContext();
	if (!ctx) return;
	if (ctx.state === "suspended") void ctx.resume?.();
}

function scheduleNote(
	ctx: any,
	note: { freq: number; start: number; length: number },
	start0: number,
	peak: number,
): void {
	const start = start0 + note.start;
	const stop = start + note.length;
	const out = getLimiter(ctx) ?? ctx.destination;

	const envelope = ctx.createGain();
	// 8ms 起音 → 40ms 内落到 60%，再指数衰减到 0，避免爆音又保持「响」
	envelope.gain.setValueAtTime(0.0001, start);
	envelope.gain.exponentialRampToValueAtTime(peak, start + 0.008);
	envelope.gain.exponentialRampToValueAtTime(peak * 0.6, start + 0.04);
	envelope.gain.exponentialRampToValueAtTime(0.0001, stop);
	envelope.connect(out);

	for (const partial of PARTIALS) {
		const osc = ctx.createOscillator();
		const gain = ctx.createGain();
		osc.type = "sine";
		osc.frequency.setValueAtTime(note.freq * partial.ratio, start);
		gain.gain.value = partial.amp / PARTIAL_SUM;
		osc.connect(gain);
		gain.connect(envelope);
		osc.start(start);
		osc.stop(stop + 0.02);
	}
}

function scheduleChime(ctx: any, volume: number): void {
	const start0 = ctx.currentTime + 0.02;
	const peak = MASTER_PEAK * clampVolume(volume);
	for (const note of NOTES) scheduleNote(ctx, note, start0, peak);
}

/** 音量百分比 → 0.1–1.0，越界一律夹回来 */
function clampVolume(volume: number): number {
	const n = Number(volume);
	if (!Number.isFinite(n)) return 1;
	return Math.min(1, Math.max(0.1, n / 100));
}

async function playViaWebAudio(volume: number): Promise<SoundOutcome> {
	const ctx = getContext();
	if (!ctx) return { played: false, channel: "none", reason: "没有 AudioContext" };

	try {
		if (ctx.state === "suspended") await ctx.resume?.();
	} catch (err) {
		return { played: false, channel: "webaudio", reason: `resume 失败：${String(err)}` };
	}

	// resume 是异步的，给它一点时间；还是 suspended 就说明被策略挡住了
	if (ctx.state === "suspended") await delay(WAKE_TIMEOUT_MS);
	if (ctx.state !== "running") {
		return { played: false, channel: "webaudio", reason: `AudioContext 状态是 ${ctx.state}` };
	}

	try {
		scheduleChime(ctx, volume);
		return { played: true, channel: "webaudio" };
	} catch (err) {
		return { played: false, channel: "webaudio", reason: `调度失败：${String(err)}` };
	}
}

/** 现场拼一个 WAV（44 字节头 + PCM），给 <audio> 兜底用 */
function buildWavBlob(volume: number, sampleRate = 44100): Blob | null {
	const notes = NOTES;
	const gap = 0.03;
	const totalDur = notes.reduce((sum, n) => sum + n.start + n.length, 0);
	const totalFrames = Math.ceil((totalDur + gap) * sampleRate) + 512;

	const pcm = new Int16Array(totalFrames);
	let cursor = 0;
	for (const note of notes) {
		const noteStart = Math.floor((note.start + 0) * sampleRate);
		const len = Math.floor(note.length * sampleRate);
		const attackFrames = Math.max(1, Math.floor(0.008 * sampleRate));
		for (let k = 0; k < len; k += 1) {
			const index = noteStart + k;
			if (index >= totalFrames) break;
			const t = k / sampleRate;
			const attack = Math.min(1, k / attackFrames);
			// 和 WebAudio 版本同一套谐波比例
			const wave =
				PARTIALS.reduce((sum, p) => sum + (p.amp / PARTIAL_SUM) * Math.sin(2 * Math.PI * note.freq * p.ratio * t), 0);
			const decay = Math.exp((-3.2 * t) / note.length);
			const value = MASTER_PEAK * clampVolume(volume) * attack * decay * wave;
			const mixed = pcm[index] + Math.round(Math.max(-1, Math.min(1, value)) * 32767);
			pcm[index] = Math.max(-32768, Math.min(32767, mixed));
		}
		cursor = Math.max(cursor, noteStart + len);
	}

	const frames = Math.max(cursor, 1);
	const dataBytes = frames * 2;
	const buffer = new ArrayBuffer(44 + dataBytes);
	const view = new DataView(buffer);
	const writeAscii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
	};

	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataBytes, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true); // fmt chunk 大小
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, 1, true); // 单声道
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true); // 字节率
	view.setUint16(32, 2, true); // block align
	view.setUint16(34, 16, true); // 位深
	writeAscii(36, "data");
	view.setUint32(40, dataBytes, true);

	new Int16Array(buffer, 44, frames).set(pcm.subarray(0, frames));
	return new Blob([buffer], { type: "audio/wav" });
}

async function playViaAudioElement(volume: number): Promise<SoundOutcome> {
	const Ctor = (window as any).Audio;
	if (typeof Ctor !== "function") return { played: false, channel: "none", reason: "没有 Audio 构造器" };

	let url: string | null = null;
	try {
		const blob = buildWavBlob(volume);
		if (!blob) return { played: false, channel: "audio-element", reason: "生成 WAV 失败" };
		url = URL.createObjectURL(blob);
		const el = new Ctor(url);
		el.volume = clampVolume(volume);
		await el.play();
		window.setTimeout(() => {
			try {
				el.pause?.();
				if (url) URL.revokeObjectURL(url);
			} catch {
				/* 忽略 */
			}
		}, 2500);
		return { played: true, channel: "audio-element" };
	} catch (err) {
		if (url) {
			try {
				URL.revokeObjectURL(url);
			} catch {
				/* 忽略 */
			}
		}
		return { played: false, channel: "audio-element", reason: `play() 失败：${String(err)}` };
	}
}

function playViaSystemBeep(): SoundOutcome {
	const shell = remoteModule(getRemote(), "shell");
	if (!shell?.beep) return { played: false, channel: "none", reason: "Electron shell.beep 不可用" };
	try {
		shell.beep();
		return { played: true, channel: "system-beep" };
	} catch (err) {
		return { played: false, channel: "system-beep", reason: `beep 失败：${String(err)}` };
	}
}

/** 播放提示音，按 WebAudio → <audio> → 系统提示音 依次降级。volume 是 10–100 的百分比 */
export async function playChime(volume = 100): Promise<SoundOutcome> {
	const reasons: string[] = [];

	const viaWebAudio = await playViaWebAudio(volume);
	if (viaWebAudio.played) return viaWebAudio;
	if (viaWebAudio.reason) reasons.push(`WebAudio：${viaWebAudio.reason}`);

	const viaAudioElement = await playViaAudioElement(volume);
	if (viaAudioElement.played) return viaAudioElement;
	if (viaAudioElement.reason) reasons.push(`audio 元素：${viaAudioElement.reason}`);

	const viaBeep = playViaSystemBeep();
	if (viaBeep.played) return viaBeep;
	if (viaBeep.reason) reasons.push(`系统提示音：${viaBeep.reason}`);

	return { played: false, channel: "none", reason: reasons.join("；") };
}

/** 诊断面板用（不要为了探测而新建 AudioContext，只报告现状） */
export function describeSoundSupport(): string {
	const win = window as any;
	const hasCtor = typeof (win?.AudioContext ?? win?.webkitAudioContext) === "function";
	const webAudioState = sharedCtx ? String(sharedCtx.state ?? "unknown") : hasCtor ? "未创建（首次播放时创建）" : "不可用";
	const hasAudioElement = typeof win?.Audio === "function";
	const hasBeep = !!remoteModule(getRemote(), "shell")?.beep;
	return [
		`WebAudio：${webAudioState}`,
		`<audio>：${hasAudioElement ? "可用" : "不可用"}`,
		`系统提示音：${hasBeep ? "可用" : "不可用"}`,
	].join("，");
}

export function soundChannelLabel(channel: SoundChannel): string {
	switch (channel) {
		case "webaudio":
			return "WebAudio 合成音";
		case "audio-element":
			return "<audio> 播放";
		case "system-beep":
			return "系统提示音";
		default:
			return "无可用通道";
	}
}

/** 单测用：丢掉缓存的 AudioContext */
export function resetChimeContext(): void {
	try {
		void sharedCtx?.close?.();
	} catch {
		/* 忽略 */
	}
	sharedCtx = null;
	sharedLimiter = null;
}

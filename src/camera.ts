import { BlinkCounter, estimateDistanceCm, eyeBandLuminance } from "./vision";

/**
 * 摄像头监控（实验性）。
 *
 * 设计原则：**只在采样时开摄像头**，采完立刻 stop track，系统指示灯只会亮几秒。
 *
 * 抓帧有三条路，按可靠性从高到低降级：
 *   1. `<video>` + drawImage —— 常规情况最快
 *   2. `ImageCapture.grabFrame()` —— 直接把轨道帧抓成 ImageBitmap，不依赖渲染管线；
 *      专治"流拿到了、但 <video> 一直 readyState=0 / play() 不 resolve"（典型是连续互通相机）
 *   3. `MediaStreamTrackProcessor` —— 最后一条路，从轨道读 VideoFrame
 */

export interface CameraSupport {
	/** 有没有 getUserMedia（渲染进程能不能要摄像头） */
	getUserMedia: boolean;
	/** 有没有 Shape Detection API 的 FaceDetector —— 没有就测不了距离 */
	faceDetector: boolean;
	/** 有没有 ImageCapture（<video> 出不了帧时的兜底） */
	imageCapture: boolean;
	/** 安全上下文；不是的话 getUserMedia 会直接拒绝 */
	secureContext: boolean;
}

export interface CameraSampleOptions {
	/** 采样多少秒 */
	seconds: number;
	/** 把实时画面挂到这里（设置页的预览区），不给就隐藏挂载 */
	previewEl?: HTMLElement;
	/** 单帧间隔，默认 120ms */
	frameIntervalMs?: number;
	/** 上一次还在跑时是否强行接管（手动「测一次」用） */
	force?: boolean;
	/** 指定摄像头 deviceId；空 = 系统默认 */
	deviceId?: string;
}

export interface CameraFinding {
	ok: boolean;
	/** 抓到的帧数 */
	frames: number;
	/** 检测到人脸的帧占比 0–1 */
	faceRatio: number;
	/** 估计距离（中位数），拿不到就是 null */
	distanceCm: number | null;
	/** 每分钟眨眼数（粗估）；采样窗口不足 10 秒时为 null，只看 blinkCount */
	blinksPerMin: number | null;
	/** 实际数到的眨眼次数（不受换算放大） */
	blinkCount: number;
	/** 计入眨眼的采样窗口秒数，率的真实分母 */
	blinkWindowSec: number | null;
	/** 实际采样秒数 */
	seconds: number;
	support: CameraSupport;
	/** 实际用的抓帧方式，给诊断看 */
	source?: string;
	/** 实际打开的设备（名称 + 尺寸 + muted 状态） */
	device?: string;
	reason?: string;
}

const FRAME_INTERVAL_MS = 120;
const PREVIEW_CLASS = "lookaway-camera-preview";
/** 没有预览区时用的"看不见但参与渲染"的挂载点 */
const TECH_CLASS = "lookaway-camera-tech";
/** getUserMedia 等太久大概率是系统权限弹窗没人点，别一直挂着 */
const OPEN_TIMEOUT_MS = 10_000;
/** <video> 多久不出画面就换抓帧方式 */
const VIDEO_READY_TIMEOUT_MS = 3000;
/** 一次采样的总时长上限（防止某个 await 卡死） */
const SESSION_SLACK_MS = 20_000;

/** Chromium 里 FaceDetector 的 Blink 运行时特性名（不是 ShapeDetection） */
export const FACE_DETECTOR_FLAG = "--enable-blink-features=FaceDetector";

/** 给用户复制的一行命令；注意必须先完全退出 Obsidian */
export function faceDetectorLaunchHint(): string {
	return `open -a Obsidian --args ${FACE_DETECTOR_FLAG}`;
}

function errText(err: unknown): string {
	if (!err) return "未知";
	const name = typeof (err as { name?: unknown }).name === "string" ? (err as { name: string }).name : "";
	const message = err instanceof Error ? err.message : typeof err === "string" ? err : "未知错误";
	return name ? `${name}: ${message}` : message;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error(message)), ms);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(err) => {
				window.clearTimeout(timer);
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** 等视频真的有画面（videoWidth > 0） */
async function waitForVideoSize(video: HTMLVideoElement, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (video.videoWidth > 0 && video.videoHeight > 0) return true;
		await delay(50);
	}
	return video.videoWidth > 0 && video.videoHeight > 0;
}

/**
 * 等设备真正开始出数据。
 * `track.muted === true` 意味着"设备连着但没有帧"——连续互通相机没连上、
 * 被别的 App 独占、虚拟摄像头、或者系统压根没启动采集设备，都是这个表现。
 */
async function waitForUnmuted(track: MediaStreamTrack, timeoutMs = 5000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!track.muted) return true;
		await delay(100);
	}
	return !track.muted;
}

/** 非标准 API 的构造器（ImageCapture / MediaStreamTrackProcessor / FaceDetector），都从 window 上惰性取 */
type GlobalConstructor = new (...args: any[]) => any;

/** window 在测试/极端环境下可能不存在：统一从这里取，拿不到就降级 */
function safeWindow(): (Window & typeof globalThis) | undefined {
	return typeof window === "undefined" ? undefined : window;
}

function pickGlobal(name: string): GlobalConstructor | null {
	const value = (safeWindow() as unknown as Record<string, unknown> | undefined)?.[name];
	return typeof value === "function" ? (value as GlobalConstructor) : null;
}

export function probeCameraSupport(): CameraSupport {
	const win = safeWindow();
	const media = navigator?.mediaDevices;
	return {
		getUserMedia: typeof media?.getUserMedia === "function",
		faceDetector: typeof (win as unknown as { FaceDetector?: unknown })?.FaceDetector === "function",
		imageCapture: typeof pickGlobal("ImageCapture") === "function",
		secureContext: win?.isSecureContext !== false,
	};
}

/** 列出可用摄像头（需要已授权，否则 label 是空的） */
export async function listCameras(): Promise<Array<{ id: string; label: string }>> {
	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		return devices
			.filter((device) => device.kind === "videoinput")
			.map((device, index) => ({ id: device.deviceId, label: device.label || `摄像头 ${index + 1}` }));
	} catch {
		return [];
	}
}

/** 系统层面的摄像头授权状态（granted / denied / prompt / unknown） */
export async function queryCameraPermission(): Promise<string> {
	try {
		const permissions = window.navigator?.permissions as
			| { query?: (descriptor: { name: string }) => Promise<{ state?: string }> }
			| undefined;
		if (typeof permissions?.query !== "function") return "unknown";
		const status = await permissions.query({ name: "camera" });
		return String(status?.state ?? "unknown");
	} catch {
		return "unknown";
	}
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** 保证传给 getImageData 的矩形在画布内，避免越界抛错 */
function clampBox(x: number, y: number, width: number, height: number, frameWidth: number, frameHeight: number) {
	const left = Math.max(0, Math.min(frameWidth - 1, Math.round(x)));
	const top = Math.max(0, Math.min(frameHeight - 1, Math.round(y)));
	const right = Math.max(left + 1, Math.min(frameWidth, Math.round(x + width)));
	const bottom = Math.max(top + 1, Math.min(frameHeight, Math.round(y + height)));
	return { x: left, y: top, width: right - left, height: bottom - top };
}

interface FrameSource {
	/** 抓一帧画到 canvas 上 */
	grab: () => Promise<void>;
	/** 方式说明，写进诊断 */
	note: string;
}

/**
 * 依次尝试三条抓帧路线，返回能用的那个。
 * 注意：切换路线时可能会改 canvas 尺寸（不同来源帧大小不同）。
 */
async function pickFrameSource(
	video: HTMLVideoElement,
	track: MediaStreamTrack,
	canvas: HTMLCanvasElement,
	ctx: CanvasRenderingContext2D,
	errors: string[],
): Promise<FrameSource | null> {
	// 1. <video>
	if (await waitForVideoSize(video, VIDEO_READY_TIMEOUT_MS)) {
		return {
			grab: async () => {
				ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
			},
			note: "<video>",
		};
	}
	errors.push(`<video> ${VIDEO_READY_TIMEOUT_MS}ms 内没有画面（readyState=${video.readyState}）`);

	// 2. ImageCapture：直接从轨道抓帧，不经过渲染管线
	const ImageCaptureCtor = pickGlobal("ImageCapture");
	if (ImageCaptureCtor) {
		try {
			const capture = new ImageCaptureCtor(track);
			const first = await withTimeout<any>(capture.grabFrame(), OPEN_TIMEOUT_MS, "ImageCapture.grabFrame 超时");
			canvas.width = first.width || canvas.width;
			canvas.height = first.height || canvas.height;
			ctx.drawImage(first, 0, 0, canvas.width, canvas.height);
			first.close?.();
			return {
				grab: async () => {
					const bitmap = await capture.grabFrame();
					ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
					bitmap.close?.();
				},
				note: "ImageCapture.grabFrame",
			};
		} catch (err) {
			errors.push(`ImageCapture 抓帧失败（${errText(err)}）`);
		}
	} else {
		errors.push("没有 ImageCapture");
	}

	// 3. MediaStreamTrackProcessor：从轨道读 VideoFrame
	const Processor = pickGlobal("MediaStreamTrackProcessor");
	if (Processor) {
		try {
			const reader = new Processor({ track }).readable.getReader();
			const readFrame = async () => {
				const result = await withTimeout<any>(reader.read(), OPEN_TIMEOUT_MS, "TrackProcessor 读帧超时");
				if (result.done || !result.value) throw new Error("轨道已结束");
				return result.value;
			};
			const first = await readFrame();
			canvas.width = first.displayWidth || first.codedWidth || canvas.width;
			canvas.height = first.displayHeight || first.codedHeight || canvas.height;
			ctx.drawImage(first, 0, 0, canvas.width, canvas.height);
			first.close?.();
			return {
				grab: async () => {
					const frame = await readFrame();
					ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
					frame.close?.();
				},
				note: "MediaStreamTrackProcessor",
			};
		} catch (err) {
			errors.push(`TrackProcessor 读帧失败（${errText(err)}）`);
		}
	} else {
		errors.push("没有 MediaStreamTrackProcessor");
	}

	return null;
}

function trackSettings(track: MediaStreamTrack): MediaTrackSettings & { deviceId?: string } {
	try {
		return track.getSettings?.() ?? {};
	} catch {
		return {};
	}
}

function describeTrack(track: MediaStreamTrack | undefined): string {
	if (!track) return "流里没有视频轨";
	const settings = trackSettings(track);
	const name = track.label || settings.deviceId?.slice(0, 8) || "未知设备";
	const flags = [`readyState=${track.readyState}`];
	// muted = 设备连着但不出数据（连续互通相机没连上、被别的 App 独占、虚拟摄像头都会这样）
	if (track.muted) flags.push("muted（设备没在出数据）");
	if (settings.width && settings.height) flags.push(`${settings.width}×${settings.height}`);
	return `${name}（${flags.join("，")}）`;
}

export class CameraMonitor {
	private stream: MediaStream | null = null;
	private running = false;
	/** 每次采样一个号；被 stop() 或新采样顶掉后，老的那次自动失效 */
	private sessionId = 0;

	isRunning(): boolean {
		return this.running;
	}

	/** 采一次样：开摄像头 → 抓若干帧 → 立刻关掉 */
	async sample(options: CameraSampleOptions): Promise<CameraFinding> {
		const support = probeCameraSupport();
		const empty: CameraFinding = {
			ok: false,
			frames: 0,
			faceRatio: 0,
			distanceCm: null,
			blinksPerMin: null,
			blinkCount: 0,
			blinkWindowSec: null,
			seconds: 0,
			support,
		};

		if (!support.getUserMedia) {
			return { ...empty, reason: "渲染进程没有 getUserMedia（Obsidian 可能禁止了摄像头）" };
		}
		// 后台采样正在跑：手动测试就接管它，别让人对着报错干瞪眼
		if (this.running && !options.force) return { ...empty, reason: "上一次采样还没结束" };
		if (this.running) this.stop();

		const mySession = ++this.sessionId;
		const isCurrent = () => mySession === this.sessionId;
		this.running = true;
		let video: HTMLVideoElement | null = null;
		/** 从发起请求开始算，只用来兜住"整个会话卡死" */
		const requestStartedAt = Date.now();

		try {
			const baseVideo: MediaTrackConstraints = { width: 640, height: 480 };
			const deviceId = options.deviceId?.trim();
			const openStream = () =>
				withTimeout(
					navigator.mediaDevices.getUserMedia({
						video: deviceId ? { ...baseVideo, deviceId: { exact: deviceId } } : { ...baseVideo, facingMode: "user" },
						audio: false,
					}),
					OPEN_TIMEOUT_MS,
					"打开摄像头超时（系统可能弹了权限提示，确认一下）",
				);

			let stream: MediaStream;
			try {
				stream = await openStream();
			} catch (err) {
				if (!deviceId) throw err;
				// 选定的设备被拔掉 / 换名字了：退回系统默认
				stream = await withTimeout(
					navigator.mediaDevices.getUserMedia({ video: { ...baseVideo, facingMode: "user" }, audio: false }),
					OPEN_TIMEOUT_MS,
					"打开摄像头超时（系统可能弹了权限提示，确认一下）",
				);
			}

			if (!isCurrent()) {
				stream.getTracks().forEach((track) => track.stop());
				return { ...empty, reason: "已被新的采样接管" };
			}
			this.stream = stream;

			const track = stream.getVideoTracks()[0];
			if (!track) return { ...empty, reason: "流里没有视频轨" };

			// muted 是"设备没在出数据"的直接信号：给它几秒暖机时间（连续互通相机尤其慢）
			const streaming = await waitForUnmuted(track, 5000);
			const device = describeTrack(track);
			if (!streaming) {
				return {
					...empty,
					seconds: (Date.now() - requestStartedAt) / 1000,
					device,
					reason: `设备打开了但 5 秒内没有开始出数据（${device}）。这通常意味着系统默认设备指向了 iPhone 连续互通相机或虚拟摄像头`,
				};
			}

			video = createEl("video");
			video.muted = true;
			video.playsInline = true;
			video.autoplay = true;
			video.setAttribute("playsinline", "");

			// 必须先入 DOM 再播：Chromium 对游离的 media 元素会推迟出帧
			video.className = options.previewEl ? PREVIEW_CLASS : TECH_CLASS;
			if (options.previewEl) options.previewEl.empty?.();
			(options.previewEl ?? activeDocument.body).appendChild(video);
			video.srcObject = stream;

			// play() 不阻塞太久：有些设备/管线永远不 resolve，靠后面的抓帧兜底
			const playError = await withTimeout(video.play(), VIDEO_READY_TIMEOUT_MS, "play() 超时")
				.then(() => null)
				.catch((err) => errText(err));

			const canvas = createEl("canvas");
			canvas.width = video.videoWidth || 640;
			canvas.height = video.videoHeight || 480;
			const ctx = canvas.getContext("2d", { willReadFrequently: true });
			if (!ctx) return { ...empty, reason: "拿不到 2D canvas 上下文" };

			const sourceErrors: string[] = [];
			const source = await pickFrameSource(video, track, canvas, ctx, sourceErrors);
			if (!source) {
				const detail = [...sourceErrors, playError ? `play() 失败：${playError}` : null].filter(Boolean).join("；");
				return {
					...empty,
					seconds: (Date.now() - requestStartedAt) / 1000,
					device,
					reason: `三条抓帧路线都失败了（${detail}）`,
				};
			}

			let detector: any = null;
			let detectorError: string | null = null;
			const FaceDetectorCtor = pickGlobal("FaceDetector");
			if (FaceDetectorCtor) {
				try {
					detector = new FaceDetectorCtor({ fastMode: true, maxDetectedFaces: 2 });
				} catch (err) {
					detectorError = `FaceDetector 构造失败：${errText(err)}`;
				}
			}

			const blink = new BlinkCounter();
			const distances: number[] = [];
			let frames = 0;
			let faceFrames = 0;
			let grabError: string | null = null;
			const samplingStartedAt = Date.now();
			const durationMs = Math.max(1, options.seconds) * 1000;
			const hardDeadline = samplingStartedAt + durationMs + SESSION_SLACK_MS;
			const interval = options.frameIntervalMs ?? FRAME_INTERVAL_MS;

			while (isCurrent() && Date.now() - samplingStartedAt < durationMs && Date.now() < hardDeadline) {
				try {
					await source.grab();
				} catch (err) {
					grabError = errText(err);
					break;
				}
				frames += 1;

				if (detector) {
					try {
						const faces: any[] = await detector.detect(canvas);
						const box = faces?.[0]?.boundingBox;
						if (box && box.height > 4) {
							faceFrames += 1;
							const distance = estimateDistanceCm(box.height, canvas.height);
							if (distance !== null) distances.push(distance);

							const rect = clampBox(box.x, box.y, box.width, box.height, canvas.width, canvas.height);
							const pixels = ctx.getImageData(rect.x, rect.y, rect.width, rect.height);
							const luminance = eyeBandLuminance(pixels.data, rect.width, rect.height, {
								x: 0,
								y: 0,
								width: rect.width,
								height: rect.height,
							});
							if (luminance !== null) blink.push(luminance);
						}
					} catch (err) {
						const message = errText(err);
						detectorError = /service unavailable/i.test(message)
							? "系统没有人脸检测服务（Electron 可能没编入 shape_detection 服务）"
							: `FaceDetector 检测失败：${message}`;
						detector = null;
					}
				}

				await delay(interval);
			}

			const seconds = (Date.now() - samplingStartedAt) / 1000;
			const reasonParts: string[] = [];
			if (frames === 0) reasonParts.push(grabError ? `抓帧中断：${grabError}` : "采样窗口内没抓到帧");
			if (!detector && detectorError) reasonParts.push(detectorError);
			if (!detector && !detectorError) reasonParts.push("当前 Chromium 没有启用 FaceDetector，无法测距离/眨眼");

			return {
				ok: frames > 0,
				frames,
				faceRatio: frames > 0 ? faceFrames / frames : 0,
				distanceCm: distances.length > 0 ? median(distances) : null,
				blinksPerMin: seconds >= 10 ? (blink.count * 60) / seconds : null,
				blinkCount: blink.count,
				blinkWindowSec: seconds,
				seconds,
				support,
				source: source.note,
				device: describeTrack(track),
				reason: reasonParts.length > 0 ? reasonParts.join("；") : undefined,
			};
		} catch (err) {
			const name = typeof (err as { name?: unknown }).name === "string" ? (err as { name: string }).name : "";
			const hint =
				name === "NotAllowedError"
					? "（权限被拒。若「系统设置 → 隐私与安全性 → 摄像头」里根本没有 Obsidian，说明是 Obsidian 自己拒绝了摄像头的权限请求，插件绕不过去）"
					: name === "NotFoundError"
						? "（没找到摄像头）"
						: name === "NotReadableError"
							? "（摄像头被其它 App 占用）"
							: "";
			return { ...empty, seconds: (Date.now() - requestStartedAt) / 1000, reason: `${name || String(err)}${hint}` };
		} finally {
			// 自己的流一定要关（指示灯灭），但不要动别人的会话状态
			const ownStream = video?.srcObject as MediaStream | null;
			ownStream?.getTracks?.().forEach((track) => track.stop());
			if (this.stream === ownStream) this.stream = null;
			video?.remove();
			if (isCurrent()) this.running = false;
		}
	}

	stop(): void {
		this.sessionId += 1; // 让正在跑的那次采样立刻失效
		try {
			this.stream?.getTracks().forEach((track) => track.stop());
		} catch {
			/* 忽略 */
		}
		this.stream = null;
		this.running = false;
	}
}

/**
 * 摄像头相关的纯计算：不碰 DOM 以外的任何东西，方便单测。
 *
 * 距离用针孔模型估：距离 = 真实人脸高度 × 焦距(像素) ÷ 人脸框高度(像素)
 * 焦距由垂直视场角换算：f = (画面高 / 2) / tan(vFov / 2)
 *
 * 视场角是猜的（不同摄像头差很多），所以距离只能当"量级"看：
 * 真正的用法是让用户点一次测试，看显示的数值，然后自己调阈值。
 */

export interface Box {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** 成人头部（下巴到头顶）大致高度 */
export const FACE_HEIGHT_CM = 22;

/** 笔记本内置摄像头常见的垂直视场角，约 40° */
export const DEFAULT_VERTICAL_FOV_DEG = 40;

export function estimateDistanceCm(
	faceHeightPx: number,
	frameHeightPx: number,
	verticalFovDeg = DEFAULT_VERTICAL_FOV_DEG,
	faceHeightCm = FACE_HEIGHT_CM,
): number | null {
	if (faceHeightPx <= 0 || frameHeightPx <= 0 || verticalFovDeg <= 0) return null;
	const halfFov = (verticalFovDeg * Math.PI) / 360;
	const focalPx = frameHeightPx / 2 / Math.tan(halfFov);
	const distance = (faceHeightCm * focalPx) / faceHeightPx;
	return Number.isFinite(distance) && distance > 0 ? distance : null;
}

/**
 * 眼睛带状区域的平均亮度（0–255）。
 * 眨眼时眼睑/睫毛遮住眼球，这一小块的亮度会短暂下探，所以亮度序列能当"眨眼信号"用。
 */
export function eyeBandLuminance(
	data: Uint8ClampedArray | number[],
	frameWidth: number,
	frameHeight: number,
	box: Box,
): number | null {
	// 眼睛大致在脸框上 1/3 处，横向取中间 60%
	const bandTop = Math.round(box.y + box.height * 0.28);
	const bandBottom = Math.round(box.y + box.height * 0.45);
	const bandLeft = Math.round(box.x + box.width * 0.2);
	const bandRight = Math.round(box.x + box.width * 0.8);

	const top = Math.max(0, Math.min(frameHeight - 1, bandTop));
	const bottom = Math.max(top + 1, Math.min(frameHeight, bandBottom));
	const left = Math.max(0, Math.min(frameWidth - 1, bandLeft));
	const right = Math.max(left + 1, Math.min(frameWidth, bandRight));

	let sum = 0;
	let count = 0;
	for (let y = top; y < bottom; y += 1) {
		const rowStart = y * frameWidth * 4;
		for (let x = left; x < right; x += 1) {
			const index = rowStart + x * 4;
			// 亮度近似：0.299R + 0.587G + 0.114B
			sum += 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
			count += 1;
		}
	}
	return count > 0 ? sum / count : null;
}

function median(values: number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export interface BlinkCounterOptions {
	/** 低于基线的这个比例算"眼睛闭了" */
	dipRatio?: number;
	/** 基线窗口长度（帧） */
	windowSize?: number;
	/** 一次下探最多持续多少帧，超了当噪声 */
	maxDipFrames?: number;
}

/**
 * 从"眼睛区域亮度序列"里数眨眼。
 *
 * 做法：滚动中位数当基线 → 亮度跌破基线 (1 - dipRatio) 记为闭眼 →
 * 重新回到基线附近且持续不超过 maxDipFrames 帧，才计一次眨眼。
 * 是粗估：光照变化、低头、离开画面都会干扰，界面上也照实写着"实验性"。
 */
export class BlinkCounter {
	private readonly dipRatio: number;
	private readonly windowSize: number;
	private readonly maxDipFrames: number;
	private readonly window: number[] = [];
	private readonly recent: number[] = [];
	private dipFrames = 0;
	private inDip = false;
	private blinks = 0;

	constructor(options: BlinkCounterOptions = {}) {
		this.dipRatio = options.dipRatio ?? 0.18;
		this.windowSize = Math.max(4, options.windowSize ?? 15);
		this.maxDipFrames = Math.max(1, options.maxDipFrames ?? 12);
	}

	/** 喂一帧亮度，返回这一帧是否刚好完成了一次眨眼 */
	push(luminance: number): boolean {
		if (!Number.isFinite(luminance)) return false;

		this.window.push(luminance);
		if (this.window.length > this.windowSize) this.window.shift();
		this.recent.push(luminance);
		if (this.recent.length > 6) this.recent.shift();

		// 基线要等在启动几帧之后才稳定
		const baseline = median(this.window);
		if (this.window.length < this.windowSize) return false;

		const dipThreshold = baseline * (1 - this.dipRatio);
		const recoverThreshold = baseline * (1 - this.dipRatio / 2);

		if (luminance < dipThreshold) {
			this.inDip = true;
			this.dipFrames += 1;
			return false;
		}

		if (!this.inDip) return false;

		// 下探太久，多半不是眨眼（低头 / 挪位置 / 光线变了）
		if (this.dipFrames > this.maxDipFrames) {
			this.inDip = false;
			this.dipFrames = 0;
			return false;
		}

		if (luminance >= recoverThreshold) {
			this.inDip = false;
			this.dipFrames = 0;
			this.blinks += 1;
			return true;
		}

		return false;
	}

	get count(): number {
		return this.blinks;
	}

	reset(): void {
		this.window.length = 0;
		this.recent.length = 0;
		this.dipFrames = 0;
		this.inDip = false;
		this.blinks = 0;
	}
}

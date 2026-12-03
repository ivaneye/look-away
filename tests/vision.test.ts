import { describe, expect, it } from "vitest";
import { BlinkCounter, estimateDistanceCm, eyeBandLuminance } from "../src/vision";

describe("estimateDistanceCm", () => {
	it("人脸框越高 → 距离越近", () => {
		const far = estimateDistanceCm(80, 480)!;
		const near = estimateDistanceCm(240, 480)!;
		expect(far).toBeGreaterThan(near);
	});

	it("按针孔模型算出的量级是合理的（22cm 脸 / 480px 画高 / 40° 视场角）", () => {
		// 焦距 ≈ 480/2/tan(20°) ≈ 659px
		// 人头 22cm 在 50cm 处的像高 ≈ 22 * 659 / 50 ≈ 290px
		const d = estimateDistanceCm(290, 480)!;
		expect(d).toBeGreaterThan(40);
		expect(d).toBeLessThan(60);
	});

	it("非法输入返回 null", () => {
		expect(estimateDistanceCm(0, 480)).toBeNull();
		expect(estimateDistanceCm(100, 0)).toBeNull();
		expect(estimateDistanceCm(-10, 480)).toBeNull();
		expect(estimateDistanceCm(100, 480, 0)).toBeNull();
	});
});

describe("eyeBandLuminance", () => {
	/** 造一张纯色图，眼睛带区域涂成另一个亮度 */
	function makeFrame(width: number, height: number, base: number, band: number, box: { x: number; y: number; width: number; height: number }) {
		const data = new Uint8ClampedArray(width * height * 4);
		for (let y = 0; y < height; y += 1) {
			for (let x = 0; x < width; x += 1) {
				const inBand = y >= box.y + box.height * 0.28 && y <= box.y + box.height * 0.45 && x >= box.x + box.width * 0.2 && x <= box.x + box.width * 0.8;
				const value = inBand ? band : base;
				const index = (y * width + x) * 4;
				data[index] = value;
				data[index + 1] = value;
				data[index + 2] = value;
				data[index + 3] = 255;
			}
		}
		return data;
	}

	it("只统计眼睛带，外界亮度不影响结果", () => {
		const box = { x: 100, y: 100, width: 200, height: 200 };
		const frame = makeFrame(480, 480, 10, 200, box);
		const luminance = eyeBandLuminance(frame, 480, 480, box)!;
		expect(luminance).toBeGreaterThan(150);
	});

	it("越界的框会被夹到画面内，不抛异常", () => {
		const frame = new Uint8ClampedArray(64 * 64 * 4).fill(120);
		const luminance = eyeBandLuminance(frame, 64, 64, { x: -50, y: -50, width: 500, height: 500 });
		expect(luminance).not.toBeNull();
		expect(luminance!).toBeCloseTo(120, 0);
	});
});

describe("BlinkCounter", () => {
	/** 造一条"基线 100 + 周期性下探到 60"的亮度序列 */
	function series(cycles: number, dipFrames = 2, gapFrames = 6): number[] {
		const out: number[] = [];
		// 先来一段平稳基线，让中位数稳定
		for (let i = 0; i < 20; i += 1) out.push(100);
		for (let c = 0; c < cycles; c += 1) {
			for (let i = 0; i < dipFrames; i += 1) out.push(60);
			for (let i = 0; i < gapFrames; i += 1) out.push(100);
		}
		return out;
	}

	it("数出周期性下探的次数", () => {
		const counter = new BlinkCounter({ dipRatio: 0.18, windowSize: 15 });
		let blinks = 0;
		for (const value of series(3)) {
			if (counter.push(value)) blinks += 1;
		}
		expect(blinks).toBe(3);
	});

	it("持续变暗（低头/离开）不算眨眼", () => {
		const counter = new BlinkCounter({ dipRatio: 0.18, windowSize: 15, maxDipFrames: 5 });
		for (let i = 0; i < 20; i += 1) counter.push(100);
		for (let i = 0; i < 30; i += 1) counter.push(40); // 一直暗着
		expect(counter.count).toBe(0);
	});

	it("噪音（基线小幅波动）不算眨眼", () => {
		const counter = new BlinkCounter({ dipRatio: 0.18, windowSize: 15 });
		for (let i = 0; i < 60; i += 1) counter.push(i % 2 === 0 ? 100 : 92);
		expect(counter.count).toBe(0);
	});

	it("reset 之后重新计数", () => {
		const counter = new BlinkCounter({ windowSize: 15 });
		for (const value of series(2)) counter.push(value);
		expect(counter.count).toBeGreaterThan(0);
		counter.reset();
		expect(counter.count).toBe(0);
	});
});

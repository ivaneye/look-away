import { afterEach, describe, expect, it, vi } from "vitest";
import { probeCameraSupport } from "../src/camera";

function stubGlobals(options: {
	getUserMedia?: boolean;
	faceDetector?: boolean;
	imageCapture?: boolean;
	secure?: boolean;
}) {
	vi.stubGlobal(
		"navigator",
		options.getUserMedia
			? { mediaDevices: { getUserMedia: () => Promise.reject(new Error("unused")) } }
			: {},
	);
	vi.stubGlobal("window", {
		FaceDetector: options.faceDetector ? class {} : undefined,
		ImageCapture: options.imageCapture ? class {} : undefined,
		isSecureContext: options.secure ?? true,
	});
}

describe("probeCameraSupport", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("都可用时全为 true", () => {
		stubGlobals({ getUserMedia: true, faceDetector: true, imageCapture: true });
		expect(probeCameraSupport()).toEqual({
			getUserMedia: true,
			faceDetector: true,
			imageCapture: true,
			secureContext: true,
		});
	});

	it("没有 ImageCapture 时也能报告（<video> 出不了帧时就少了一条兜底）", () => {
		stubGlobals({ getUserMedia: true, faceDetector: true, imageCapture: false });
		expect(probeCameraSupport().imageCapture).toBe(false);
	});

	it("没有 FaceDetector 时能看出缺的是哪一项（距离/眨眼会不可用）", () => {
		stubGlobals({ getUserMedia: true, faceDetector: false });
		const support = probeCameraSupport();
		expect(support.getUserMedia).toBe(true);
		expect(support.faceDetector).toBe(false);
	});

	it("非安全上下文也如实报告", () => {
		stubGlobals({ getUserMedia: true, faceDetector: true, secure: false });
		expect(probeCameraSupport().secureContext).toBe(false);
	});

	it("完全没有 window 时不抛异常", () => {
		vi.stubGlobal("window", undefined);
		expect(() => probeCameraSupport()).not.toThrow();
		expect(probeCameraSupport().faceDetector).toBe(false);
	});
});

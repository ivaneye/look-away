import { describe, expect, it } from "vitest";
import { describeInstallState, hasNativeSource, HELPER_DOWNLOAD_URL, HELPER_STEPS, installTargets } from "../src/distribution";

describe("原生组件安装位置", () => {
	it("在插件目录下的 bin/", () => {
		const targets = installTargets("/vault/.obsidian/plugins/look-away");
		expect(targets.binDir).toBe("/vault/.obsidian/plugins/look-away/bin");
		expect(targets.binary).toBe("/vault/.obsidian/plugins/look-away/bin/lookaway-camera");
		expect(targets.bundle).toBe("/vault/.obsidian/plugins/look-away/bin/LookAwayCamera.app");
	});

	it("容忍末尾斜杠", () => {
		expect(installTargets("/vault/plugins/look-away/").binDir).toBe("/vault/plugins/look-away/bin");
	});
});

describe("dev / release 判定", () => {
	it("有 swift 源码就是源码目录", () => {
		expect(hasNativeSource("/plugin", (p) => p === "/plugin/native/lookaway-camera.swift")).toBe(true);
	});

	it("没有源码（社区安装版）", () => {
		expect(hasNativeSource("/plugin", () => false)).toBe(false);
	});

	it("提示文案区分三种状态", () => {
		expect(describeInstallState("installed")).toContain("已安装");
		expect(describeInstallState("dev")).toContain("源码");
		expect(describeInstallState("release-missing")).toContain("还没安装");
	});
});

describe("下载引导", () => {
	it("给出 GitHub 下载地址和三步说明", () => {
		expect(HELPER_DOWNLOAD_URL.startsWith("https://github.com/")).toBe(true);
		expect(HELPER_STEPS).toHaveLength(3);
		expect(HELPER_STEPS[1]).toContain("bin");
	});
});

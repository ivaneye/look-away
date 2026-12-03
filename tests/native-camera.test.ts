import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import { helperExists, parseHelperOutput, parseNumberArray, resolveHelperPath } from "../src/native-camera";

const nodeRequire = createRequire(import.meta.url);

describe("resolveHelperPath", () => {
	it("拼出插件目录下的 bin/lookaway-camera", () => {
		expect(resolveHelperPath("/vault", ".obsidian/plugins/look-away", ".obsidian")).toBe(
			"/vault/.obsidian/plugins/look-away/bin/lookaway-camera",
		);
	});

	it("容忍末尾/开头多余的斜杠", () => {
		expect(resolveHelperPath("/vault/", "/.obsidian/plugins/look-away/", ".obsidian")).toBe(
			"/vault/.obsidian/plugins/look-away/bin/lookaway-camera",
		);
	});

	it("没有 manifest.dir 时用 vault.configDir 回落（配置目录可被用户改名）", () => {
		expect(resolveHelperPath("/vault", undefined, ".obsidian")).toBe(
			"/vault/.obsidian/plugins/look-away/bin/lookaway-camera",
		);
		expect(resolveHelperPath("/vault", undefined, ".my-config")).toBe(
			"/vault/.my-config/plugins/look-away/bin/lookaway-camera",
		);
	});
});

describe("parseHelperOutput", () => {
	it("取最后一行 JSON（Vision 的日志在 stderr，不在 stdout）", () => {
		const stdout = '{"ok":false,"error":"旧"}\n{"ok":true,"frames":72,"faceRatio":0.96,"distanceCm":88.7}\n';
		expect(parseHelperOutput(stdout)).toEqual({ ok: true, frames: 72, faceRatio: 0.96, distanceCm: 88.7 });
	});

	it("没有 JSON 时返回 null，不抛异常", () => {
		expect(parseHelperOutput("")).toBeNull();
		expect(parseHelperOutput("随便打点日志")).toBeNull();
		expect(parseHelperOutput("{坏掉的 json}")).toBeNull();
	});
});

describe("parseNumberArray", () => {
	it("取出眨眼时间戳数组", () => {
		expect(parseNumberArray([1.2, 3.4])).toEqual([1.2, 3.4]);
	});

	it("不是数组、或全是脏值时返回 undefined", () => {
		expect(parseNumberArray(null)).toBeUndefined();
		expect(parseNumberArray("1.2,3.4")).toBeUndefined();
		expect(parseNumberArray([])).toBeUndefined();
		expect(parseNumberArray(["a", Number.NaN])).toBeUndefined();
	});

	it("混合脏值时只保留数字", () => {
		expect(parseNumberArray([1, "x", 2])).toEqual([1, 2]);
	});
});

describe("helperExists", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("真实可执行文件返回 true", () => {
		vi.stubGlobal("window", { require: nodeRequire });
		expect(helperExists("/bin/ls")).toBe(true);
	});

	it("不存在的路径返回 false", () => {
		vi.stubGlobal("window", { require: nodeRequire });
		expect(helperExists("/definitely/not/here/lookaway-camera")).toBe(false);
	});

	it("没有 node require 时不抛异常", () => {
		vi.stubGlobal("window", {});
		expect(helperExists("/bin/ls")).toBe(false);
	});
});

import { describe, expect, it } from "vitest";
import {
	describePower,
	evaluateCameraGate,
	parsePmsetOutput,
	parsePowerSupplyOnline,
	powerViaLabel,
} from "../src/power";
import type { PowerProbe } from "../src/power";

function probe(source: PowerProbe["source"], via: PowerProbe["via"] = "pmset"): PowerProbe {
	return { source, via, detail: "test" };
}

describe("parsePmsetOutput", () => {
	it("识别电源供电", () => {
		const output = `Now drawing from 'AC Power'
 -InternalBattery-0 (id=39714915)\t100%; charged; 0:00 remaining present: true`;
		expect(parsePmsetOutput(output)).toBe("ac");
	});

	it("识别电池供电", () => {
		const output = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=39714915)\t72%; discharging; 3:12 remaining present: true`;
		expect(parsePmsetOutput(output)).toBe("battery");
	});

	it("台式机（没有电池）也是 AC", () => {
		expect(parsePmsetOutput("Now drawing from 'AC Power'")).toBe("ac");
	});

	it("看不懂的输出算 unknown", () => {
		expect(parsePmsetOutput("")).toBe("unknown");
		expect(parsePmsetOutput("something else")).toBe("unknown");
	});

	it("只看 Now drawing from 那一行：其它行里出现 AC Power 不算", () => {
		// 拔了电源但接着 AC 适配器时，电池详情行里照样会出现 AC/charger 字样
		const output = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=1)\t100%; discharging; 6:28 remaining present: true; AC charger connected`;
		expect(parsePmsetOutput(output)).toBe("battery");
	});

	it("连 Now drawing from 行都没有就算 unknown（宁可不开摄像头）", () => {
		expect(parsePmsetOutput("AC Power")).toBe("unknown");
	});
});

describe("parsePowerSupplyOnline", () => {
	it("任意 AC 在线就是电源供电", () => {
		expect(parsePowerSupplyOnline(["0", "1"])).toBe("ac");
	});

	it("全部离线就是电池", () => {
		expect(parsePowerSupplyOnline(["0", "0"])).toBe("battery");
	});

	it("没有 online 文件（台式机也可能没有）→ unknown", () => {
		expect(parsePowerSupplyOnline([])).toBe("unknown");
	});
});

describe("describePower", () => {
	it("给出中文描述", () => {
		expect(describePower("ac")).toContain("电源");
		expect(describePower("battery")).toContain("电池");
		expect(describePower("unknown")).toContain("未知");
	});
});

describe("powerViaLabel", () => {
	it("把探测方式写成可读文本", () => {
		expect(powerViaLabel("powerMonitor")).toContain("powerMonitor");
		expect(powerViaLabel("pmset")).toBe("pmset");
		expect(powerViaLabel("none")).toContain("无");
	});
});

describe("evaluateCameraGate", () => {
	const base = { enabled: true, onlyOnPower: true };

	it("电源供电才放行", () => {
		const gate = evaluateCameraGate({ ...base, probe: probe("ac") });
		expect(gate.allowed).toBe(true);
		expect(gate.reason).toContain("电源供电");
	});

	it("电池供电一律不放行", () => {
		const gate = evaluateCameraGate({ ...base, probe: probe("battery") });
		expect(gate.allowed).toBe(false);
		expect(gate.reason).toContain("电池供电");
	});

	it("拿不到电源状态也不放行（保守）", () => {
		const gate = evaluateCameraGate({ ...base, probe: probe("unknown", "none") });
		expect(gate.allowed).toBe(false);
		expect(gate.reason).toContain("拿不到电源状态");
	});

	it("手动入口也拦，但会给放行办法", () => {
		const gate = evaluateCameraGate({ ...base, manual: true, probe: probe("battery") });
		expect(gate.allowed).toBe(false);
		expect(gate.reason).toContain("仅在电源供电时运行");
	});

	it("没开电源门槛时电池上也放行", () => {
		const gate = evaluateCameraGate({ enabled: true, onlyOnPower: false, probe: probe("battery") });
		expect(gate.allowed).toBe(true);
	});

	it("摄像头总开关关掉时无论如何都不放行", () => {
		const gate = evaluateCameraGate({ enabled: false, onlyOnPower: false, probe: probe("ac") });
		expect(gate.allowed).toBe(false);
	});
});

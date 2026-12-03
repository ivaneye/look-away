import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeNotificationSupport, systemNotify } from "../src/notify";

class FakeRemoteNotification {
	static shown: FakeRemoteNotification[] = [];
	static isSupported(): boolean {
		return true;
	}
	options: any;
	handlers: Record<string, () => void> = {};
	closed = false;
	constructor(options: any) {
		this.options = options;
	}
	on(event: string, handler: () => void): void {
		this.handlers[event] = handler;
	}
	show(): void {
		FakeRemoteNotification.shown.push(this);
	}
	close(): void {
		this.closed = true;
	}
}

class FakeWebNotification {
	static permission = "granted";
	static shown: FakeWebNotification[] = [];
	onclick: (() => void) | null = null;
	closed = false;
	constructor(
		public title: string,
		public options: any,
	) {}
	close(): void {
		this.closed = true;
	}
	static requestPermission(): Promise<string> {
		return Promise.resolve(FakeWebNotification.permission);
	}
}

/** 装一个假 window：require 返回的 electron 对象由测试决定 */
function installWindow(opts: { remote?: any; requireThrows?: boolean; web?: any }) {
	const require = (name: string) => {
		if (opts.requireThrows) throw new Error(`cannot require ${name}`);
		if (name === "electron") return opts.remote ? { remote: opts.remote } : {};
		return {};
	};
	(globalThis as any).window = {
		require,
		Notification: opts.web ?? undefined,
		focus: () => {},
	};
}

const base = { title: "t", body: "b" };

describe("systemNotify", () => {
	beforeEach(() => {
		FakeRemoteNotification.shown = [];
		FakeWebNotification.shown = [];
		FakeWebNotification.permission = "granted";
	});

	afterEach(() => {
		delete (globalThis as any).window;
		vi.restoreAllMocks();
	});

	it("remote 可用时走 Electron 原生通道", () => {
		installWindow({ remote: { Notification: FakeRemoteNotification }, web: FakeWebNotification });
		const out = systemNotify({ ...base, silent: true });

		expect(out.sent).toBe(true);
		expect(out.channel).toBe("electron");
		expect(FakeRemoteNotification.shown).toHaveLength(1);
		expect(FakeWebNotification.shown).toHaveLength(0);
	});

	it("remote 拿不到时降级到 Web Notification", () => {
		installWindow({ remote: undefined, web: FakeWebNotification });
		const out = systemNotify(base);

		expect(out.sent).toBe(true);
		expect(out.channel).toBe("web");
		expect(out.attempts.some((a) => a.channel === "web" && a.sent)).toBe(true);
	});

	it("remote.Notification 是抛异常的 getter 时也不炸，依旧降级", () => {
		const throwingRemote = {
			get Notification(): any {
				throw new Error("@electron/remote is disabled");
			},
		};
		installWindow({ remote: throwingRemote, web: FakeWebNotification });

		const out = systemNotify(base);
		expect(out.sent).toBe(true);
		expect(out.channel).toBe("web");
	});

	it("两条通道都没有时返回失败原因，而不是抛异常", () => {
		installWindow({ requireThrows: true });
		const out = systemNotify(base);

		expect(out.sent).toBe(false);
		expect(out.channel).toBe("none");
		expect(out.reason).toContain("remote");
		expect(out.attempts.length).toBeGreaterThanOrEqual(2);
	});

	it("权限被拒（permission=denied）时判为失败，交给上层提示", () => {
		FakeWebNotification.permission = "denied";
		installWindow({ remote: { Notification: FakeRemoteNotification }, web: FakeWebNotification });

		const out = systemNotify(base);
		expect(out.sent).toBe(false);
		expect(out.reason).toContain("permission=denied");
	});

	it("点击通知会触发 onClick", () => {
		installWindow({ remote: { Notification: FakeRemoteNotification }, web: FakeWebNotification });
		const onClick = vi.fn();
		systemNotify({ ...base, onClick });

		FakeRemoteNotification.shown[0].handlers.click();
		expect(onClick).toHaveBeenCalledOnce();
	});
});

describe("describeNotificationSupport", () => {
	beforeEach(() => {
		FakeWebNotification.permission = "granted";
		FakeRemoteNotification.shown = [];
		FakeWebNotification.shown = [];
	});

	afterEach(() => {
		delete (globalThis as any).window;
	});

	it("两条都能用时说明优先 Electron", () => {
		installWindow({ remote: { Notification: FakeRemoteNotification }, web: FakeWebNotification });
		expect(describeNotificationSupport()).toContain("Electron 原生优先");
	});

	it("只有 Web 通道时如实说明", () => {
		installWindow({ remote: undefined, web: FakeWebNotification });
		const text = describeNotificationSupport();
		expect(text).toContain("Web Notification");
		expect(text).toContain("permission=granted");
	});

	it("权限被拒时提示只剩应用内提示", () => {
		FakeWebNotification.permission = "denied";
		installWindow({ requireThrows: true, web: FakeWebNotification });
		const text = describeNotificationSupport();
		expect(text).toContain("permission=denied");
		expect(text).toContain("只会弹应用内提示");
	});
});

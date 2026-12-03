import type { ReminderReason } from "./core";

export interface OverlayOptions {
	seconds: number;
	reason: ReminderReason;
	detail: string;
	onClose?: (completed: boolean) => void;
	/** 跳过要长按几秒（0 = 点一下就跳，负值当 0） */
	skipHoldSeconds?: number;
	/** 每秒回调一次剩余秒数，给多屏镜像同步用 */
	onTick?: (remaining: number) => void;
}

const RING_R = 54;
const RING_C = 2 * Math.PI * RING_R;

const TITLES: Record<ReminderReason, string> = {
	obsidian: "Obsidian 用眼时间到",
	screen: "屏幕使用时间到",
	both: "两个计时一起到点了",
};

const TIPS = [
	"看窗外 6 米外的远物，越远越好",
	"慢慢眨眼，让泪膜铺开",
	"眼睛跟着远处的轮廓移动，别盯死一个点",
	"顺便站起来，肩颈放松一下",
];

export function reminderTitle(reason: ReminderReason): string {
	return TITLES[reason];
}

let current: EyeRestOverlay | null = null;

export function isOverlayOpen(): boolean {
	return current !== null;
}

export function closeOverlay(completed = false): void {
	current?.close(completed);
}

/** 全屏半透明倒计时浮层——比一条 toast 更难被无视 */
export class EyeRestOverlay {
	private readonly root: HTMLDivElement;
	private readonly countEl: HTMLDivElement;
	private readonly ring: SVGCircleElement;
	private readonly onClose?: (completed: boolean) => void;
	private readonly onTick?: (remaining: number) => void;
	private readonly total: number;
	private remaining: number;
	private intervalId: number | null = null;
	private keyHandler: ((ev: KeyboardEvent) => void) | null = null;
	private holdTimer: number | null = null;
	private closed = false;
	private readonly skipHoldMs: number;
	private skipButton: HTMLButtonElement | null = null;

	constructor(opts: OverlayOptions) {
		this.total = Math.max(1, Math.round(opts.seconds));
		this.remaining = this.total;
		this.onClose = opts.onClose;
		this.onTick = opts.onTick;
		this.skipHoldMs = Math.max(0, Math.round((opts.skipHoldSeconds ?? 0) * 1000));

		this.root = createDiv({ cls: "lookaway-overlay" });
		this.root.setAttribute("role", "dialog");
		this.root.setAttribute("aria-live", "assertive");

		const card = createDiv({ cls: "lookaway-card" });

		const ringWrap = createDiv({ cls: "lookaway-ring" });
		// 用 createSvg 拼环形进度：内联 SVG 字符串要过 innerHTML，审核会直接拒
		const svg = createSvg("svg", { attr: { viewBox: "0 0 120 120", "aria-hidden": "true" } });
		svg.createSvg("circle", { cls: "lookaway-ring-bg", attr: { cx: "60", cy: "60", r: String(RING_R) } });
		this.ring = svg.createSvg("circle", {
			cls: "lookaway-ring-fg",
			attr: { cx: "60", cy: "60", r: String(RING_R), "stroke-dasharray": String(RING_C), "stroke-dashoffset": "0" },
		});
		ringWrap.appendChild(svg);

		this.countEl = createDiv({ cls: "lookaway-count" });
		this.countEl.setText(String(this.total));
		ringWrap.appendChild(this.countEl);

		const title = createDiv({ cls: "lookaway-title" });
		title.setText(TITLES[opts.reason]);

		const detail = createDiv({ cls: "lookaway-detail" });
		detail.setText(opts.detail);

		const tip = createDiv({ cls: "lookaway-tip" });
		tip.setText(TIPS[Math.floor(Math.random() * TIPS.length)]);

		const skip = createEl("button", { cls: "lookaway-skip" });
		this.skipButton = skip;
		this.setupSkip(skip);

		card.append(ringWrap, title, detail, tip, skip);
		this.root.appendChild(card);
	}

	open(): void {
		if (current) current.close(false);
		// 全屏遮罩全局只能有一个：这里必须把 this 登记到模块级变量
		// eslint-disable-next-line @typescript-eslint/no-this-alias -- 全屏遮罩全局只能有一个，必须把 this 登记到模块级变量
		current = this;

		activeDocument.body.appendChild(this.root);
		// 下一帧再加类，让过渡动画真正跑起来
		window.requestAnimationFrame(() => {
			this.root.addClass("is-visible");
			// 官方推荐的动态样式入口：自定义属性走 setCssProps，不在 JS 里写内联 style
			this.ring.setCssProps({
				"--lookaway-ring-duration": `${this.total}s`,
				"--lookaway-ring-offset": String(RING_C),
			});
		});

		this.intervalId = window.setInterval(() => this.tick(), 1000);

		this.keyHandler = (ev: KeyboardEvent) => {
			if (ev.key !== "Escape") return;
			ev.preventDefault();
			if (this.skipHoldMs > 0) {
				// 开了长按跳过时，Esc 不能成为后门
				this.nudgeSkipButton();
				return;
			}
			this.close(false);
		};
		activeDocument.addEventListener("keydown", this.keyHandler, true);
	}

	/** 跳过按钮：holdMs 为 0 时点一下就跳，否则要按住到进度满 */
	private setupSkip(skip: HTMLButtonElement): void {
		if (this.skipHoldMs <= 0) {
			skip.setText("跳过（Esc）");
			skip.addEventListener("click", () => this.close(false));
			return;
		}

		skip.setText(`按住 ${Math.round(this.skipHoldMs / 1000)} 秒跳过`);
		skip.addClass("lookaway-skip--hold");
		// 进度条长度只靠 CSS 动画（类名带时长），不写内联 style：
		// 审核规则 obsidianmd/no-static-styles-assignment 会拦直接改样式
		skip.addClass(`lookaway-hold-${Math.max(1, Math.min(3, Math.round(this.skipHoldMs / 1000)))}s`);

		const startHold = (ev: Event) => {
			if (this.closed || this.holdTimer !== null) return;
			ev.preventDefault?.();
			// 读一次布局，让取消过的动画能重新从 0 开始
			void skip.offsetWidth;
			skip.addClass("is-holding");

			const startedAt = Date.now();
			this.holdTimer = window.setInterval(() => {
				const ratio = Math.min(1, (Date.now() - startedAt) / this.skipHoldMs);
				if (ratio >= 1) {
					this.releaseHold();
					this.close(false);
				}
			}, 50);
		};

		const cancelHold = () => this.releaseHold();

		skip.addEventListener("pointerdown", startHold);
		skip.addEventListener("pointerup", cancelHold);
		skip.addEventListener("pointerleave", cancelHold);
		skip.addEventListener("pointercancel", cancelHold);
	}

	private releaseHold(): void {
		if (this.holdTimer !== null) {
			window.clearInterval(this.holdTimer);
			this.holdTimer = null;
		}
		const skip = this.skipButton;
		if (skip) {
			skip.removeClass("is-holding");
		}
	}

	/** Esc 被挡下时给按钮一个抖动，告诉用户「得按住」 */
	private nudgeSkipButton(): void {
		const skip = this.skipButton;
		if (!skip) return;
		skip.addClass("is-nudged");
		window.setTimeout(() => skip.removeClass("is-nudged"), 320);
	}

	close(completed: boolean): void {
		if (this.closed) return;
		this.closed = true;

		if (this.intervalId !== null) {
			window.clearInterval(this.intervalId);
			this.intervalId = null;
		}
		this.releaseHold();
		if (this.keyHandler) {
			activeDocument.removeEventListener("keydown", this.keyHandler, true);
			this.keyHandler = null;
		}

		this.root.removeClass("is-visible");
		const el = this.root;
		window.setTimeout(() => el.remove(), 220);

		if (current === this) current = null;
		this.onClose?.(completed);
	}

	private tick(): void {
		this.remaining -= 1;
		this.onTick?.(this.remaining);
		if (this.remaining <= 0) {
			this.countEl.setText("✓");
			this.close(true);
			return;
		}
		this.countEl.setText(String(this.remaining));
	}
}

export function showEyeRestOverlay(opts: OverlayOptions): EyeRestOverlay {
	const overlay = new EyeRestOverlay(opts);
	overlay.open();
	return overlay;
}

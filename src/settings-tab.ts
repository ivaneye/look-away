import { App, Notice, PluginSettingTab, requireApiVersion, Setting } from "obsidian";
import { faceDetectorLaunchHint, FACE_DETECTOR_FLAG, probeCameraSupport } from "./camera";
import { describeInstallState, HELPER_DOWNLOAD_URL, HELPER_STEPS } from "./distribution";
import { openCameraPrivacySettings, openExternalUrl, openObsidianUri } from "./electron";
import { describeFocus, readFocusState, resetFocusCache } from "./focus";
import { detectPresentation, INTEROP_SOURCES } from "./interop";
import { resolveJournalPath } from "./journal";
import { mirrorsSupported } from "./multi-overlay";
import type LookAwayPlugin from "./main";
import { describeNotificationSupport, openNotificationSettings } from "./notify";
import { describePower, powerViaLabel, readPowerProbe, readPowerSource } from "./power";
import { matchPreset, PRESETS } from "./presets";
import { describeMode } from "./screen";
import { SETTINGS_BOUNDS } from "./settings";

type TabId = "quick" | "advanced" | "experimental";

const TABS: Array<{ id: TabId; label: string; hint: string }> = [
	{ id: "quick", label: "快捷设置", hint: "一句话档位" },
	{ id: "advanced", label: "高级设置", hint: "细粒度控制" },
	{ id: "experimental", label: "实验性功能", hint: "摄像头" },
];

export class LookAwaySettingTab extends PluginSettingTab {
	/** 诊断区的展开状态，重渲染后保持 */
	private diagnosticsOpen = false;
	/** 当前 Tab，切换插件设置页期间保留 */
	private activeTab: TabId = "quick";

	constructor(
		app: App,
		private readonly plugin: LookAwayPlugin,
	) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.addClass("lookaway-settings");

		this.renderTabs(containerEl);
		const body = containerEl.createDiv({ cls: "lookaway-tab-body" });

		if (this.activeTab === "quick") this.renderQuick(body);
		else if (this.activeTab === "advanced") this.renderAdvanced(body);
		else this.renderExperimental(body);
	}

	/** 重新渲染并保住滚动位置，避免点一下开关就跳回顶部 */
	private rerender(): void {
		const scroller = this.containerEl.closest(".vertical-tab-content-container");
		const top = scroller?.scrollTop ?? 0;
		this.display();
		if (scroller) {
			window.requestAnimationFrame(() => {
				scroller.scrollTop = top;
			});
		}
	}

	private renderTabs(containerEl: HTMLElement): void {
		const bar = containerEl.createDiv({ cls: "lookaway-tabs" });
		for (const tab of TABS) {
			const button = bar.createEl("button", { cls: "lookaway-tab" });
			button.createSpan({ cls: "lookaway-tab-label", text: tab.label });
			button.createSpan({ cls: "lookaway-tab-hint", text: tab.hint });
			button.toggleClass("is-active", this.activeTab === tab.id);
			button.addEventListener("click", () => {
				if (this.activeTab === tab.id) return;
				this.activeTab = tab.id;
				this.display();
			});
		}
	}

	private section(containerEl: HTMLElement, name: string, desc?: string): void {
		new Setting(containerEl).setName(name).setHeading();
		if (desc) containerEl.createDiv({ cls: "lookaway-section-desc", text: desc });
	}

	// ---------------------------------------------------------------- 快捷设置

	private renderQuick(containerEl: HTMLElement): void {
		this.renderOverview(containerEl);

		new Setting(containerEl)
			.setName("启用护眼提醒")
			.setDesc("关闭后计时暂停，状态栏显示「已暂停」")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.enabled).onChange(async (value) => {
					this.plugin.settings.enabled = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		const current = matchPreset(this.plugin.settings);
		new Setting(containerEl)
			.setName("提醒强度")
			.setDesc(
				current
					? `当前：${PRESETS.find((p) => p.id === current)?.name}`
					: "当前：自定义（在「高级设置」里改过细项）",
			);

		const list = containerEl.createDiv({ cls: "lookaway-presets" });
		for (const preset of PRESETS) {
			const card = list.createDiv({ cls: `lookaway-preset${current === preset.id ? " is-current" : ""}` });

			const head = card.createDiv({ cls: "lookaway-preset-head" });
			head.createSpan({ cls: "lookaway-preset-name", text: preset.name });
			head.createSpan({ cls: "lookaway-preset-tagline", text: preset.tagline });
			if (current === preset.id) head.createSpan({ cls: "lookaway-preset-badge", text: "当前" });

			card.createDiv({ cls: "lookaway-preset-desc", text: preset.description });
			card.createDiv({
				cls: "lookaway-preset-meta",
				text: `会同时设为：Obsidian ${preset.values.obsidianMinutes} 分钟 / 屏幕 ${preset.values.screenMinutes} 分钟`,
			});

			const foot = card.createDiv({ cls: "lookaway-preset-foot" });
			foot
				.createEl("button", { cls: "lookaway-preset-apply", text: current === preset.id ? "已是此档" : "应用此档" })
				.addEventListener("click", () => {
					void this.applyPreset(preset.id);
				});
		}

		new Setting(containerEl)
			.setName("现在就想休息一下")
			.addButton((button) =>
				button.setButtonText("立即远眺").onClick(() => {
					this.plugin.fireReminder("obsidian", true);
				}),
			);

		containerEl.createDiv({
			cls: "lookaway-section-desc",
			text:
				"三档只覆盖「提醒强度 + 计时长短」，不会动摄像头、日记、演示联动这些场景设置。" +
				"空闲判定、系统通知细节、状态栏、多屏浮层都在「高级设置」里。",
		});
	}

	private async applyPreset(id: (typeof PRESETS)[number]["id"]): Promise<void> {
		const preset = PRESETS.find((item) => item.id === id);
		if (!preset) return;
		Object.assign(this.plugin.settings, preset.values);
		await this.plugin.saveSettings();
		this.plugin.updateStatusBar();
		new Notice(`已切换到「${preset.name}」：${preset.tagline}`, 6000);
		this.rerender();
	}

	// ---------------------------------------------------------------- 高级设置

	private renderAdvanced(containerEl: HTMLElement): void {
		this.renderCadence(containerEl);
		this.renderReminder(containerEl);
		this.renderQuiet(containerEl);
		this.renderDisplay(containerEl);
		this.renderJournal(containerEl);
		this.renderDiagnostics(containerEl);
	}

	private renderCadence(containerEl: HTMLElement): void {
		this.section(containerEl, "节奏", "两个计时各自累计，任一到期都会提醒，然后一起清零。");

		this.addSlider(
			containerEl,
			"Obsidian 使用时长",
			"Obsidian 窗口在前台累计多少分钟后提醒",
			SETTINGS_BOUNDS.obsidianMinutes,
			() => this.plugin.settings.obsidianMinutes,
			async (value) => {
				this.plugin.settings.obsidianMinutes = value;
				await this.plugin.saveSettings();
			},
			"分钟",
		);

		this.addSlider(
			containerEl,
			"屏幕亮屏时长",
			"桌面端屏幕亮着且人没离开的累计时长；包含 Obsidian 的时间",
			SETTINGS_BOUNDS.screenMinutes,
			() => this.plugin.settings.screenMinutes,
			async (value) => {
				this.plugin.settings.screenMinutes = value;
				await this.plugin.saveSettings();
			},
			"分钟",
		);

		new Setting(containerEl)
			.setName("两个计时共享清零")
			.setDesc("任意一个触发后把两个计时都归零，避免刚远眺完另一个又响。关掉就变成两个独立计时器")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.sharedReset).onChange(async (value) => {
					this.plugin.settings.sharedReset = value;
					await this.plugin.saveSettings();
				}),
			);

		this.addSlider(
			containerEl,
			"空闲多久暂停计时",
			"超过这么久没有键鼠输入时，屏幕计时暂停（可能在看纸质材料或发呆）",
			SETTINGS_BOUNDS.idlePauseSeconds,
			() => this.plugin.settings.idlePauseSeconds,
			async (value) => {
				this.plugin.settings.idlePauseSeconds = value;
				await this.plugin.saveSettings();
			},
			"秒",
		);

		this.addSlider(
			containerEl,
			"空闲多久清零",
			"离开超过这么久就认为眼睛已经休息过了，两个计时静默清零、不提醒。必须大于上一项",
			SETTINGS_BOUNDS.idleResetSeconds,
			() => this.plugin.settings.idleResetSeconds,
			async (value) => {
				this.plugin.settings.idleResetSeconds = value;
				await this.plugin.saveSettings();
			},
			"秒",
		);
	}

	private renderReminder(containerEl: HTMLElement): void {
		this.section(containerEl, "提醒方式");

		new Setting(containerEl)
			.setName("弹出全屏倒计时")
			.setDesc("盖住屏幕并倒数，比一条 toast 难无视。关掉后只有系统通知和应用内提示（=「轻度提醒」档）")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.countdownEnabled).onChange(async (value) => {
					this.plugin.settings.countdownEnabled = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		if (this.plugin.settings.countdownEnabled) {
			this.addSlider(
				containerEl,
				"倒计时秒数",
				"20-20-20 规则里就是 20 秒",
				SETTINGS_BOUNDS.countdownSeconds,
				() => this.plugin.settings.countdownSeconds,
				async (value) => {
					this.plugin.settings.countdownSeconds = value;
					await this.plugin.saveSettings();
				},
				"秒",
			);

			this.addSlider(
				containerEl,
				"跳过要长按几秒",
				"0 = 点一下就能跳。调大可以防手滑（开启后 Esc 不再直接跳过）",
				SETTINGS_BOUNDS.skipHoldSeconds,
				() => this.plugin.settings.skipHoldSeconds,
				async (value) => {
					this.plugin.settings.skipHoldSeconds = value;
					await this.plugin.saveSettings();
				},
				"秒",
			);
		}

		new Setting(containerEl)
			.setName("系统通知")
			.setDesc(`走系统通知中心，Obsidian 在后台也能弹。当前：${describeNotificationSupport()}`)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.systemNotification).onChange(async (value) => {
					this.plugin.settings.systemNotification = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			)
			.addButton((button) =>
				button
					.setButtonText("测试")
					.setTooltip("只测系统通知通道，不弹浮层")
					.onClick(() => {
						this.plugin.testSystemNotify();
						this.rerender();
					}),
			)
			.addButton((button) =>
				button.setButtonText("系统设置").onClick(() => {
					if (!openNotificationSettings()) {
						new Notice("手动去「系统设置 → 通知」里找到 Obsidian 并允许通知", 10000);
					}
				}),
			);

		new Setting(containerEl)
			.setName("提醒带提示音")
			.setDesc("系统通知的声音；系统通知关掉或发不出去时，用应用内提示音补一声，不会双重响")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.playSound).onChange(async (value) => {
					this.plugin.settings.playSound = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			)
			.addButton((button) =>
				button.setButtonText("试听").onClick(() => {
					void this.plugin.testSound();
				}),
			);

		if (this.plugin.settings.playSound) {
			this.addSlider(
				containerEl,
				"提示音音量",
				"只影响应用内兜底提示音，系统通知的声音由系统控制",
				SETTINGS_BOUNDS.soundVolume,
				() => this.plugin.settings.soundVolume,
				async (value) => {
					this.plugin.settings.soundVolume = value;
					await this.plugin.saveSettings();
				},
				"%",
			);
		}

		new Setting(containerEl)
			.setName("完整测试")
			.setDesc("完整走一遍提醒流程：浮层 + 系统通知 + 提示音")
			.addButton((button) =>
				button.setButtonText("发一条提醒").onClick(() => {
					this.plugin.fireReminder("obsidian", true);
				}),
			);
	}

	private renderQuiet(containerEl: HTMLElement): void {
		this.section(containerEl, "不打扰", "这些场景下会主动让路：不弹遮罩、不累计计时。");

		new Setting(containerEl)
			.setName("打字时推迟提醒")
			.setDesc("检测到连续输入时，等停手 3 秒再弹（最多推迟 2 分钟）")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.deferWhileTyping).onChange(async (value) => {
					this.plugin.settings.deferWhileTyping = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		const presentation = detectPresentation(this.plugin.settings.presentationSelector);
		new Setting(containerEl)
			.setName("演示时暂停")
			.setDesc(
				presentation.active
					? `当前检测到：${presentation.source} → 已暂停`
					: "识别 OnePage 的演示模式（body.demo-mode）和 File Cooker 的「开始演示」（正文字号 ≥ 20px）",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.pauseDuringPresentation).onChange(async (value) => {
					this.plugin.settings.pauseDuringPresentation = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		if (this.plugin.settings.pauseDuringPresentation) {
			new Setting(containerEl)
				.setName("自定义演示选择器")
				.setDesc("命中的 CSS 选择器也算演示中，例如 body.is-presenting")
				.addText((text) =>
					text
						.setPlaceholder("留空表示不用")
						.setValue(this.plugin.settings.presentationSelector)
						.onChange(async (value) => {
							this.plugin.settings.presentationSelector = value;
							await this.plugin.saveSettings();
						}),
				);
		}

		this.renderSources(containerEl);

		const focusText = this.plugin.settings.respectFocusMode
			? `当前：${describeFocus(readFocusState())}`
			: "当前：联动已关闭";

		new Setting(containerEl)
			.setName("专注 / 勿扰时安静")
			.setDesc(`macOS 专注模式开着时不提醒（每 15 秒刷新）。${focusText}`)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.respectFocusMode).onChange(async (value) => {
					this.plugin.settings.respectFocusMode = value;
					resetFocusCache();
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);
	}

	/** 联动来源卡片：说明这两个项目分别是什么 + 引流链接 + 当前是否命中 */
	private renderSources(containerEl: HTMLElement): void {
		const list = containerEl.createDiv({ cls: "lookaway-sources" });
		list.createDiv({ cls: "lookaway-sources-label", text: "联动来源" });

		for (const source of INTEROP_SOURCES) {
			const active = source.detect();
			const row = list.createDiv({ cls: `lookaway-source${active ? " is-active" : ""}` });

			const head = row.createDiv({ cls: "lookaway-source-head" });
			head.createSpan({ cls: "lookaway-source-dot" });
			head.createSpan({ cls: "lookaway-source-name", text: source.name });
			head.createSpan({ cls: "lookaway-source-kind", text: source.kind });
			if (active) head.createSpan({ cls: "lookaway-source-badge", text: "当前生效" });

			row.createDiv({ cls: "lookaway-source-desc", text: source.description });

			const foot = row.createDiv({ cls: "lookaway-source-foot" });
			foot.createSpan({ cls: "lookaway-source-meta", text: `识别方式：${source.detectedBy}` });
			foot
				.createEl("button", { cls: "lookaway-source-link", text: `${source.storeLabel} ↗` })
				.addEventListener("click", () => {
					if (!openObsidianUri(source.storeUri)) {
						new Notice(`打不开商店页，可以在「设置 → 第三方${source.kind}」里搜「${source.name}」`, 12000);
					}
				});
		}
	}

	private renderDisplay(containerEl: HTMLElement): void {
		this.section(containerEl, "显示");

		new Setting(containerEl)
			.setName("在状态栏显示剩余时间")
			.setDesc("状态栏显示两个计时器的剩余时间，点一下有菜单")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showStatusBar).onChange(async (value) => {
					this.plugin.settings.showStatusBar = value;
					await this.plugin.saveSettings();
					this.plugin.updateStatusBar();
				}),
			);

		new Setting(containerEl)
			.setName("其它显示器也铺倒计时")
			.setDesc(
				mirrorsSupported()
					? "用 Electron 无边框窗口盖住其余屏幕（点击穿透，只显示倒计时）。Obsidian 不在前台时所有屏都铺"
					: "当前环境拿不到 Electron remote，多屏浮层不可用，只能用 Obsidian 窗口内的遮罩",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.multiDisplayOverlay).onChange(async (value) => {
					this.plugin.settings.multiDisplayOverlay = value;
					await this.plugin.saveSettings();
				}),
			);
	}

	private renderJournal(containerEl: HTMLElement): void {
		this.section(containerEl, "休息记录", "每次休息（完成或跳过）在当天笔记末尾追加一行。");

		new Setting(containerEl)
			.setName("写入日记")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.journalEnabled).onChange(async (value) => {
					this.plugin.settings.journalEnabled = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		if (this.plugin.settings.journalEnabled) {
			new Setting(containerEl)
				.setName("目标笔记")
				.setDesc(
					`留空 = 跟随核心「日记」插件的目录和格式。当前会写到：${resolveJournalPath(this.app, this.plugin.settings.journalPath)}`,
				)
				.addText((text) =>
					text
						.setPlaceholder("日记/YYYY-MM-DD")
						.setValue(this.plugin.settings.journalPath)
						.onChange(async (value) => {
							this.plugin.settings.journalPath = value;
							await this.plugin.saveSettings();
						}),
				);
		}
	}

	// ---------------------------------------------------------------- 实验性

	private renderExperimental(containerEl: HTMLElement): void {
		this.section(
			containerEl,
			"摄像头监控（实验性）",
			"只在采样那几秒开摄像头，采完立刻关掉；画面只在本机内存里算，不保存、不上传。默认关闭。",
		);

		const installState = this.plugin.helperInstallState();
		if (installState !== "installed") {
			this.renderInstallCard(containerEl, installState);
		}

		new Setting(containerEl)
			.setName("摄像头权限")
			.setDesc(
				this.plugin.lastNativeAuthStatus
					? `原生 helper 报告的授权状态：${this.plugin.lastNativeAuthStatus}`
					: "第一次「测一次」时系统会弹权限请求（归到 lookaway-camera 名下）",
			)
			.addButton((button) =>
				button.setButtonText("打开权限设置").onClick(() => {
					if (!openCameraPrivacySettings()) {
						new Notice("手动打开：系统设置 → 隐私与安全性 → 摄像头", 10000);
					}
				}),
			)
			.addButton((button) =>
				button
					.setButtonText("单独运行一次")
					.setTooltip("直接启动 helper.app，让它自己向系统申请摄像头权限（会弹窗）")
					.onClick(() => {
						const gate = this.plugin.cameraGate(true);
						if (!gate.allowed) {
							new Notice(`🚫 不开摄像头：${gate.reason}`, 12000);
							return;
						}
						if (!this.plugin.launchHelperForAuth()) {
							new Notice("找不到 helper.app，先跑 npm run build:camera", 12000);
							return;
						}
						new Notice("已启动 lookaway-camera：如果弹出摄像头权限请求请点「允许」，指示灯会亮 3 秒", 12000);
					}),
			);

		const installed = installState === "installed";
		new Setting(containerEl)
			.setName("启用摄像头监控")
			.setDesc(
				installed
					? "定期采样画面，估算「离屏幕太近」和「眨眼过少」两个指标"
					: "先把原生组件装好再开：摄像头会读画面，我们不想让没看到说明的人莫名其妙被要权限",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.cameraEnabled && installed)
					.setDisabled(!installed)
					.onChange(async (value) => {
						this.plugin.settings.cameraEnabled = value;
						await this.plugin.saveSettings();
						this.plugin.applyCameraEnabled(value);
						this.rerender();
					}),
			);

		if (!this.plugin.settings.cameraEnabled) {
			containerEl.createDiv({ cls: "lookaway-section-desc", text: "打开开关后才会出现采样、阈值等设置。" });
			return;
		}

		const helper = this.plugin.lastNativeHelper;
		new Setting(containerEl)
			.setName("抓帧来源")
			.setDesc(
				helper?.ok
					? `原生 helper v${helper.version ?? "?"} 可用：AVFoundation 抓帧 + Vision 人脸关键点，绕开 Electron 的媒体栈`
					: `原生 helper 不可用（${helper?.error ?? "未探测"}）。跑到插件目录执行 npm run build:camera 编译；也可以先用「仅浏览器 API」`,
			)
			.addDropdown((dropdown) => {
				dropdown.addOption("auto", "自动（优先原生）");
				dropdown.addOption("native", "仅原生 helper");
				dropdown.addOption("web", "仅浏览器 API");
				dropdown.setValue(this.plugin.settings.cameraSource);
				dropdown.onChange(async (value) => {
					this.plugin.settings.cameraSource = value as "auto" | "native" | "web";
					await this.plugin.saveSettings();
					void this.plugin.refreshNativeHelper().then(() => this.rerender());
				});
			})
			.addButton((button) =>
				button.setButtonText("重新检测").onClick(() => {
					void this.plugin.refreshNativeHelper().then(() => this.rerender());
				}),
			);

		new Setting(containerEl)
			.setName("仅在电源供电时运行")
			.setDesc(
				`电池供电（或探不到电源状态）时完全不开摄像头，省电、省电池；定时采样、测一次、抓调试图都会被拦住。` +
					`当前：${describePower(readPowerSource())}（${powerViaLabel(readPowerProbe().via)}）` +
					(this.plugin.lastCameraGate ? `；上次判定：${this.plugin.lastCameraGate.reason}` : ""),
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.cameraOnlyOnPower).onChange(async (value) => {
					this.plugin.settings.cameraOnlyOnPower = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		new Setting(containerEl)
			.setName("摄像头设备")
			.setDesc(
				this.plugin.lastCameras.length > 0
					? "系统默认设备可能是「连续互通相机」（iPhone）或虚拟摄像头。判断方法：采样时看 Mac 的摄像头指示灯有没有亮"
					: "先点「刷新列表」（可能需要先授权），拿到设备名后再选",
			)
			.addDropdown((dropdown) => {
				dropdown.addOption("", "系统默认");
				for (const device of this.plugin.lastCameras) {
					dropdown.addOption(device.id, device.label);
				}
				dropdown.setValue(this.plugin.settings.cameraDeviceId);
				dropdown.onChange(async (value) => {
					this.plugin.settings.cameraDeviceId = value;
					await this.plugin.saveSettings();
				});
			})
			.addButton((button) =>
				button.setButtonText("刷新列表").onClick(() => {
					void this.plugin.refreshCameraDevices().then(() => this.rerender());
				}),
			);

		this.addSlider(
			containerEl,
			"采样间隔",
			"每隔多久采一次",
			SETTINGS_BOUNDS.cameraSampleIntervalSec,
			() => this.plugin.settings.cameraSampleIntervalSec,
			async (value) => {
				this.plugin.settings.cameraSampleIntervalSec = value;
				await this.plugin.saveSettings();
			},
			"秒",
		);

		this.addSlider(
			containerEl,
			"单次采样时长",
			"每次开摄像头抓多久。眨眼约 15 次/分，不到 10 秒只能数出 0/1 次，档位会很粗，所以默认 20 秒",
			SETTINGS_BOUNDS.cameraSampleSeconds,
			() => this.plugin.settings.cameraSampleSeconds,
			async (value) => {
				this.plugin.settings.cameraSampleSeconds = value;
				await this.plugin.saveSettings();
			},
			"秒",
		);

		this.addSlider(
			containerEl,
			"距离提醒阈值",
			"估计距离低于这个值就提醒。先点下面「测一次」看实际数值，再定阈值",
			SETTINGS_BOUNDS.cameraDistanceCm,
			() => this.plugin.settings.cameraDistanceCm,
			async (value) => {
				this.plugin.settings.cameraDistanceCm = value;
				await this.plugin.saveSettings();
			},
			"cm",
		);

		new Setting(containerEl)
			.setName("检查眨眼（粗估）")
			.setDesc(
				"Vision 的眼部关键点是模型拟合的，闭眼时几乎不变，所以眨眼靠「眼部帧间像素变化 − 额头帧间变化」来估，" +
					"戴眼镜时噪声更大。窗口不足 10 秒只报次数、不报次/分。默认关闭，避免误报",
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.cameraBlinkCheck).onChange(async (value) => {
					this.plugin.settings.cameraBlinkCheck = value;
					await this.plugin.saveSettings();
					this.rerender();
				}),
			);

		if (this.plugin.settings.cameraBlinkCheck) {
			this.addSlider(
				containerEl,
				"每分钟眨眼下限",
				"低于这个值认为眨眼过少（干眼风险）。先「测一次」看实测值再定",
				SETTINGS_BOUNDS.cameraBlinksPerMin,
				() => this.plugin.settings.cameraBlinksPerMin,
				async (value) => {
					this.plugin.settings.cameraBlinksPerMin = value;
					await this.plugin.saveSettings();
				},
				"次/分",
			);
		}

		this.addSlider(
			containerEl,
			"摄像头提醒冷却",
			"两次摄像头提醒之间的最短间隔，别一直盯着你念",
			SETTINGS_BOUNDS.cameraCooldownSec,
			() => this.plugin.settings.cameraCooldownSec,
			async (value) => {
				this.plugin.settings.cameraCooldownSec = value;
				await this.plugin.saveSettings();
			},
			"秒",
		);

		new Setting(containerEl)
			.setName("存一张调试图")
			.setDesc("抓一帧并画上眼睛框，存到插件目录 bin/debug-snapshot.png（用来看取景和关键点对不对）")
			.addButton((button) =>
				button.setButtonText("抓取").onClick(() => {
					void this.plugin.snapshotForDebug().then((path) => {
						// 失败原因（电源门槛 / 找不到 helper）已经用 Notice 报过了，这里只报成功
						if (!path) return;
						new Notice(`已保存：${path}`, 15000);
					});
				}),
			);

		let holder: HTMLElement | null = null;
		new Setting(containerEl)
			.setName("测试摄像头")
			.setDesc("采一次样：结果会告诉你实际距离、人脸占比和信号值")
			.addButton((button) =>
				button.setButtonText("测一次").onClick(() => {
					if (!holder) return;
					void this.plugin.testCamera(holder).then(() => this.rerender());
				}),
			);

		holder = containerEl.createDiv({ cls: "lookaway-camera-holder" });

		const support = probeCameraSupport();
		if (!support.getUserMedia && this.plugin.settings.cameraSource === "web") {
			containerEl.createDiv({
				cls: "lookaway-diag-note",
				text: "当前环境拿不到 getUserMedia：Obsidian 可能禁止了摄像头，或在非安全上下文里运行。",
			});
		} else if (!support.faceDetector && !helper?.ok) {
			containerEl.createDiv({
				cls: "lookaway-diag-note",
				text:
					"浏览器路线需要 FaceDetector（Shape Detection API），当前没有启用。" +
					`先退出 Obsidian，再用这条命令启动：${faceDetectorLaunchHint()}` +
					`（特性名是 ${FACE_DETECTOR_FLAG.split("=")[1]}，写成 ShapeDetection 是无效的）。` +
					"更推荐用原生 helper。",
			});
		}
	}

	/** 未安装原生组件时的引导卡片（发布模式下这条路要走一次） */
	private renderInstallCard(containerEl: HTMLElement, state: "dev" | "release-missing"): void {
		const targets = this.plugin.installTargets();
		const card = containerEl.createDiv({ cls: "lookaway-install" });
		card.createDiv({ cls: "lookaway-install-title", text: "原生组件（LookAwayCamera）" });
		card.createDiv({ cls: "lookaway-install-state", text: describeInstallState(state) });

		const list = card.createEl("ol", { cls: "lookaway-install-steps" });

		if (state === "release-missing") {
			list.createEl("li", { text: HELPER_STEPS[0] });
			const step2 = list.createEl("li", { text: HELPER_STEPS[1] });
			if (targets) {
				const code = step2.createEl("code", { text: targets.binDir, cls: "lookaway-install-path" });
				code.addEventListener("click", () => {
					void navigator.clipboard?.writeText(targets.binDir);
					new Notice("已复制 bin 目录路径", 5000);
				});
			}
			list.createEl("li", { text: HELPER_STEPS[2] });
		} else {
			list.createEl("li", { text: "这个目录里有 native/lookaway-camera.swift（源码安装）" });
			const step2 = list.createEl("li", { text: "在插件目录执行 npm run build:camera" });
			if (targets) {
				step2.createEl("code", { text: targets.pluginDir, cls: "lookaway-install-path" });
			}
			list.createEl("li", { text: "回到这里点「已安装，重新检测」" });
		}

		const foot = card.createDiv({ cls: "lookaway-install-foot" });
		if (state === "release-missing") {
			foot
				.createEl("button", { cls: "mod-cta", text: "打开下载页" })
				.addEventListener("click", () => {
					if (!openExternalUrl(HELPER_DOWNLOAD_URL)) new Notice(`手动访问：${HELPER_DOWNLOAD_URL}`, 12000);
				});
		}
		foot
			.createEl("button", { text: "已安装，重新检测" })
			.addEventListener("click", () => {
				void this.plugin.refreshNativeHelper().then((helper) => {
					new Notice(helper.ok ? "原生组件可用，可以打开摄像头监控了" : `还没装好：${helper.error ?? "未找到"}`, 12000);
					this.rerender();
				});
			});
	}

	// ---------------------------------------------------------------- 概览与诊断

	private renderOverview(containerEl: HTMLElement): void {
		const { plugin } = this;
		const card = containerEl.createDiv({ cls: "lookaway-overview" });

		const head = card.createDiv({ cls: "lookaway-overview-head" });
		head.createDiv({ cls: "lookaway-overview-status", text: plugin.statusSummary() });
		head.createDiv({
			cls: "lookaway-overview-sub",
			text: `今日完成 ${plugin.todayCompleted} · 跳过 ${plugin.todaySkipped} · 连续达标 ${plugin.streakDays()} 天 · 近 7 天完成率 ${Math.round(
				plugin.completionRate(7) * 100,
			)}%`,
		});

		const chart = card.createDiv({ cls: "lookaway-chart" });
		const days = plugin.recentDays(7);
		const peak = Math.max(1, ...days.map((day) => day.fired));
		for (const day of days) {
			const column = chart.createDiv({ cls: "lookaway-bar-column" });
			const bar = column.createDiv({ cls: "lookaway-bar" });
			bar.setCssStyles({ height: `${Math.max(day.fired > 0 ? 8 : 0, (day.fired / peak) * 100)}%` });
			if (day.completed > 0) {
				const part = bar.createDiv({ cls: "lookaway-bar-part lookaway-bar-completed" });
				part.setCssStyles({ height: `${(day.completed / Math.max(1, day.fired)) * 100}%` });
			}
			if (day.skipped > 0) {
				const part = bar.createDiv({ cls: "lookaway-bar-part lookaway-bar-skipped" });
				part.setCssStyles({ height: `${(day.skipped / Math.max(1, day.fired)) * 100}%` });
			}
			column.createDiv({ cls: "lookaway-bar-label", text: day.key.slice(5) });
			column.setAttr("aria-label", `${day.key}：提醒 ${day.fired}，完成 ${day.completed}，跳过 ${day.skipped}`);
		}
		card.createDiv({ cls: "lookaway-overview-hint", text: "绿色 = 完成休息，橙色 = 跳过" });
	}

	private renderDiagnostics(containerEl: HTMLElement): void {
		const body = this.addCollapsible(containerEl, "诊断信息", "排查问题用的原始状态，平时不用看", this.diagnosticsOpen);

		const diag = body.createDiv({ cls: "lookaway-diagnostics" });
		for (const line of this.plugin.diagnostics()) {
			diag.createDiv({ text: line });
		}
		diag.createDiv({ cls: "lookaway-diag-note", text: `探测方式说明：${describeMode(this.plugin.screen.mode)}` });

		const lastSound = this.plugin.lastSound;
		if (lastSound && !lastSound.played) {
			diag.createDiv({ cls: "lookaway-diag-note", text: `上次提示音失败：${lastSound.reason ?? "未知"}` });
		}

		new Setting(body)
			.setName("重置计时")
			.setDesc("只清零两个计时器，不动设置和统计")
			.addButton((button) => {
				const action = button.setButtonText("清零两个计时");
				// setDestructive 是 Obsidian 1.13.0 新增的；minAppVersion 保持 1.4.0，
				// 低版本通过结构类型调已弃用的 setWarning（不直接引用符号，避开 no-deprecated）
				if (requireApiVersion("1.13.0")) action.setDestructive();
				else (action as unknown as { setWarning: () => void }).setWarning();
				return action.onClick(() => {
					this.plugin.resetCounters();
					this.rerender();
				});
			});
	}

	// ---------------------------------------------------------------- 工具

	/** 折叠区块：默认收起，点标题展开 */
	private addCollapsible(
		containerEl: HTMLElement,
		title: string,
		desc: string | undefined,
		initiallyOpen: boolean,
	): HTMLElement {
		const wrapper = containerEl.createDiv({ cls: "lookaway-collapsible" });
		const header = wrapper.createEl("button", { cls: "lookaway-collapsible-header" });
		header.createSpan({ cls: "lookaway-collapsible-caret", text: "▸" });
		header.createSpan({ cls: "lookaway-collapsible-title", text: title });
		if (desc) header.createSpan({ cls: "lookaway-collapsible-desc", text: desc });

		const body = wrapper.createDiv({ cls: "lookaway-collapsible-body" });
		const apply = (open: boolean) => {
			body.toggleClass("is-collapsed", !open);
			header.toggleClass("is-open", open);
		};
		apply(initiallyOpen);

		header.addEventListener("click", () => {
			this.diagnosticsOpen = body.hasClass("is-collapsed");
			apply(this.diagnosticsOpen);
		});

		return body;
	}

	private addSlider(
		containerEl: HTMLElement,
		name: string,
		desc: string,
		bounds: { min: number; max: number; step: number },
		read: () => number,
		write: (value: number) => Promise<void>,
		unit: string,
	): void {
		const setting = new Setting(containerEl).setName(name);
		const renderDesc = () => setting.setDesc(`${desc}（当前：${read()} ${unit}）`);
		renderDesc();

		setting.addSlider((slider) =>
			slider
				.setLimits(bounds.min, bounds.max, bounds.step)
				.setValue(read())
				.onChange(async (value) => {
					await write(value);
					renderDesc();
				}),
		);
	}
}

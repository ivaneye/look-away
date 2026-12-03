# Look Away

Obsidian 护眼提醒插件，按 20-20-20 法则工作：到点了就全屏盖住屏幕，逼你看向 6 米外 20 秒。

> **插件本体不包含任何原生二进制**：计时、提醒、遮罩、日记、多屏浮层开箱即用；
> 只有实验性的「距离 / 眨眼」检测需要你**自己到 GitHub Release 下载** `LookAwayCamera.zip`，
> 解压放进 `<插件目录>/bin/`（见「实验性功能」一节）。不装就只是这两个指标不可用，不报错。

## 两个计时器

| 计时器 | 怎么算 | 默认 |
| --- | --- | --- |
| **Obsidian 使用时长** | 只有 Obsidian 窗口在前台时才累计 | 20 分钟 |
| **屏幕亮屏时长** | 桌面端系统「亮屏 + 人没离开」累计（含 Obsidian 的时间） | 30 分钟 |

**共享清零**：任意一个到点触发提醒后，两个计时器同时归零。
所以如果你一直待在 Obsidian 里，就是稳定的 20 分钟一提醒，不会出现「刚远眺完 10 分钟，屏幕计时又响一次」。

关掉「两个计时共享清零」可以变成两个互不干扰的独立计时器。

## 提醒方式

- **全屏倒计时浮层**（默认开）：半透明遮罩 + 圆环倒数，Esc 或点「跳过」可退出
- **系统通知**：走 OS 通知中心，Obsidian 在后台/最小化也能弹；macOS 上点通知可标记，Windows / Linux 会留在屏幕上不溜走
- **提示音**：系统通知自己带声音；如果关掉了系统通知、或者通知发不出去，就用应用内提示音兜底（不会双重响）。
  应用内提示音自己也有三级降级：WebAudio 合成 → `<audio>` 播内存里拼的 WAV → Electron `shell.beep()`，都不行时设置页会告诉你卡在哪一步
  音色是 基频 + 2/3 次谐波 叠的（纯正弦同峰值听起来明显比系统提示音弱），峰值归一化到 0.95、带 -2dBFS 限幅，
  响度向系统提示音看齐；嫌大声或其他就用设置里的「提示音音量」拉（默认 90%）
- **状态栏**：`👀 12:34 · 22:10` 分别是 Obsidian 和屏幕的剩余时间，点一下有菜单

## 设置页结构

分三个 Tab：

### 快捷设置（默认）

- **概览卡片**：一句话状态、今日完成/跳过、连续达标、近 7 天完成率、7 天堆叠柱
- **启用护眼提醒** 总开关
- **提醒强度**三档，一键应用：

| 档位 | 行为 | 计时 |
| --- | --- | --- |
| 轻度提醒（只提醒不打断） | 不弹全屏遮罩，只有系统通知 + 提示音；点一下就能跳过 | 20 / 30 分钟 |
| 标准 20-20-20 | 全屏倒数 20 秒；打字时等停手 3 秒 | 20 / 30 分钟 |
| 强制休息（打断使用） | 全屏遮罩，跳过要长按 3 秒，打字中也不推迟 | 20 / 30 分钟 |

当前设置命中哪档就高亮哪档；改过细项会显示「自定义」。档位只覆盖提醒强度和计时，不动摄像头/日记/演示联动。

### 高级设置

节奏（时长、共享清零、空闲暂停/清零）、提醒方式（倒计时/长按跳过/系统通知/提示音/音量/完整测试）、
不打扰（打字推迟、演示联动 + 联动来源卡片、专注模式）、显示（状态栏、多屏浮层）、
休息记录（写日记）、诊断信息（默认折叠）。

### 实验性功能

**先装原生组件**。摄像头涉及系统权限，所以故意留了一道手动安装的门槛（社区安装版没有
`bin/` 目录，也没有 swift 源码，必须自己装一次）：

1. 点「打开下载页」从 GitHub Release 下载 `LookAwayCamera.zip`
2. 解压后把 `LookAwayCamera.app` 整个放进插件目录下的 `bin/`（卡片上会显示路径，点一下可复制）
3. 点「已安装，重新检测」→ 变成「原生组件已安装」后，「启用摄像头监控」才会解禁

源码目录（有 `native/*.swift`）不用下载，直接 `npm run build:camera` 即可，卡片会给出对应命令。

装好之后：权限（含「单独运行一次」触发授权）、抓帧来源、电源门控、设备选择、
采样间隔/时长、距离阈值、眨眼检查（默认关）、提醒冷却、测一次、调试图。

### 按钮一览

| 位置 | 按钮 | 干什么 |
| --- | --- | --- |
| 快捷 · 现在就想休息一下 | 立即远眺 | 立刻发一条完整提醒 |
| 高级 · 系统通知 | 测试 / 系统设置 | 只测通知通道 / 跳系统通知设置 |
| 高级 · 提醒带提示音 | 试听 | 只播应用内提示音 |
| 高级 · 完整测试 | 发一条提醒 | 浮层 + 通知 + 提示音全走一遍 |
| 实验 · 摄像头权限 | 打开权限设置 / 单独运行一次 | 跳隐私设置 / 直接启动 helper.app 触发授权 |
| 实验 · 测试摄像头 | 测一次 / 抓取 | 采样一次看数字 / 存一张带眼睛框的调试图 |

## 空闲判定

人离开电脑时不该继续计时，也不该在空房间里弹提醒：

- 空闲超过 **2 分钟**（可调）→ 屏幕计时暂停
- 空闲超过 **5 分钟**（可调）→ 两个计时静默清零（眼睛已经休息过了，不提醒）
- 锁屏 / 系统休眠 → 两个计时清零

## 三个「让提醒真的被执行」的机制

| 机制 | 默认 | 行为 |
| --- | --- | --- |
| 打字时推迟提醒 | 开 | 检测到连续输入时等停手 3 秒再弹，最多推迟 2 分钟（不打断正在写的句子） |
| 跳过要长按 | 0 秒（关） | 调到 1–3 秒后，跳过按钮要按住到进度条填满；此时 **Esc 不再能直接跳过** |
| 跳过后收紧间隔 | 开 | 跳过一次 → 下次间隔 ×0.7（20 分钟变约 14 分钟）；完成一次恢复正常 |

## 完成 / 跳过的记账与统计

休息不打扰、也不做「休息完成」的二次提醒——倒计时走完就结束，安静记一笔：

- 倒计时走完 → 记「完成」，间隔恢复正常
- 中途关掉/跳过 → 记「跳过」，并把下次间隔收紧到约 70%（20 分钟 → 约 14 分钟）
- 设置页「统计」：今日提醒/完成/跳过、连续达标天数、近 7 天完成率，以及堆叠柱状图（绿=完成，橙=跳过）
- 数据存在 `data.json` 的 `daily` 数组里，保留最近 21 天

## 联动：OnePage 主题 与 File Cooker 插件

「演示时暂停」最早就是为这两个项目写的。两个都已上架 Obsidian 社区商店，设置页里点
**「在主题库中查看」/「在插件库中查看」** 会直接打开对应的商店页（`obsidian://show-theme?id=onepage`、
`obsidian://show-plugin?id=obsidian-file-cooker`）。

> 注意这两个 URI 的参数名不一样：插件用 `?id=`（manifest id），主题用 `?name=`（主题名，大小写敏感）。
> 主题写成 `?id=` 会被 Obsidian 静默忽略，点了没有任何反应。

### OnePage（主题）· [商店页](obsidian://show-theme?name=OnePage) · [源码](https://github.com/ivaneye/OnePage)

macOS 原生风格的 Obsidian 主题：暖白纸张（浅色）/ 暖棕·冷锚（暗色）双配色，基于 Cupertino 扩展出全套 Style Settings 自定义项。
自带**演示模式**——一键放大字号、隐藏侧栏 / 标签栏 / 状态栏，适合投屏阅读（由 Style Settings 生成命令，可绑快捷键）。
它开着演示模式时，本插件自动暂停计时和提醒。

### File Cooker（插件）· [商店页](obsidian://show-plugin?id=obsidian-file-cooker) · [源码](https://github.com/ivaneye/obsidian-files-cooker)

批量处理笔记的插件：把剪贴板、当前文件、搜索结果、Dataview / Bases 查询结果当"食材"，一条命令完成移动、重命名、改 frontmatter 属性、合并、删除、同步 flomo、加入 Canvas，动手前都有确认弹窗。
它自带**「开始演示」命令**（放大正文字号），同样会被本插件识别。

| 来源 | 识别方式 |
| --- | --- |
| OnePage 演示模式 | `body.demo-mode` |
| File Cooker 演示 | body 内联 `--font-text-size` ≥ 20px（它设的是 26px） |
| 自定义 | 设置里填的 CSS 选择器，命中即算 |

**专注模式**：macOS 专注/勿扰开着时安静（读 `~/Library/DoNotDisturb/DB/Assertions.json`，只看未失效的断言，每 15 秒刷新）。读不到文件时一律当作"没开"。

演示/专注命中时状态栏显示 `📽️ … 已暂停` / `🔕 专注模式中，稍后提醒`。

## 多显示器浮层

Obsidian 的 DOM 遮罩只能盖住自己的窗口，所以：

- **Obsidian 所在的屏** → 原来的 DOM 遮罩（有跳过按钮、有交互）
- **其它屏** → Electron 无边框窗口铺一层只读倒计时镜像（点击穿透、不抢焦点、`alwaysOnTop: screen-saver` 能盖全屏应用）
- **Obsidian 不在前台时** → 所有屏都铺镜像

拿不到 Electron remote 时这部分自动跳过，只留 DOM 遮罩；设置页和诊断里会写明是否可用。

## 摄像头监控（实验性）

默认**关闭**。开启后定期采样画面，估算两个指标：

| 指标 | 怎么算 | 备注 |
| --- | --- | --- |
| 离屏幕距离 | 人脸框高度 + 针孔模型（焦距 = 画面高 / 2 / tan(垂直视场角/2)，视场角按 40° 估） | 只是量级；**先点「测一次」看实际数值，再定阈值** |
| 眨眼频率 | 眼睛带状区域的亮度序列，滚动中位数做基线，跌破 18% 且快速回弹算一次眨眼 | 粗估；光照突变、低头都会干扰 |

### 省电：按电源状态开关

`电源供电` 才采样，`电池供电` 完全跳过（设置里可关掉这个限制）。电源状态探测优先级：

1. macOS：`pmset -g batt` 的 `Now drawing from 'AC Power' / 'Battery Power'`（只看这一行，**以它为准**）
2. 其它平台：`powerMonitor.isOnBatteryPower()`（只认真正的 boolean）
3. Linux：`/sys/class/power_supply/*/online`
4. 都拿不到 → `unknown`，**保守跳过采样**（宁可少采一次，也不偷偷吃电池）

**这个门槛管所有会亮摄像头的入口**：定时采样、「测一次」、「抓取」调试图、「单独运行一次」，
被拦住时 Notice 会写明原因和探测方式。采样时长默认 20 秒，**中途拔电会在 5 秒内停掉**
（浏览器路线 `track.stop()`，原生 helper 直接 `pkill`）。

原生 helper 还有一道独立硬保险（不依赖插件侧判断）：

```bash
./bin/lookaway-camera --power                        # 只问 IOKit，不动摄像头
./bin/lookaway-camera --duration 5 --require-ac      # 不是 AC 就拒绝，exit 2、指示灯不亮
```

诊断面板可以对照三方口径：「电源」「摄像头门槛」「helper 看到的电源」。


### 隐私与耗电姿势

- **只在采样那几秒开摄像头**，采完立刻 `track.stop()`，系统指示灯只会亮几秒
- 画面只在内存里算，不落盘、不上传
- 采样间隔默认 5 分钟、每次 20 秒；只在你没在演示/专注、且没有正在采样时才跑
- 打开开关后**不会立刻**亮灯，先等一个采样间隔；关掉开关会立刻释放摄像头
- 设置页点「测一次」会**接管**后台正在进行的采样，不会因为"上一次还没结束"卡住
- `getUserMedia` 有 10 秒超时（大概率是系统权限弹窗没人点），单次采样还有总时长上限，不会一直挂住
- **采样计时从"首帧就绪"开始**：第一次授权时 macOS 会弹 TCC 对话框，等待时间不算进采样时长，
  否则 3–5 秒的窗口会被弹窗吃光、一帧都抓不到（这曾导致"摄像头不可用：未知原因"）
- 失败时会把系统的摄像头授权状态（`granted` / `denied` / `prompt` / `unknown`）一起报出来
- **视频元素必须先挂进 DOM 再 `play()`**：Chromium 对游离的 media 元素会推迟出帧，`videoWidth` 会一直是 0
- 出不了画面时会报 `readyState` 和 `play()` 的错误；默认摄像头若是「连续互通相机」（iPhone）这类慢设备，
  在设置里换一个摄像头（点过「测一次」、授权之后设备名才会出现）

### 出不了画面怎么查

判断设备到底有没有被打开，最直接的信号是 **Mac 的摄像头指示灯（绿点）有没有亮**：

| 现象 | 含义 |
| --- | --- |
| 指示灯从没亮过 | 采集设备根本没启动。多半是系统默认设备指向了「连续互通相机」（iPhone）或虚拟摄像头，换一个设备 |
| 指示灯亮、但画面全黑 / `readyState=0` | 设备开了但渲染管线不出帧。插件会自动降级到 `ImageCapture.grabFrame()` / `MediaStreamTrackProcessor` 直接抓帧 |
| `track.muted === true` 超过 5 秒 | 设备连着但没数据。插件会直接判失败并指名设备 |

抓帧路线（自动降级）：

1. `<video>` + `drawImage`
2. `ImageCapture.grabFrame()` —— 不依赖渲染管线，专治"流开了但 `<video>` 不出帧"
3. `MediaStreamTrackProcessor` —— 从轨道直接读 VideoFrame

采样结果和诊断里都会写**实际打开了哪个设备、用的哪条抓帧路线**。

### 原生 helper（推荐，绕开 Electron 媒体栈）

`native/lookaway-camera.swift` → 编译成 `bin/lookaway-camera`，由插件 `spawn` 起来、读一行 JSON：

| 指标 | 实现 | 可靠度 |
| --- | --- | --- |
| 距离 | 人脸框高度 + 针孔模型；视场角取 `CMFormatDescription` 的 `HorizontalFieldOfView`（取不到用 55°） | 好：本机实测 61–96cm，可按实测值校准阈值 |
| 眨眼 | **局部变化检测**：比较「眼部帧间变化」和「额头帧间变化」的差值 —— 真眨眼只有眼部在变，光照/头动会让两者一起变，相减即可滤掉 | 可用：实测 11.5–17.8 次/分（真人 15–20） |
| 人脸 | `VNDetectFaceLandmarksRequest`，同时给出 `faceRatio` | 好 |

#### 眨眼是怎么算的（以及踩过的坑）

先试过两条"教科书"路线，都不行：

| 信号 | 实测 | 结论 |
| --- | --- | --- |
| 眼睛关键点 EAR | 中位数 0.158 → 最小 0.102，眨眼几乎不动 | ❌ Vision 是模型拟合，闭眼也"编"出眼睛形状 |
| 瞳孔关键点 | 862 帧从未缺失，闭眼也在 | ❌ 同上 |
| 眼部暗像素占比 | 0.11 → 最低 0.007，会掉但噪声大（戴眼镜更糟） | ⚠️ 只能粗估 |

最终方案是**局部变化检测**：

1. 把左右眼和额头各降采样成 12×8 的亮度网格
2. 每帧算 `眼部帧间变化 - 额头帧间变化`，得到"只有眼睛在动"的强度
3. 对最近 45 帧取中位数 + MAD 做自适应阈值，超过阈值后回落算一次眨眼
4. 头动超过 1.2% 画幅、或距上次眨眼不足 350ms（不应期）时不计
5. 超阈持续帧数上限按实测帧率换算（`0.35 × fps`），不写死 8 帧

**率的分母只算「攒够基线 → 最后一帧」这段真实有画面的时间**，不含 `startRunning()` 阻塞的 1–2 秒；
窗口不足 10 秒时不给次/分（5 秒窗口下 1 次眨眼会被折成 12 次/分，只能报 0/12），只报"数到 N 次"。
采样时长默认 20 秒就是这个原因。

实测两次 30 秒：11.5 / 17.8 次/分；20 秒采样：6 次 / 18.8 秒窗口 = 19 次/分。设置里的「检查眨眼」默认仍是关的，确认数值合理后再开。
采样结果的通知里会列出**每次眨眼的时刻**（`blinkEvents`）和超阈帧数（`dipFrames`），
用来分辨"没数到"还是"数错了"。

```bash
npm run build:camera                         # 需要 Xcode 命令行工具；产物 bin/lookaway-camera
./bin/lookaway-camera --duration 3           # 自测，输出一行 JSON
./bin/lookaway-camera --duration 5 --snapshot /tmp/eye.png   # 存一张带眼睛框的调试图
./bin/lookaway-camera --duration 30 --trace /tmp/trace.csv   # 逐帧指标（耳、亮度、边缘、暗比…）
```

设置里「抓帧来源」：

- **自动（优先原生）**：有 helper 就用，没有就退回浏览器 API
- **仅原生 helper**：只用 helper（浏览器采集被 Obsidian 卡死时用这个）
- **仅浏览器 API**：原来的 Web 路线

为什么值得多一个进程：本机实测，**同一台机器、同一个摄像头**，脱离 Obsidian 用 AVFoundation 立刻就有帧
（`{"frames":72,"faceRatio":0.96,"distanceCm":88.7}`），而 Obsidian 里是"活轨道 + 零帧 + 指示灯不亮"。
另外 Vision 的关键点比 `FaceDetector` + 亮度启发式准得多，眨眼计数才真的有依据。

> `bin/` 是构建产物：换机器（Intel / 不同 macOS）要重新 `npm run build:camera` 一次。

#### 为什么打成 `.app` 而不是裸二进制

macOS 的 TCC 是按**责任进程**（responsible process）判摄像头的。由 Obsidian 直接 spawn 的裸可执行文件，
责任进程会落到 `Obsidian Helper (Renderer).app` —— 而它**没有 `NSCameraUsageDescription`**，
于是系统静默拒绝：不弹窗、系统设置里也看不到 Obsidian，只得到一句 "用户拒绝了摄像头访问"。

现在 `npm run build:camera` 会额外产出 `bin/LookAwayCamera.app`（嵌入式 Info.plist + ad-hoc 签名），
插件用 `/usr/bin/open -n -g -W -a <bundle>` 启动它，bundle 自己就是责任进程，权限弹窗才会正常出现。

如果第一次仍被拒，设置页有个 **「单独运行一次」** 按钮：直接启动 bundle 触发一次系统授权，
允许之后 Obsidian 里再点「测一次」即可。

### 为什么 Obsidian 里可能一帧都拿不到

如果 `getUserMedia` 成功、轨道 `readyState=live`、`getSettings()` 有分辨率，但 `<video>` 一直
`readyState=0`、`play()` 不 resolve、三条抓帧路线全挂，而且**摄像头指示灯根本不亮**，那基本可以判定
macOS 侧的采集设备压根没启动。

已知原因之一（见 [Obsidian 论坛报告](https://forum.obsidian.md/t/macos-continuity-camera-is-detected-by-getusermedia-but-delivers-zero-video-frames-in-obsidian/116834)）：
Obsidian 的 app bundle 和 Electron helper 里**缺少 `NSCameraUseContinuityCameraDeviceType` 声明**，
导致 AVFoundation 创建输入设备失败——表现就是"有轨道、没帧、灯不亮"。

仓库里带了一个 A/B 验证脚本（只动副本，不碰 `/Applications/Obsidian.app`）：

```bash
./scripts/camera-ab-test.sh plist   # 副本 + 补 Info.plist 键 + ad-hoc 签名
./scripts/camera-ab-test.sh copy    # 只重新签名，用来排除 TCC 老化
```

副本跑通 = Obsidian 打包问题；副本也跑不通 = 得换 MediaPipe/原生 helper 方案。

### 依赖：FaceDetector

距离和眨眼都依赖 Chromium 的 Shape Detection API（`window.FaceDetector`）。它默认可能没启用，
这种情况下摄像头能打开、但测不出东西，诊断面板会写「可用（但没有 FaceDetector…）」。

想试试启用：

```bash
# 先完全退出 Obsidian（⌘Q），再执行；应用已经在跑的话 --args 不会生效
open -a Obsidian --args --enable-blink-features=FaceDetector
```

特性名就是 `FaceDetector`——Chromium 里 `ShapeDetection` 只是 mojo 服务名（`shape_detection.mojom`），
拿它当 Blink 功能名传是不会生效的。可以用 `ps -Ao command | grep Obsidian` 确认参数有没有真的传进去。

（不同 Obsidian/Electron 版本行为可能不同；如果连参数带上了仍然没有 `window.FaceDetector`，
说明这个 Electron 构建没编入 shape_detection 服务，就只剩 MediaPipe 之类的模型方案。）

## 休息记录写进日记

开启后在当天笔记末尾追加一行：

```markdown
- 14:32 远眺 20s ✅
- 15:07 远眺 20s ⏭ 跳过（屏幕已经亮了 30 分钟）
```

目标笔记：留空则跟随核心「日记」插件的目录+格式，也可以自己填格式（`日记/YYYY-MM-DD`、`daily/YYYYMMDD.md` 都行，只支持 `YYYY/YY/MM/M/DD/D/HH/mm/ss` 这些 token）。

## 命令与菜单

| 命令 | 作用 |
| --- | --- |
| Look Away: 立即远眺 | 清零两个计时并立刻弹提醒 |
| Look Away: 重置两个计时 | 只清零，不提醒 |
| Look Away: 延后 10 分钟提醒 | 临时闭嘴 10 分钟 |
| Look Away: 开启 / 暂停护眼提醒 | 开关计时 |
| Look Away: 发送一条测试提醒 | 浮层 + 通知都发，调样式用 |
| Look Away: 只测系统通知（不弹浮层） | 排查系统通知通道 |

## 安装

这个目录本身就是插件目录（`<vault>/.obsidian/plugins/look-away`）：

```bash
cd <vault>/.obsidian/plugins/look-away
npm install
npm run build      # 产出 main.js
```

然后在 Obsidian 里 **重启 → 设置 → 第三方插件 → 启用「Look Away」**。

开发时用 `npm run dev`（esbuild watch），配合 Hot Reload 插件或手动重载。

```bash
npm test           # 计时逻辑 + 设置合并 + 通知降级链的单元测试
npm run typecheck
```

> 单测里 `obsidian` 是假的（`tests/obsidian-mock.ts`，由 `vitest.config.ts` alias 过去），
> 因为 obsidian 包只发类型不发运行时 JS。

> 从旧名 `20-20-20` 改名而来：插件 id 现在是 `look-away`。原来在
> `<vault>/.obsidian/plugins/20-20-20/data.json` 里的设置和计数器不会自动搬过来，
> 需要的话把那个文件复制成 `look-away/data.json`。

## 系统通知发不出来？（macOS）

插件里通知有两条通道，自动降级：

1. **Electron 原生通知** —— 通过 `electron.remote.Notification`（拿不到 remote 时自动换 `@electron/remote`）
2. **Web Notification** —— 渲染进程的 `new Notification()`，同样进系统通知中心

两条都不通时就只会弹应用内 Notice，同时 console 里打 `[look-away] 系统通知发不出去`。

排查顺序：

1. 设置页拉到「当前状态」，看 `通知：…` 那行：
   - `发送通道：Electron 原生优先` → 通道没问题，往下看权限
   - `发送通道：Web Notification（permission=granted）` → 通道也在，往下看权限
   - `发送通道：不可用` → 确实没通道，只会有应用内提示（把上面的失败原因发出来）
   - `permission=denied` → 系统层面被关了，见第 2 条
2. 点设置页的 **打开系统通知设置** 按钮（macOS 会直接跳到「系统设置 → 通知」）：找到 **Obsidian**，打开「允许通知」，样式选「横幅」或「提醒」。注意「提醒」会一直留在屏幕上直到手动关掉。
3. 检查 **专注模式 / 勿扰模式**（右上角控制中心），开着的话通知会被吞。
4. 检查 **通知中心里的「Obsidian」分组**，有时候只是被折叠/静音了。
5. 还不行就跑命令「Look Away: 只测系统通知（不弹浮层）」：它会把两条通道各自的结果直接弹在界面上（✅/❌ + 原因），也在 Console 里打一份。

> macOS 第一次弹通知时系统会问权限，点「不允许」的话之后就必须手动去系统设置里打开，插件没法替你改。

## 提示音不响？

关掉「系统通知」后，提醒音改走应用内播放，顺序是：

1. **WebAudio** 现场合成的两声「叮咚」（复用同一个 `AudioContext`）
2. **`<audio>`** 播一份内存里现场拼出来的 WAV（绕开 AudioContext 被挂起的情况）
3. **Electron `shell.beep()`**，也就是 macOS 的系统提示音

排查：设置页点「提醒带提示音 → 试听」，它会直接告诉你走通了哪一级，或者每一级的失败原因；
「当前状态」里也有 `提示音：…` 和 `上次提示音：…` 两行。

最常见的坑是 **AudioContext 被自动播放策略挂起**：到点提醒时用户不在交互，此时新建的 context 会是 `suspended`，
调度看着成功、实际不出声。插件会在用户第一次点击/按键时提前唤醒 context（`primeAudio`），并把这种情况自动降级到第 2、3 级。

另一个坑是「有声但偏小」：单正弦波在相同峰值下听感比系统提示音弱一大截。现在的做法是 3 个谐波叠加 + 峰值 0.95 + 限幅器，
要再调就用「提示音音量」滑杆。

## 屏幕状态是怎么探测的

按能力从高到低自动降级，设置页底部会显示实际用的是哪一种：

1. `powerMonitor.getSystemIdleTime()`（Electron，跨平台，推荐）
2. macOS：`ioreg -c IOHIDSystem` 读 `HIDIdleTime`
3. Linux：`xprintidle`
4. 都不可用 → 退化为「始终算亮屏」，此时建议把空闲阈值调小

## 发布成社区插件时的注意点

原生 helper 让这个功能变强了，但也让分发变复杂：

| 问题 | 现状 | 处理办法 |
| --- | --- | --- |
| 架构 | `bin/` 里的二进制是当前机器架构（arm64） | 编译 `arm64` + `x86_64` 后 `lipo -create` 成 universal |
| 分发 | Obsidian 社区插件安装器只下载 `main.js` / `manifest.json` / `styles.css`，**不会下载额外文件** | 把二进制 + Info.plist base64 内联进 `main.js`，首次加载时解到插件目录（本机生成的文件没有 quarantine 属性，能直接跑） |
| 平台 | helper 只支持 macOS | `manifest.json` 设 `isDesktopOnly: true`；非 macOS 隐藏摄像头设置，只保留 Web API 路线 |
| 权限 | 每个用户第一次都要批准一次 `lookaway-camera` 的摄像头权限 | 设置页已有「单独运行一次」按钮引导 |
| 签名 | ad-hoc 签名 | 已验证在本机可行；如需分发给他人可考虑 Developer ID 签名 + 公证 |
| 体积 | 二进制 160KB → base64 约 215KB | 相对可接受 |

## 已知限制

- **移动端只有 Obsidian 计时**：Obsidian 移动端不能在后台跑插件代码，系统通知和屏幕计时都不可用。
- **macOS 通知权限**：首次弹系统通知时要在「系统设置 → 通知 → Obsidian」放行，否则只有应用内提示；权限被拒时插件会在第一次失败后弹一条提示，诊断面板也会写 `permission=denied`。
- **"屏幕亮屏"不是逐 App 统计**：插件拿不到 Chrome / VSCode 各自的使用时长，只有「机器亮着 + 人没离开」。想要逐 App 的屏幕使用时间，得用系统自带工具（macOS 屏幕使用时间 / iOS 屏幕使用时间）。
- 两个计时器共享清零时，屏幕的 30 分钟阈值实际只在「你不怎么用 Obsidian」的时候才会先到。
- **多屏镜像浮层依赖 Electron remote**：拿不到 remote 的环境（比如某些精简版客户端）会自动跳过，只留 Obsidian 窗口内的遮罩，诊断面板会写明原因。
- **摄像头监控的精度是"参考级"**：距离依赖对摄像头视场角的假设，眨眼靠亮度粗估，都别当医学指标用。
- **专注模式只能读状态、不能读你设的例外**：从断言文件里只能看出"有一个专注开着"，看不出"允许某些 App 通知"。

## 代码结构

```
src/
  main.ts           插件入口：生命周期、计时循环、状态栏、命令、菜单
  core.ts           纯逻辑：双计时引擎 + 工作时段判定（无 Obsidian 依赖，可单测）
  screen.ts         亮屏 / 空闲探测，多级降级
  overlay.ts        全屏倒计时浮层
  notify.ts         系统通知（Electron remote → Web Notification 降级）+ 窗口置顶
  sound.ts          提示音：WebAudio → <audio>+内存 WAV → shell.beep 三级降级
  camera.ts         浏览器摄像头会话：采样、三级抓帧、FaceDetector、用完即关
  native-camera.ts  原生 helper 的路径解析 / spawn / open bundle / JSON 解析
  distribution.ts   发布形态：安装位置、dev/release 判定、GitHub 下载引导
  presets.ts        快捷档位（轻度 / 标准 / 强制）
  vision.ts         纯计算：距离（针孔模型）、眼睛区域亮度、眨眼计数
  power.ts          电源状态（AC / 电池 / 未知）
  interop.ts        演示模式检测（OnePage / File Cooker / 自定义选择器）
  focus.ts          macOS 专注模式检测（DoNotDisturb 断言文件）
  journal.ts        休息记录写日记（路径可跟随核心 Daily Notes）
  multi-overlay.ts  多显示器镜像浮层（Electron BrowserWindow，点击穿透）
  electron.ts       window.require("electron") 的唯一入口
  settings.ts       设置类型、默认值、越界值合并、工作日数组规整
  settings-tab.ts   设置页（含通知自检、工作日选择、统计图表）
styles.css          状态栏 / 浮层 / 设置页样式（lookaway- 前缀）
tests/              单测；obsidian-mock.ts 是单测用的假 obsidian 模块
```

## 为什么用 `window.require("electron")` 而不是静态 import

移动端没有 `window.require`，静态 `import { execFileSync } from "child_process"` 会让插件在手机上直接加载失败。
所有 Electron / Node 能力都通过 `window.require` 惰性获取，失败就降级。

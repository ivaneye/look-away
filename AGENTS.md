# AGENTS.md — Look Away 开发与发布手册

给后续接手这个插件的 agent / 自己看的操作手册。**动手前先读完"坑位清单"那一节**，
这个项目里有好几处是踩过的坑，重复踩会白花很多时间。

---

## 1. 项目是什么

Obsidian 插件（id `look-away`），按 20-20-20 法则提醒远眺：

- 两个计时器：Obsidian 前台时长（默认 20 分钟）、屏幕亮屏时长（默认 30 分钟），任一到期互相清零
- 提醒方式：全屏倒计时遮罩（可多层显示器）、系统通知、提示音
- 快捷档位：轻度提醒 / 标准 20-20-20 / 强制休息
- 联动：OnePage 主题与 File Cooker 插件的「演示模式」、macOS 专注模式
- 记录：休息完成/跳过写入日记
- 实验性：摄像头监控（距离 + 眨眼），由 macOS 原生 helper 实现

## 2. 目录结构

```
src/
  main.ts            插件入口：生命周期、tick 循环、状态栏、命令、菜单、统计数据
  core.ts            纯计时引擎（无 Obsidian 依赖，单测覆盖）
  settings.ts        设置类型 / 默认值 / 越界夹取
  settings-tab.ts    设置页（三个 Tab：快捷 / 高级 / 实验性）
  presets.ts         快捷档位定义 + 当前档位判定
  overlay.ts         全屏倒计时遮罩（长按跳过、onTick 回调）
  multi-overlay.ts   其它显示器上的镜像浮层（Electron BrowserWindow）
  notify.ts          系统通知（Electron remote → Web Notification 降级）
  sound.ts           提示音（WebAudio → <audio>+内存 WAV → shell.beep）
  screen.ts          亮屏/空闲探测（powerMonitor → ioreg → xprintidle）
  electron.ts        window.require 的唯一入口；remote / shell / 打开外链
  camera.ts          浏览器摄像头会话（三级抓帧 + FaceDetector）
  native-camera.ts   原生 helper：路径解析、spawn、open bundle、JSON 解析
  vision.ts          纯计算：距离（针孔模型）、眼部亮度、眨眼计数
  distribution.ts    原生组件安装位置、dev/release 判定、下载引导
  interop.ts         演示模式检测（OnePage / File Cooker / 自定义选择器）+ 联动来源卡片数据
  focus.ts           macOS 专注模式检测（DoNotDisturb 断言文件）
  journal.ts         休息记录写日记（跟随核心 Daily Notes）
  power.ts           电源状态（AC / 电池 / 未知）
native/
  lookaway-camera.swift   原生 helper 源码（AVFoundation + Vision）
  Info.plist              写进 helper 的 bundle 信息（含 NSCameraUsageDescription）
scripts/
  build-camera-helper.sh  编译 helper + 打包 .app（开发用）
  build-release.sh        出发布产物（universal + zip + 校验）
  camera-ab-test.sh       Obsidian 摄像头抓不到帧时的 A/B 验证
tests/                     vitest；obsidian 由 tests/obsidian-mock.ts 代替
bin/                       构建产物（.app + 可执行文件），不入库也行
release/<version>/         发布产物输出目录
```

## 3. 常用命令

```bash
npm install                # 首次
npm run typecheck          # tsc --noEmit
npm test                   # vitest run（当前 126 条）
npm run build              # typecheck + esbuild 打包 main.js
npm run dev                # esbuild watch
npm run build:camera       # 编译原生 helper（当前机器架构）+ 打包 .app
npm run build:release      # 出发布产物到 release/<version>/
```

测试约定：

- `obsidian` 包只有类型没有运行时，`vitest.config.ts` 把它 alias 到 `tests/obsidian-mock.ts`；
  用到新的 obsidian 导出（`TFile`、`normalizePath`…）要同步加进 mock
- 纯逻辑（core / presets / vision / power / focus / journal / distribution / interop / native-camera）都应有单测
- 涉及 DOM / Electron 的部分不做单测，靠"失败可见"的设计：诊断面板 + Notice 里带原因

## 4. 发版流程（照抄即可）

1. **改版本号**，三处必须一致：
   - `manifest.json` 的 `version`
   - `package.json` 的 `version`
   - `versions.json` 增加一条 `"<version>": "<minAppVersion>"`
2. **改下载地址**：`src/distribution.ts` 的 `HELPER_DOWNLOAD_URL` 指向实际仓库的 releases
   （默认 `https://github.com/ivaneye/look-away/releases/latest`，发版前确认）
3. **更新 README**：设置页结构、命令表、已知限制（用户可见的行为变化一定要写）
4. **跑发布脚本**：

   ```bash
   npm run build:release
   ```

   它会做：版本一致性校验 → typecheck + 测试 + `main.js` → 编译 arm64/x86_64 并 `lipo` 成
   universal → 打包 `LookAwayCamera.app` 并 ad-hoc 签名 → 输出到 `release/<version>/`。
5. **上传到 GitHub Release**（tag = 版本号），四个文件：

   ```
   main.js
   manifest.json
   styles.css
   LookAwayCamera.zip
   ```

   前三个是 Obsidian 社区安装器会自动下载的；`LookAwayCamera.zip` 需要用户手动安装（见第 6 节）。
6. **提交社区插件**：给 `obsidianmd/obsidian-releases` 提 PR，加一条
   `{"id":"look-away","name":"Look Away","author":"wangyifan","repo":"<owner>/<repo>"}`。

## 5. 坑位清单（每条都实际踩过）

### 5.1 Obsidian 的 Chromium 在 macOS 上拿不到摄像头帧

现象：`getUserMedia` 成功、track `readyState=live`、`getSettings()` 有 640×480、未 muted，
但 `<video>` 永远 `readyState=0`、`play()` 不 resolve、三条抓帧路线全挂、**摄像头指示灯不亮**，
系统日志里没有任何 camera/TCC 事件。

原因：Obsidian 的 app/helper 缺 `NSCameraUseContinuityCameraDeviceType`，且启动参数里带着
`--disable-features=TimeoutHangingVideoCaptureStarts`（采集启动挂住时不会报错）。

结论：**不要在这条路上继续投入**，用原生 helper（`native/lookaway-camera.swift`）。
`scripts/camera-ab-test.sh` 保留了当时的 A/B 验证脚本，只改副本、不碰 `/Applications/Obsidian.app`。

### 5.2 TCC 责任进程：裸二进制会被静默拒绝

由 Obsidian spawn 的裸可执行文件，TCC 的责任进程会落到 `Obsidian Helper (Renderer).app`，
它**没有 `NSCameraUsageDescription`** → 系统直接拒绝，不弹窗，系统设置里也看不到 Obsidian。
`tccutil reset Camera md.obsidian` 对此无效（被拒的不是它）。

正确做法：把 helper 打成 `.app`（`native/Info.plist` + ad-hoc 签名），用
`/usr/bin/open -n -g -W -a <bundle> --args ... --out <json>` 启动，bundle 自己就是责任进程。
`open` 拿不到 stdout，所以结果通过 `--out` 写文件回传。

### 5.3 `show-theme` 用 `?name=`，不是 `?id=`

Obsidian 的 URI 处理器：

```js
register("show-plugin", e => ... setAutoOpen(e.id)   ...)   // 插件：manifest id
register("show-theme",  e => ... setAutoOpen(e.name) ...)   // 主题：主题名（大小写敏感）
```

主题写 `?id=` 会被静默忽略（点了没反应）。当前值：`obsidian://show-theme?name=OnePage`。

### 5.4 Blink 检测：Vision 的关键点不可用

实测（30 秒 / 847 帧）：

- 眼睛关键点 EAR：中位数 0.158 → 最小 0.102，眨眼几乎不动（Vision 是模型拟合，闭眼也"编"形状）
- 瞳孔关键点：从未缺失，闭眼也在
- 暗像素占比：会掉但噪声大（戴眼镜更糟）

最终方案 = **局部变化检测**：眼部帧间变化 − 额头帧间变化，用中位数 + MAD 自适应阈值，
头动 >1.2% 画幅重置基线，眨眼同一次事件 350ms 不应期。实测 11.5 / 17.8 次/分。
⚠️ 改这块之前先看 `native/lookaway-camera.swift` 里的注释，别再回到 EAR。

**统计口径的两个坑（2024-10 修）**：

- 率的分母不能用 `startedAt`。`session.startRunning()` 会阻塞 1–2 秒（首帧要到 1.9s 才出现），
  5 秒采样的 `elapsed` 实际是 7 秒 → 率被低估 40%。现在算 `countStartAt → lastFrameAt`。
- 率 = 整数次 × 60 / 窗口。5 秒窗口一档就是 12 次/分，真人 15 次/分会被量成「0 或 12」，
  看起来像检测坏了，其实是分辨率不够。**窗口 < 10 秒时 `blinksPerMin` 返回 null**，
  只报 `blinkCount`；采样时长默认也从 5 秒改成了 20 秒（`SETTINGS_BOUNDS` 5–30）。
  通知里额外给出 `blinkEvents`（每次眨眼时刻）和 `dipFrames`，用来分辨"没数到"还是"数错了"。

调试工具（helper 自带）：

```bash
./bin/lookaway-camera --duration 5 --snapshot /tmp/eye.png    # 存一帧并画上眼睛框
./bin/lookaway-camera --duration 30 --trace /tmp/trace.csv    # 逐帧指标（ear/mean/edge/dark/eyeDelta…）
```

### 5.5 摄像头电源门槛（拔了电还亮灯的那次）

需求是「不插电就别碰摄像头」，旧代码只在**定时采样**这一条路上做了判断，所以有五个漏口：

1. **手动入口全部没门槛**：`testCamera`（测一次）/ `snapshotForDebug`（抓调试图）/
   `launchHelperForAuth`（单独运行一次）直接开摄像头。调试眨眼时最常点的就是这几个。
2. **`isOnBatteryPower()` 不可信**。@electron/remote 代理层给出 `undefined`（旧代码当成"在充电"）
   甚至给出与系统相反的 boolean 都有可能。现在 **macOS 以 `pmset` 为准**，powerMonitor 只做兜底，
   两条路说法不一致时把分歧写进 `PowerProbe.detail`（诊断面板可见）。
3. **pmset 不能全段正则**：只认 `Now drawing from '...'` 那一行。
4. **15 秒缓存**：缓存可能是拔电源之前填的。门槛判定一律 `readPowerProbe(now, true)` 绕缓存。
5. **采样中途拔电**：现在时长 20 秒，tick 里每 5 秒硬探一次 `cameraPowerWatch()`，不是 AC 就
   `camera.stop()` + `killNativeHelper()`（`pkill -f LookAwayCamera.app/...`），结果标记
   `cameraAbortReason` 丢弃。

插件侧所有入口统一过 `evaluateCameraGate()`（`src/power.ts`，纯函数有单测），`runCameraSample()`
入口再做一道路槛兜底。但**插件侧全部判断都可能错**，所以加了原生硬保险：

```bash
./bin/lookaway-camera --power           # 只问 IOKit，不动摄像头
./bin/lookaway-camera --duration 5 --require-ac   # 不是 AC 就拒绝，exit 2
```

`--require-ac` 是插件在 `cameraOnlyOnPower` 打开时自动传的：helper 用 `IOPSCopyPowerSourcesInfo`
+ `IOPSGetProvidingPowerSourceType` 自己问系统，拒绝时连 `AVCaptureDevice` 都不打开
（返回里 `authStatus` 仍是 `unknown`、`frames: 0` —— 指示灯不会亮）。
`Result.power` 字段会把 helper 看到的电源状态回传给插件，诊断面板里能跟插件自己探测的结果对照。

### 5.6 其它零碎

- `AVCaptureDevice.Format.videoFieldOfView` 在 macOS 上不可用；用
  `CMFormatDescriptionGetExtensions` 里的 `kCMFormatDescriptionExtension_HorizontalFieldOfView`
  （千分之一度），取不到退回 55°
- 编译 x86_64 slice 时 `-target x86_64-apple-macos12.0` 会因为 CommandLineTools 缺
  `libswiftCompatibility56.a` 链接失败；**用 13.0**
- Bash heredoc 里 `$VAR` 后面紧跟全角字符（如 `）`）会被吞进变量名 → 写成 `${VAR}`
- `manifest.json` 故意保持 `isDesktopOnly: false`：手机端仍能用计时 + 浮层，
  Electron / 原生能力都是惰性获取、拿不到就降级。改成 true 会让手机端无法安装
- Obsidian 社区安装器**只下载 main.js / manifest.json / styles.css**，额外文件必须用户手动放

## 6. 原生组件（LookAwayCamera）的两种使用形态

| 形态 | 判定 | 用户操作 |
| --- | --- | --- |
| 源码目录 | 插件目录里有 `native/lookaway-camera.swift` | `npm run build:camera` |
| 社区安装版 | 既无 `bin/` 也无 `native/` | 从 GitHub 下 `LookAwayCamera.zip`，解压把 `LookAwayCamera.app` 放进 `<插件目录>/bin/`，再点「已安装，重新检测」 |

设计上**故意保留这道手动门槛**：摄像头敏感，愿意走这几步的人才会开。
未安装时设置页的「启用摄像头监控」是禁用的。

安装位置（`src/distribution.ts`）：

```
<插件目录>/bin/LookAwayCamera.app      ← 优先用这个启动（TCC 正确）
<插件目录>/bin/lookaway-camera         ← 兜底，直接 spawn
```

## 7. 代码约定

- 缩进用 **tab**；注释和 UI 文案用中文；面向用户的报错要**带原因和下一步**
- 纯逻辑放独立模块并写单测；`main.ts` 只做编排，不加业务算法
- 所有 Electron / Node 能力都必须经 `src/electron.ts` 的 `requireNode` / `getRemote` /
  `remoteModule` 拿（它们内部 try/catch，拿不到返回 null）——绝不要在模块顶层静态 import
  `electron` / `child_process` / `fs`，否则手机端加载即崩
- 重渲染设置页用 `this.rerender()`（保留滚动位置），不要直接 `this.display()`
- 新增设置项要同时改：`settings.ts`（类型 + 默认值 + 夹取）、设置页 UI、必要时 `tests/settings.test.ts`
- 新功能触发用户可见的提醒时，必须遵守"失败可见"：成功的走提示，失败的要在 Notice/诊断里写原因
- 统计相关：`data.json` 的 `daily` 数组保留 21 天，旧格式 `today` 会自动迁移

## 8. 现状与已知限制

- 距离：原生 helper，实测 61–96cm 区间，视场角取不到时按 55° 估；阈值要先「测一次」再定
- 眨眼：见 5.4，默认关闭（`cameraBlinkCheck`），打开后按 `cameraBlinksPerMin` 报警
- 多屏浮层：依赖 Electron remote，拿不到就只留 DOM 遮罩
- 系统通知：Electron remote → Web Notification 降级；两者都不行时只弹应用内提示
- 专注模式：只读断言文件，无法得知用户设的例外；读不到一律当作"没开"

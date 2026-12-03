// Look Away 原生摄像头助手
//
// 为什么要有这个东西：Obsidian 的 Chromium 采集管线在 macOS 上可能拿不到帧
// （轨道 live、但没有画面、指示灯不亮）。这个 helper 直接用 AVFoundation 抓帧、
// 用 Vision 做人脸关键点检测，完全绕开 Electron 的媒体栈。
//
// 用法：
//   lookaway-camera --duration 5 [--device <uniqueID>]
// 输出：一行 JSON（stdout），错误也走 JSON，退出码非 0 表示失败。
//
// 编译：scripts/build-camera-helper.sh（swiftc -O -swift-version 5）

import AVFoundation
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
import ImageIO
import IOKit.ps
import UniformTypeIdentifiers
import Vision

// MARK: - 结果

struct Result: Codable {
    var ok: Bool
    var frames: Int
    var faceRatio: Double
    var distanceCm: Double?
    var blinksPerMin: Double?
    var seconds: Double
    var device: String?
    var hfov: Double?
    var earMedian: Double?
    var earMin: Double?
    var earMax: Double?
    var dipsUnder10: Int?
    var contrastMedian: Double?
    var contrastMin: Double?
    var contrastMax: Double?
    var darkRatioMedian: Double?
    var darkRatioMin: Double?
    var dipFrames: Int?
    var yawSkips: Int?
    var eyeStatsFails: Int?
    var blinkEvents: [Double]?
    var eyePatchPixels: Int?
    var authStatus: String?
    var error: String?
    var version: String?
    /// 实际数到的眨眼次数：不受换算放大影响，5 秒采样也有意义
    var blinkCount: Int? = nil
    /// 真正计入眨眼的采样窗口（攒够基线 → 最后一帧），率的分母
    var blinkWindowSec: Double? = nil
    /// helper 自己看到的电源状态（IOKit）：ac / battery / unknown
    var power: String? = nil
}

// MARK: - 电源

/**
 * 摄像头能不能开的硬保险：由 helper 自己问 IOKit。
 *
 * 为什么在原生层再查一次：插件侧那条链很长（Electron remote → pmset → 缓存 → 门槛函数），
 * 任何一环说错话都会把采样“放行”。系统自己的电源来源没这层中间人，也不用 fork 子进程。
 */
enum PowerState: String {
    case ac
    case battery
    case unknown
}

func currentPowerState() -> PowerState {
    guard let snapshot = IOPSCopyPowerSourcesInfo()?.takeRetainedValue() else { return .unknown }
    guard let type = IOPSGetProvidingPowerSourceType(snapshot)?.takeUnretainedValue() as? String else {
        return .unknown
    }
    if type == (kIOPSACPowerValue as String) { return .ac }
    if type == (kIOPSBatteryPowerValue as String) { return .battery }
    return .unknown
}

let HELPER_VERSION = "1"

/// 结果同时写到 stdout 和（可选）文件：用 open 启动 .app bundle 时 stdout 是拿不到的
func emit(_ result: Result) -> Never {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    if let data = try? encoder.encode(result) {
        if let text = String(data: data, encoding: .utf8) {
            print(text)
            fflush(stdout)
        }
        if let outPath = CommandLineOutputPath.current {
            try? data.write(to: URL(fileURLWithPath: outPath))
        }
    }
    exit(result.ok ? 0 : 2)
}

/// --out 的全局位置（emit 在顶层调用，参数在 main 里解析后写进来）
enum CommandLineOutputPath {
    static var current: String?
}

// MARK: - 参数

struct Args {
    var duration: Double = 5
    var deviceID: String?
    var printVersion = false
    /// 只查电源、不动摄像头（--power），给插件做诊断用
    var printPower = false
    /// 电池供电就拒绝开摄像头（插件开了「仅在电源供电时运行」时传进来）
    var requireAC = false
    var snapshotPath: String?
    var tracePath: String?
    /// 把结果同时写一份到文件（用 open 启动 .app 时 stdout 拿不到）
    var outPath: String?

    static func parse() -> Args {
        var args = Args()
        var iterator = CommandLine.arguments.dropFirst().makeIterator()
        while let arg = iterator.next() {
            switch arg {
            case "--duration":
                if let value = iterator.next(), let parsed = Double(value) { args.duration = max(1, min(60, parsed)) }
            case "--device":
                args.deviceID = iterator.next()
            case "--version":
                args.printVersion = true
            case "--power":
                args.printPower = true
            case "--require-ac":
                args.requireAC = true
            case "--snapshot":
                args.snapshotPath = iterator.next()
            case "--trace":
                args.tracePath = iterator.next()
            case "--out":
                args.outPath = iterator.next()
            default:
                break
            }
        }
        return args
    }
}

// MARK: - 授权

var lastAuthStatus = "unknown"

func ensureCameraAccess() -> String? {
    let status = AVCaptureDevice.authorizationStatus(for: .video)
    switch status {
    case .authorized:
        lastAuthStatus = "authorized"
        return nil
    case .notDetermined:
        lastAuthStatus = "notDetermined"
        let semaphore = DispatchSemaphore(value: 0)
        var granted = false
        AVCaptureDevice.requestAccess(for: .video) { ok in
            granted = ok
            semaphore.signal()
        }
        semaphore.wait()
        lastAuthStatus = granted ? "authorized" : "denied-by-user"
        return granted ? nil : "用户拒绝了摄像头访问"
    case .denied:
        lastAuthStatus = "denied"
        return "摄像头访问被拒（系统设置 → 隐私与安全性 → 摄像头 → 勾选 Obsidian）"
    case .restricted:
        lastAuthStatus = "restricted"
        return "摄像头访问受限（系统策略 / 家长控制）"
    @unknown default:
        return "未知的摄像头授权状态"
    }
}

// MARK: - 几何

/// 水平视场角：从 format 描述里取（千分之一度），取不到就退回经验值 55°
func horizontalFOVDegrees(_ device: AVCaptureDevice?) -> Double? {
    guard let device else { return nil }
    let description = device.activeFormat.formatDescription
    guard let extensions = CMFormatDescriptionGetExtensions(description) as? [String: Any] else { return nil }
    guard let value = extensions[kCMFormatDescriptionExtension_HorizontalFieldOfView as String] as? NSNumber else { return nil }
    let degrees = value.doubleValue / 1000.0
    return degrees > 1 ? degrees : nil
}

/// 眼睛开合度：关键点包围盒的高宽比。睁眼约 0.3–0.5，闭眼接近 0.05–0.15
func eyeAspectRatio(_ region: VNFaceLandmarkRegion2D) -> Double? {
    let points = region.normalizedPoints
    guard points.count >= 4 else { return nil }
    var minX = Double.greatestFiniteMagnitude
    var maxX = -Double.greatestFiniteMagnitude
    var minY = Double.greatestFiniteMagnitude
    var maxY = -Double.greatestFiniteMagnitude
    for point in points {
        let x = Double(point.x)
        let y = Double(point.y)
        minX = min(minX, x)
        maxX = max(maxX, x)
        minY = min(minY, y)
        maxY = max(maxY, y)
    }
    let width = maxX - minX
    guard width > 0.0001 else { return nil }
    return (maxY - minY) / width
}

/// 眼睛区域的两个度量，都直接从像素算（紧贴眼部轮廓，不加太多外扩，否则被眼皮/脸颊稀释）：
///   contrast  —— 灰度标准差，睁眼时瞳孔/眼白反差大
///   darkRatio —— 暗像素占比，睁眼时瞳孔虹膜贡献暗像素，闭眼被眼睑盖住后立刻下降
/// 眨眼判定用 darkRatio：它比 EAR 和对比度都灵敏。
struct EyeStats {
    var contrast: Double
    var darkRatio: Double
    /// 眼睛区域平均亮度
    var mean: Double
    /// 水平梯度能量：睁眼时虹膜/眼睑边界给出强边缘，闭眼变平
    var edge: Double
    var pixels: Int
}

var lastStatsPixels = 0

/// 眼睛关键点 → 图像像素矩形（左上角原点，单位像素）
func eyePixelRect(faceBox: CGRect, region: VNFaceLandmarkRegion2D, width: Int, height: Int) -> CGRect? {
    let points = region.normalizedPoints
    guard points.count >= 3 else { return nil }

    var minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0
    for point in points {
        minX = min(minX, Double(point.x))
        maxX = max(maxX, Double(point.x))
        minY = min(minY, Double(point.y))
        maxY = max(maxY, Double(point.y))
    }
    let padX = max(0.004, (maxX - minX) * 0.12)
    let padY = max(0.004, (maxY - minY) * 0.20)

    let left = Double(faceBox.minX + CGFloat(minX - padX) * faceBox.width) * Double(width)
    let right = Double(faceBox.minX + CGFloat(maxX + padX) * faceBox.width) * Double(width)
    let top = (1 - Double(faceBox.minY + CGFloat(maxY + padY) * faceBox.height)) * Double(height)
    let bottom = (1 - Double(faceBox.minY + CGFloat(minY - padY) * faceBox.height)) * Double(height)

    let x0 = max(0, Int(left))
    let x1 = min(width - 1, Int(right))
    let y0 = max(0, Int(top))
    let y1 = min(height - 1, Int(bottom))
    guard x1 > x0, y1 > y0 else { return nil }
    return CGRect(x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1)
}

/// 存一张调试图：原帧 + 红色眼睛框
func saveSnapshot(_ pixelBuffer: CVPixelBuffer, rects: [CGRect], to path: String) {
    let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
    let context = CIContext()
    guard let cgImage = context.createCGImage(ciImage, from: ciImage.extent) else { return }
    let width = cgImage.width
    let height = cgImage.height
    guard let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(),
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return }
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
    ctx.setStrokeColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
    ctx.setLineWidth(2)
    for rect in rects {
        // CGContext 原点在左下，把左上角坐标翻过来
        let flipped = CGRect(x: rect.origin.x, y: CGFloat(height) - rect.origin.y - rect.height,
                             width: rect.width, height: rect.height)
        ctx.stroke(flipped)
    }
    guard let output = ctx.makeImage() else { return }
    let url = URL(fileURLWithPath: path)
    guard let destination = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else { return }
    CGImageDestinationAddImage(destination, output, nil)
    CGImageDestinationFinalize(destination)
}

func eyeStats(_ pixelBuffer: CVPixelBuffer, faceBox: CGRect, region: VNFaceLandmarkRegion2D) -> EyeStats? {
    let points = region.normalizedPoints
    guard points.count >= 3 else { return nil }

    var minX = 1.0, maxX = 0.0, minY = 1.0, maxY = 0.0
    for point in points {
        minX = min(minX, Double(point.x))
        maxX = max(maxX, Double(point.x))
        minY = min(minY, Double(point.y))
        maxY = max(maxY, Double(point.y))
    }
    // 只外扩一点点：眼睑运动主要体现在眼部本身
    let padX = max(0.004, (maxX - minX) * 0.12)
    let padY = max(0.004, (maxY - minY) * 0.20)

    let normalizedLeft = faceBox.minX + CGFloat(minX - padX) * faceBox.width
    let normalizedRight = faceBox.minX + CGFloat(maxX + padX) * faceBox.width
    let normalizedTop = 1 - (faceBox.minY + CGFloat(maxY + padY) * faceBox.height)
    let normalizedBottom = 1 - (faceBox.minY + CGFloat(minY - padY) * faceBox.height)

    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return nil }

    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)

    let x0 = max(0, Int(Double(normalizedLeft) * Double(width)))
    let x1 = min(width - 1, Int(Double(normalizedRight) * Double(width)))
    let y0 = max(0, Int(Double(normalizedTop) * Double(height)))
    let y1 = min(height - 1, Int(Double(normalizedBottom) * Double(height)))
    guard x1 > x0, y1 > y0 else { return nil }

    var lumas: [Double] = []
    lumas.reserveCapacity((x1 - x0 + 1) * (y1 - y0 + 1))
    var sum = 0.0
    var sumSquares = 0.0
    for y in y0...y1 {
        let row = base.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt8.self)
        for x in x0...x1 {
            let offset = x * 4
            let blue = Double(row[offset])
            let green = Double(row[offset + 1])
            let red = Double(row[offset + 2])
            let luma = 0.114 * blue + 0.587 * green + 0.299 * red
            lumas.append(luma)
            sum += luma
            sumSquares += luma * luma
        }
    }
    guard lumas.count > 12 else { return nil }

    let mean = sum / Double(lumas.count)
    let variance = max(0, sumSquares / Double(lumas.count) - mean * mean)
    let darkThreshold = mean * 0.72
    let darkCount = lumas.reduce(0.0) { $0 + ($1 < darkThreshold ? 1 : 0) }

    // 水平相邻像素的梯度均值：眼睑/虹膜边界越清楚，值越大
    var edgeSum = 0.0
    var edgeCount = 0.0
    if y1 > y0 {
        for y in y0...y1 {
            let row = base.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt8.self)
            var x = x0
            while x < x1 {
                let a = Int(x) * 4
                let b = Int(x + 1) * 4
                let lumaA = 0.114 * Double(row[a]) + 0.587 * Double(row[a + 1]) + 0.299 * Double(row[a + 2])
                let lumaB = 0.114 * Double(row[b]) + 0.587 * Double(row[b + 1]) + 0.299 * Double(row[b + 2])
                edgeSum += abs(lumaB - lumaA)
                edgeCount += 1
                x += 1
            }
        }
    }

    lastStatsPixels = lumas.count
    return EyeStats(
        contrast: variance.squareRoot(),
        darkRatio: darkCount / Double(lumas.count),
        mean: mean,
        edge: edgeCount > 0 ? edgeSum / edgeCount : 0,
        pixels: lumas.count
    )
}

/// 把一块区域降采样成固定网格（列×行）的亮度矩阵，用于帧间比较
struct Patch {
    var values: [Double]
}

func samplePatch(_ pixelBuffer: CVPixelBuffer, rect: CGRect, cols: Int = 12, rows: Int = 8) -> Patch? {
    CVPixelBufferLockBaseAddress(pixelBuffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return nil }

    let width = CVPixelBufferGetWidth(pixelBuffer)
    let height = CVPixelBufferGetHeight(pixelBuffer)
    let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)

    var values: [Double] = []
    values.reserveCapacity(cols * rows)
    for row in 0..<rows {
        let y = min(height - 1, max(0, Int(rect.origin.y + rect.height * (Double(row) + 0.5) / Double(rows))))
        let line = base.advanced(by: y * bytesPerRow).assumingMemoryBound(to: UInt8.self)
        for col in 0..<cols {
            let x = min(width - 1, max(0, Int(rect.origin.x + rect.width * (Double(col) + 0.5) / Double(cols))))
            let offset = x * 4
            let luma = 0.114 * Double(line[offset]) + 0.587 * Double(line[offset + 1]) + 0.299 * Double(line[offset + 2])
            values.append(luma)
        }
    }
    return Patch(values: values)
}

/// 两个同尺寸 patch 的平均绝对差
func meanAbsDiff(_ a: Patch, _ b: Patch) -> Double {
    guard a.values.count == b.values.count, !a.values.isEmpty else { return 0 }
    var sum = 0.0
    for index in 0..<a.values.count {
        sum += abs(a.values[index] - b.values[index])
    }
    return sum / Double(a.values.count)
}

func median(_ values: [Double]) -> Double {
    guard !values.isEmpty else { return 0 }
    let sorted = values.sorted()
    let mid = sorted.count / 2
    return sorted.count % 2 == 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

// MARK: - 采集 + 分析

final class Analyzer: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    private let queue = DispatchQueue(label: "lookaway.camera.analysis")
    private let session = AVCaptureSession()
    private let startedAt = Date()

    private(set) var deviceName = ""
    private(set) var hfovDegrees: Double?
    private var deviceRef: AVCaptureDevice?

    private var frames = 0
    private var framesWithFace = 0
    /// 首帧 / 末帧时间：算率的分母只能取「真的有画面」的这段，
    /// 不能取 startedAt（session.startRunning() 会阻塞 1~2 秒，那段是空转）
    private var firstFrameAt: Date?
    private var lastFrameAt: Date?
    /// 攒够基线、开始计数的时刻
    private var countStartAt: Date?
    private var distances: [Double] = []
    private var ears: [Double] = []
    private var earsLeft: [Double] = []
    private var earsRight: [Double] = []
    private var contrasts: [Double] = []
    private var darkRatios: [Double] = []
    // 眨眼检测：眼部帧间变化 vs 额头帧间变化（差值抗全局光照/头部微动）
    private var prevEyeLeft: Patch?
    private var prevEyeRight: Patch?
    private var prevForehead: Patch?
    private var eyeDeltas: [Double] = []
    private var foreheadDeltas: [Double] = []
    private var signals: [Double] = []
    private var lastFaceCenter: CGPoint?
    private var blinkEvents: [Double] = []
    private var dipFrameCount = 0
    private var yawSkips = 0
    private var eyeStatsFails = 0
    var snapshotPath: String?
    var tracePath: String?
    var powerLabel: String?
    /// 把结果同时写一份到文件（用 open 启动 .app 时 stdout 拿不到）
    var outPath: String?
    private var snapshotSaved = false
    private var traceStarted = false
    private var lastPatchPixels = 0
    private var blinks = 0
    private var inDip = false
    private var dipSamples = 0

    /// 人脸实际高度（下巴到头顶）经验值
    private let faceHeightCm = 22.0

    /// 实测帧率（首帧→当前帧）。眨眼持续约 0.35 秒，换算成帧数要靠它，
    /// 不能写死 8 帧：15fps 下 8 帧是 0.53 秒，30fps 下只有 0.27 秒
    private var measuredFPS: Double {
        guard let firstFrameAt, let lastFrameAt, lastFrameAt > firstFrameAt, frames > 1 else { return 15 }
        return Double(frames - 1) / lastFrameAt.timeIntervalSince(firstFrameAt)
    }

    func start(deviceID: String?) throws {
        let device: AVCaptureDevice?
        if let deviceID, !deviceID.isEmpty {
            device = AVCaptureDevice(uniqueID: deviceID)
        } else {
            device = AVCaptureDevice.default(for: .video)
        }
        guard let device else { throw NSError(domain: "lookaway", code: 1, userInfo: [NSLocalizedDescriptionKey: "找不到摄像头"]) }

        deviceName = device.localizedName
        deviceRef = device

        let input = try AVCaptureDeviceInput(device: device)
        session.beginConfiguration()
        if session.canSetSessionPreset(.vga640x480) {
            session.sessionPreset = .vga640x480
        }
        guard session.canAddInput(input) else { throw NSError(domain: "lookaway", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法添加摄像头输入"]) }
        session.addInput(input)

        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA)]
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else { throw NSError(domain: "lookaway", code: 3, userInfo: [NSLocalizedDescriptionKey: "无法添加视频输出"]) }
        session.addOutput(output)
        session.commitConfiguration()

        session.startRunning()
    }

    func finish() -> Result {
        let elapsed = max(0.001, Date().timeIntervalSince(startedAt))
        session.stopRunning()

        // 率的分母用「开始计数 → 最后一帧」这段真实有画面的时间。
        // 用 elapsed 会把启动阻塞算进去，5 秒采样实际摊到 7 秒 → 率被低估 40%。
        let blinkWindowSec = countStartAt.flatMap { start in
            lastFrameAt.map { max(0, $0.timeIntervalSince(start)) }
        }
        // 窗口太短时率没有意义（1 次眨眼折成 12 次/分），宁可只给次数
        let blinksPerMin = blinkWindowSec.flatMap { window in
            window >= 10 ? Double(blinks) * 60.0 / window : nil
        }
        return Result(
            ok: frames > 0,
            frames: frames,
            faceRatio: frames > 0 ? Double(framesWithFace) / Double(frames) : 0,
            distanceCm: distances.isEmpty ? nil : median(distances),
            blinksPerMin: blinksPerMin,
            seconds: elapsed,
            device: deviceName,
            hfov: hfovDegrees,
            earMedian: ears.isEmpty ? nil : median(ears),
            earMin: ears.min(),
            earMax: ears.max(),
            dipsUnder10: ears.isEmpty ? nil : ears.filter { $0 < 0.10 }.count,
            contrastMedian: contrasts.isEmpty ? nil : median(contrasts),
            contrastMin: contrasts.min(),
            contrastMax: contrasts.max(),
            darkRatioMedian: darkRatios.isEmpty ? nil : median(darkRatios),
            darkRatioMin: darkRatios.min(),
            dipFrames: dipFrameCount,
            yawSkips: yawSkips,
            eyeStatsFails: eyeStatsFails,
            blinkEvents: blinkEvents.isEmpty ? nil : blinkEvents,
            eyePatchPixels: lastPatchPixels,
            authStatus: lastAuthStatus,
            error: frames > 0 ? nil : "没有收到任何视频帧",
            version: nil,
            blinkCount: blinks,
            blinkWindowSec: blinkWindowSec,
            power: powerLabel
        )
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let width = Double(CVPixelBufferGetWidth(pixelBuffer))
        let height = Double(CVPixelBufferGetHeight(pixelBuffer))
        frames += 1
        let frameAt = Date()
        if firstFrameAt == nil { firstFrameAt = frameAt }
        lastFrameAt = frameAt

        // 会话跑起来之后 activeFormat 才是最终格式，所以第一帧时再取一次视场角
        if hfovDegrees == nil {
            hfovDegrees = horizontalFOVDegrees(deviceRef) ?? 55.0
        }

        let request = VNDetectFaceLandmarksRequest()
        let handler = VNImageRequestHandler(cvPixelBuffer: pixelBuffer, orientation: .up, options: [:])
        do {
            try handler.perform([request])
        } catch {
            return
        }
        guard let face = request.results?.first as? VNFaceObservation else { return }
        framesWithFace += 1

        // 极端侧脸时关键点会崩，但 Vision 报的 yaw 比直觉大得多，阈值放宽到约 50°
        if let yaw = face.yaw?.doubleValue, abs(yaw) > 0.9 {
            yawSkips += 1
            return
        }

        // 距离：人脸框高度 + 针孔模型
        let faceHeightPx = Double(face.boundingBox.height) * height
        if faceHeightPx > 4, let hfov = hfovDegrees, hfov > 1, width > 0, height > 0 {
            let vfov = 2 * atan(tan(hfov * Double.pi / 360) * height / width)
            let focal = height / 2 / tan(vfov / 2)
            let distance = faceHeightCm * focal / faceHeightPx
            if distance.isFinite, distance > 1, distance < 500 {
                distances.append(distance)
            }
        }

        // 眨眼：双眼 EAR 均值，跟滚动中位数比
        guard let landmarks = face.landmarks,
              let left = landmarks.leftEye,
              let right = landmarks.rightEye,
              let leftEar = eyeAspectRatio(left),
              let rightEar = eyeAspectRatio(right)
        else { return }

        ears.append((leftEar + rightEar) / 2)
        earsLeft.append(leftEar)
        earsRight.append(rightEar)

        // 基线用最近 45 帧的中位数（约 1.5 秒），左右眼各自算
        let windowLeft = Array(earsLeft.suffix(45))
        let windowRight = Array(earsRight.suffix(45))
        guard windowLeft.count >= 12, windowRight.count >= 12 else { return }
        let baselineLeft = median(windowLeft)
        let baselineRight = median(windowRight)
        guard baselineLeft > 0.02, baselineRight > 0.02 else { return }

        let widthPx = CVPixelBufferGetWidth(pixelBuffer)
        let heightPx = CVPixelBufferGetHeight(pixelBuffer)
        if let path = snapshotPath, !snapshotSaved,
           let leftRect = eyePixelRect(faceBox: face.boundingBox, region: left, width: widthPx, height: heightPx),
           let rightRect = eyePixelRect(faceBox: face.boundingBox, region: right, width: widthPx, height: heightPx) {
            saveSnapshot(pixelBuffer, rects: [leftRect, rightRect], to: path)
            snapshotSaved = true
        }

        guard let leftStats = eyeStats(pixelBuffer, faceBox: face.boundingBox, region: left),
              let rightStats = eyeStats(pixelBuffer, faceBox: face.boundingBox, region: right)
        else {
            eyeStatsFails += 1
            return
        }

        // ---- 眨眼：比较「眼部帧间变化」和「额头帧间变化」 ----
        // 真眨眼时只有眼部在变；光照变化、头部微动会让两者一起变，相减就能滤掉。
        let faceCenter = CGPoint(x: face.boundingBox.midX, y: face.boundingBox.midY)
        if let last = lastFaceCenter {
            let shift = hypot(Double(faceCenter.x - last.x), Double(faceCenter.y - last.y))
            if shift > 0.012 {
                // 头动太大，上一帧的 patch 已经不可比，重置
                prevEyeLeft = nil
                prevEyeRight = nil
                prevForehead = nil
            }
        }
        lastFaceCenter = faceCenter

        let widthPxForPatch = CVPixelBufferGetWidth(pixelBuffer)
        let heightPxForPatch = CVPixelBufferGetHeight(pixelBuffer)
        // 额头区域：脸框上方 15% 高的那一条
        let foreheadTopNorm = 1 - Double(face.boundingBox.maxY - CGFloat(face.boundingBox.height * 0.02)) * 1.0
        let foreheadRect = CGRect(
            x: Double(face.boundingBox.minX + face.boundingBox.width * 0.25) * Double(widthPxForPatch),
            y: max(0, foreheadTopNorm * Double(heightPxForPatch)),
            width: Double(face.boundingBox.width * 0.5) * Double(widthPxForPatch),
            height: max(4, Double(face.boundingBox.height * 0.14) * Double(heightPxForPatch))
        )

        if let leftRect = eyePixelRect(faceBox: face.boundingBox, region: left, width: widthPxForPatch, height: heightPxForPatch),
           let rightRect = eyePixelRect(faceBox: face.boundingBox, region: right, width: widthPxForPatch, height: heightPxForPatch),
           let eyeLeft = samplePatch(pixelBuffer, rect: leftRect),
           let eyeRight = samplePatch(pixelBuffer, rect: rightRect),
           let forehead = samplePatch(pixelBuffer, rect: foreheadRect) {

            var eyeDelta = 0.0
            var baselineEyes = 0
            if let previous = prevEyeLeft {
                eyeDelta += meanAbsDiff(previous, eyeLeft)
                baselineEyes += 1
            }
            if let previous = prevEyeRight {
                eyeDelta += meanAbsDiff(previous, eyeRight)
                baselineEyes += 1
            }
            // 只有单眼有基线时只除以 1，否则信号被腰斩一半 → 眨眼漏检
            let haveEyeBaseline = baselineEyes > 0
            if baselineEyes > 0 { eyeDelta /= Double(baselineEyes) }

            let foreheadDelta = prevForehead.map { meanAbsDiff($0, forehead) } ?? 0
            prevEyeLeft = eyeLeft
            prevEyeRight = eyeRight
            prevForehead = forehead

            if haveEyeBaseline {
                let signal = eyeDelta - foreheadDelta
                eyeDeltas.append(eyeDelta)
                foreheadDeltas.append(foreheadDelta)
                signals.append(signal)

                let window = Array(signals.suffix(45))
                if window.count >= 12 {
                    // 攒够基线才算开始计数，率的分母从这一刻起算
                    if countStartAt == nil { countStartAt = frameAt }
                    let baseline = median(window)
                    let deviations = window.map { abs($0 - baseline) }
                    let mad = median(deviations)
                    let threshold = baseline + max(1.2, 3.0 * mad)

                    if signal > threshold {
                        inDip = true
                        dipSamples += 1
                        dipFrameCount += 1
                    } else if inDip {
                        let now = Date().timeIntervalSince(startedAt)
                        let last = blinkEvents.last ?? -10
                        let dipLimit = max(4, min(30, Int(0.35 * measuredFPS)))
                        if dipSamples <= dipLimit && signal <= baseline + max(0.6, 1.2 * mad) && now - last > 0.35 {
                            blinks += 1
                            blinkEvents.append(now)
                        }
                        inDip = false
                        dipSamples = 0
                    }
                }
            }
        }

        contrasts.append((leftStats.contrast + rightStats.contrast) / 2)
        let darkRatio = (leftStats.darkRatio + rightStats.darkRatio) / 2

        if let tracePath {
            let line = String(
                format: "%.3f,%.4f,%.4f,%.4f,%.4f,%.4f,%.4f,%d,%d,%.3f,%.3f,%.3f\n",
                Date().timeIntervalSince(startedAt),
                (leftEar + rightEar) / 2,
                (leftStats.mean + rightStats.mean) / 2,
                (leftStats.edge + rightStats.edge) / 2,
                darkRatio,
                (leftStats.contrast + rightStats.contrast) / 2,
                Double(face.boundingBox.height),
                landmarks.leftPupil != nil && landmarks.rightPupil != nil ? 1 : 0,
                left.pointCount,
                eyeDeltas.last ?? 0,
                foreheadDeltas.last ?? 0,
                signals.last ?? 0
            )
            if !traceStarted {
                traceStarted = true
                try? "t,ear,mean,edge,dark,contrast,faceH,pupil,eyePoints,eyeDelta,fhDelta,signal\n".write(toFile: tracePath, atomically: true, encoding: .utf8)
            }
            if let handle = FileHandle(forWritingAtPath: tracePath) {
                handle.seekToEndOfFile()
                handle.write(line.data(using: .utf8) ?? Data())
                try? handle.close()
            }
        }
        darkRatios.append(darkRatio)
        lastPatchPixels = lastStatsPixels

        darkRatios.append(darkRatio)
    }
}

// MARK: - main

let args = Args.parse()
CommandLineOutputPath.current = args.outPath
let powerState = currentPowerState()

if args.printVersion || args.printPower {
    emit(Result(ok: true, frames: 0, faceRatio: 0, distanceCm: nil, blinksPerMin: nil, seconds: 0,
                device: nil, hfov: nil, earMedian: nil, earMin: nil, earMax: nil, dipsUnder10: nil, contrastMedian: nil, contrastMin: nil, contrastMax: nil, darkRatioMedian: nil, darkRatioMin: nil, dipFrames: nil, yawSkips: nil, eyeStatsFails: nil, eyePatchPixels: nil, authStatus: lastAuthStatus, error: nil, version: HELPER_VERSION, power: powerState.rawValue))
}

// 电源门槛放在最前面：连摄像头设备都不去打开，指示灯不会亮
if args.requireAC, powerState != .ac {
    emit(Result(ok: false, frames: 0, faceRatio: 0, distanceCm: nil, blinksPerMin: nil, seconds: 0,
                device: nil, hfov: nil, earMedian: nil, earMin: nil, earMax: nil, dipsUnder10: nil, contrastMedian: nil, contrastMin: nil, contrastMax: nil, darkRatioMedian: nil, darkRatioMin: nil, dipFrames: nil, yawSkips: nil, eyeStatsFails: nil, eyePatchPixels: nil, authStatus: lastAuthStatus, error: "电源不是 AC（IOKit: \(powerState.rawValue)），按设置不开摄像头", version: HELPER_VERSION, power: powerState.rawValue))
}

if let denied = ensureCameraAccess() {
    emit(Result(ok: false, frames: 0, faceRatio: 0, distanceCm: nil, blinksPerMin: nil, seconds: 0,
                device: nil, hfov: nil, earMedian: nil, earMin: nil, earMax: nil, dipsUnder10: nil, contrastMedian: nil, contrastMin: nil, contrastMax: nil, darkRatioMedian: nil, darkRatioMin: nil, dipFrames: nil, yawSkips: nil, eyeStatsFails: nil, eyePatchPixels: nil, authStatus: lastAuthStatus, error: denied, version: HELPER_VERSION))
}

let analyzer = Analyzer()
analyzer.snapshotPath = args.snapshotPath
analyzer.tracePath = args.tracePath
analyzer.powerLabel = powerState.rawValue
do {
    try analyzer.start(deviceID: args.deviceID)
} catch {
    emit(Result(ok: false, frames: 0, faceRatio: 0, distanceCm: nil, blinksPerMin: nil, seconds: 0,
                device: nil, hfov: nil, earMedian: nil, earMin: nil, earMax: nil, dipsUnder10: nil, contrastMedian: nil, contrastMin: nil, contrastMax: nil, darkRatioMedian: nil, darkRatioMin: nil, dipFrames: nil, yawSkips: nil, eyeStatsFails: nil, eyePatchPixels: nil, authStatus: lastAuthStatus, error: error.localizedDescription, version: HELPER_VERSION))
}

Thread.sleep(forTimeInterval: args.duration)
emit(analyzer.finish())

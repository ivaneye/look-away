#!/usr/bin/env bash
#
# 编译原生摄像头 helper（AVFoundation + Vision）
#
# 需要 Xcode 命令行工具：xcode-select --install
# 产物：bin/lookaway-camera（arm64 / x86_64 取决于当前机器）

set -euo pipefail

cd "$(dirname "$0")/.."

OUT="bin/lookaway-camera"
APP="bin/LookAwayCamera.app"
mkdir -p bin

if ! command -v swiftc >/dev/null 2>&1; then
	echo "找不到 swiftc，请先安装 Xcode 命令行工具：xcode-select --install" >&2
	exit 1
fi

echo "== 编译 native/lookaway-camera.swift → $OUT"
# 把 Info.plist 嵌进 Mach-O（__TEXT,__info_plist）：
# 这样 helper 有自己的 bundle 身份和 NSCameraUsageDescription，
# TCC 归属判定异常时也能正常弹权限请求
swiftc -O -swift-version 5 \
	-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist \
	native/lookaway-camera.swift -o "$OUT"
chmod +x "$OUT"

# ad-hoc 签名（改过 Mach-O 后必须重签）
codesign --force --sign - "$OUT" >/dev/null 2>&1 || echo "!! 签名失败（不影响本地运行，但 TCC 身份会弱一些）"

# 打成 .app bundle：用 open 启动时它自己就是"责任进程"，
# TCC 才能把摄像头权限正确归到它名下并弹窗（Obsidian 的 Renderer/Plugin helper 没有
# NSCameraUsageDescription，子进程继承过去会被静默拒绝）
echo "== 打包 $APP"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$OUT" "$APP/Contents/MacOS/lookaway-camera"
cp native/Info.plist "$APP/Contents/Info.plist"
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || echo "!! bundle 签名失败"

echo "== 自检"
"$OUT" --version

cat <<'MSG'

完成。接下来在 Obsidian 里：
  1) 设置 → 摄像头 → 抓帧来源选「自动」或「仅原生」
  2) 点「测一次」

注意：
  · helper 由 Obsidian 启动，摄像头权限沿用 Obsidian 自己的授权
  · 换机器（Intel / 不同 macOS）要重新编译一次
  · 改了 .swift 之后重跑本脚本
MSG

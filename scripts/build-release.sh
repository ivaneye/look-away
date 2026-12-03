#!/usr/bin/env bash
#
# 构建可发布的产物：main.js / manifest.json / styles.css + LookAwayCamera.zip
#
# 产物输出到 release/<version>/，直接拖到 GitHub Release 即可。
#
# 做四件事：
#   1. 类型检查 + 单元测试 + 打包 main.js
#   2. 编译 universal（arm64 + x86_64）原生 helper，打包成 .app + zip
#   3. 校验 manifest 的关键字段（isDesktopOnly 必须是 true）
#   4. 打印上传清单和版本号一致性检查

set -euo pipefail

cd "$(dirname "$0")/.."

echo "== 0/4 版本一致性"
VERSION=$(python3 -c "import json;print(json.load(open('manifest.json'))['version'])")
PKG_VERSION=$(python3 -c "import json;print(json.load(open('package.json'))['version'])")
echo "   manifest: $VERSION / package.json: $PKG_VERSION"
if [ "$VERSION" != "$PKG_VERSION" ]; then
	echo "!! 版本号不一致，先统一（manifest.json / package.json / versions.json）" >&2
	exit 1
fi
python3 - <<'PY'
import json, sys
manifest = json.load(open("manifest.json"))
# 这个插件刻意保持 isDesktopOnly=false：手机端仍能用计时 + 浮层（Electron/原生能力都是惰性获取、拿不到就降级）。
# 如果你决定改成 true，记得在 README 里说明手机端不再可用。
if manifest.get("isDesktopOnly") is not False:
    print("   ! isDesktopOnly 不是 false —— 确认这是有意为之（手机端将无法安装）")
versions = json.load(open("versions.json"))
if manifest["version"] not in versions:
    print(f"!! versions.json 里缺少 {manifest['version']} 这一条", file=sys.stderr)
    sys.exit(1)
# 社区审核会报 error 的两条，发版前先自己卡住
desc = manifest.get("description", "")
if "Obsidian" in desc:
    print("!! description 里不能出现 Obsidian（审核会报 error，平台名是隐含的）", file=sys.stderr)
    sys.exit(1)
if len(desc) > 250:
    print(f"!! description 超过 250 字符（当前 {len(desc)}）", file=sys.stderr)
    sys.exit(1)
print("   ✓ manifest / versions.json 校验通过")
PY

echo "== 1/4 类型检查 + 官方审核 lint + 测试 + 打包 main.js"
npm run typecheck
npm run lint
npm test
npm run build

# 审核规则 obsidianmd/no-static-styles-assignment：不要在 JS 里写内联样式
if grep -rn "\.style\." src/ >/dev/null 2>&1; then
	echo "!! src/ 里还有直接改 .style 的地方，改用 CSS 类 / setCssProps / setCssStyles：" >&2
	grep -rn "\.style\." src/ >&2
	exit 1
fi

echo "== 2/4 编译 universal 原生 helper"
mkdir -p bin
# 说明：x86_64 在 12.0 上会因为 CommandLineTools 里缺少对应架构的
# libswiftCompatibility56.a 而链接失败；13.0 起不需要这些兼容包，所以两个架构都定 13.0
swiftc -O -swift-version 5 \
	-target arm64-apple-macos13.0 \
	-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist \
	native/lookaway-camera.swift -o bin/lookaway-camera-arm64
swiftc -O -swift-version 5 \
	-target x86_64-apple-macos13.0 \
	-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/Info.plist \
	native/lookaway-camera.swift -o bin/lookaway-camera-x86_64
lipo -create bin/lookaway-camera-arm64 bin/lookaway-camera-x86_64 -output bin/lookaway-camera
lipo -info bin/lookaway-camera
rm -f bin/lookaway-camera-arm64 bin/lookaway-camera-x86_64

APP="bin/LookAwayCamera.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp bin/lookaway-camera "$APP/Contents/MacOS/lookaway-camera"
cp native/Info.plist "$APP/Contents/Info.plist"
codesign --force --deep --sign - "$APP"
"$APP/Contents/MacOS/lookaway-camera" --version

echo "== 3/4 打包产物"
OUT="release/$VERSION"
rm -rf "$OUT"
mkdir -p "$OUT"
cp main.js manifest.json styles.css "$OUT/"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$OUT/LookAwayCamera.zip"
ls -lh "$OUT"

echo "== 4/4 完成，上传这些文件到 GitHub Release（tag = ${VERSION}）"
cat <<MSG

  $OUT/main.js
  $OUT/manifest.json
  $OUT/styles.css
  $OUT/LookAwayCamera.zip      ← 用户手动下载安装的原生组件

提醒：
  · 发布前把 src/distribution.ts 里的 HELPER_DOWNLOAD_URL 改成实际仓库地址
  · Obsidian 的社区安装器只下载 main.js / manifest.json / styles.css，
    LookAwayCamera.zip 必须由用户自己下载解压到 <插件目录>/bin/
  · 首次使用摄像头时 macOS 会弹 lookaway-camera 的权限请求
  · AGENTS.md 里有完整的发布流程和踩过的坑
MSG

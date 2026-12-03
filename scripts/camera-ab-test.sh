#!/usr/bin/env bash
#
# Obsidian 摄像头 A/B 验证脚本（只操作副本，不动 /Applications/Obsidian.app）
#
# 背景：macOS 上 Obsidian 的 getUserMedia 会返回 readyState=live、有 settings 的轨道，
#       但一帧数据都没有，摄像头指示灯也不亮；系统日志里看不到任何 camera/TCC 事件。
#       社区已有同类报告，A/B 验证表明给 bundle 加上
#       NSCameraUseContinuityCameraDeviceType=true 之后帧就正常了。
#
# 用法：
#   ./scripts/camera-ab-test.sh plist     # 副本 + 加 Info.plist 键（推荐先试这个）
#   ./scripts/camera-ab-test.sh copy      # 只复制 + 重新 ad-hoc 签名（用来排除 TCC 老化）
#
# 跑之前请先完全退出 Obsidian（⌘Q）。测试完删掉副本即可。

set -euo pipefail

SRC="/Applications/Obsidian.app"
DEST="${DEST:-$HOME/Desktop/ObsidianCameraTest.app}"
MODE="${1:-plist}"

if [ ! -d "$SRC" ]; then
	echo "找不到 $SRC" >&2
	exit 1
fi

if pgrep -x Obsidian >/dev/null 2>&1; then
	echo "请先完全退出 Obsidian（⌘Q），否则副本会抢不到单实例锁 / 共享同一份配置。" >&2
	exit 1
fi

if [ "$MODE" != "plist" ] && [ "$MODE" != "copy" ]; then
	echo "用法：$0 [plist|copy]" >&2
	exit 1
fi

echo "== 1/3 复制应用（约 500MB，需要一会儿）"
rm -rf "$DEST"
ditto "$SRC" "$DEST"

if [ "$MODE" = "plist" ]; then
	echo "== 2/3 给主应用和所有 helper 补 NSCameraUseContinuityCameraDeviceType"
	patched=0
	for plist in "$DEST/Contents/Info.plist" "$DEST"/Contents/Frameworks/*/Contents/Info.plist; do
		[ -f "$plist" ] || continue
		/usr/libexec/PlistBuddy -c "Add :NSCameraUseContinuityCameraDeviceType bool true" "$plist" >/dev/null 2>&1 \
			|| /usr/libexec/PlistBuddy -c "Set :NSCameraUseContinuityCameraDeviceType true" "$plist" >/dev/null
		name=$(echo "$plist" | sed -e "s|$DEST/||" -e 's|/Contents/Info.plist||')
		echo "   ✓ $name"
		patched=$((patched + 1))
	done
	echo "   共处理 $patched 个 Info.plist"
else
	echo "== 2/3 跳过 plist 修改（copy 模式）"
fi

echo "== 3/3 重新做 ad-hoc 签名（改过 Info.plist 后原签名会失效）"
codesign --force --deep --sign - "$DEST" 2>/dev/null || {
	echo "   逐层签名…"
	for helper in "$DEST"/Contents/Frameworks/*.app; do
		codesign --force --sign - "$helper" 2>/dev/null || true
	done
	codesign --force --sign - "$DEST"
}
echo "   ✓ 签名完成"

cat <<EOF

============================================================
副本已准备好：$DEST

接下来：
  1) open "$DEST" --args --enable-blink-features=FaceDetector
  2) 副本打开同一个 vault（插件是按 vault 装的，直接就在）
  3) macOS 会把这个副本当成"新应用"重新要一次摄像头权限 → 允许
  4) Look Away 设置 → 摄像头 → 「测一次」，同时盯着摄像头指示灯

判读：
  · 有画面/有数字      → 就是 Obsidian 打包缺声明的问题，可以给官方提 issue（附上这个脚本）
  · 仍然零帧且灯不亮   → 不是这个键的问题，把副本里的报错发我，我换 MediaPipe/原生方案再试

测完清理：
  rm -rf "$DEST"
============================================================
EOF

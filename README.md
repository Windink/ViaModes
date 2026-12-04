# ViaModes · Via 插件集合

ViaModes 面向 **Android 版 Via 浏览器**，目前收录视频嗅探播放器用户脚本：嗅探网页媒体，并在内置播放器中播放、选集、续播或导出给外部播放器。

## 功能一览

- 嗅探 MP4、M3U8、WebM 等常见媒体，并提供可播放资源列表。
- 内置播放器支持手势控制、倍速、HLS 画质切换、进度记忆和连播。
- 支持选集、网页铺满、画中画/页内小窗，以及导出 `.m3u` 或交给外部播放器。
- 管理多标签页播放与后台媒体资源，减少 Android WebView 解码器耗尽。

## 安装

1. 下载 [`dist/via-video-player.user.js`](dist/via-video-player.user.js) 到 Android 设备。
2. 在 Via 中打开 **设置 → 通用（或 更多）→ 脚本 → ＋ → 导入脚本**，选择该文件。
3. 打开网页并播放视频；页面出现悬浮嗅探角标即表示脚本已运行。

建议使用 Via 5.x 或更新版本。更新后可在播放器菜单打开「自检」，确认脚本版本与构建时间。

## 开发

无需安装 npm 依赖。使用 Node.js 构建：

```sh
node build.mjs
```

源码位于 `src/`，构建产物写入 `dist/via-video-player.user.js`。测试与真机测试说明见 [`skills/README.md`](skills/README.md)，逐版本变更见 [`CHANGELOG.md`](CHANGELOG.md)。

## 故障排查

常见播放问题、解码器占用、无声音、弱网加载、Via 缓存及真机测试排查步骤已移至 [`docs/troubleshooting.md`](docs/troubleshooting.md)。

## 已知限制

- 某些站点只提供页面内 `blob:` 流或一次性鉴权地址，无法脱离原页面播放或导出。
- 外部播放器可能需要 Referer、Cookie 或仍有效的签名；导出的 `.m3u` 会尽可能携带页面上下文。
- MP4 跳转需要源站支持 HTTP Range；跨域 iframe 内的媒体无法嗅探。
- Via/WebView 的亮度、音量和顶层弹层行为受宿主及系统限制。
- Android WebView 的硬件解码器数量有限；多路高分辨率视频可能超出设备能力。

请仅在遵守站点条款及当地法律的前提下使用本项目。

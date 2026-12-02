# 鹈鹕骑行 · Pelican Ride

> 一只戴着头盔的鹈鹕，骑着单车，沿着落日海岸一直骑下去。
> A helmeted pelican rides a bicycle along a sunset coastline, forever.

## 这是什么 / What it is

一个在浏览器里实时生成的小型 3D 明信片：天空、海面、云、灯塔、棕榈树、自行车与鹈鹕全部由代码构建，没有任何模型或贴图文件。
A tiny real-time 3D postcard generated entirely in the browser — sky, ocean, clouds, lighthouse, palms, bicycle and pelican are all built from code. No models, no textures.

## 亮点 / Features

- **程序化落日海岛**：自定义天空与海面着色器，晚霞、海浪与光晕逐帧变化。
- **骑车的鹈鹕**：程序化几何体拼出身体、翅膀、橙色大嘴与头盔，围巾随风飘动。
- **解析式踩踏**：两段式骨骼 IK 让双脚始终踩在踏板圆周上，踏频随速度变化。
- **程序化音景**：海浪、风声、链条、车铃、海鸥与夜里的虫鸣全部由 Web Audio 实时合成。

- Procedural sunset island with custom sky and ocean shaders.
- A pelican built from primitives, complete with helmet, scarf and a long orange beak.
- Analytic 2-bone IK legs that stay glued to the pedals as the crank turns.
- Procedural Web Audio soundscape: waves, wind, chain clicks, bell, gulls and night crickets.

## 技术 / Tech notes

- Three.js r170（本地 vendor，无构建步骤 / vendored locally, no build step）
- 自定义 GLSL：天空渐变、海面波纹、菲涅尔与太阳高光 / custom sky + ocean shaders
- 解析式两骨骼 IK 踩踏板 / analytic 2-bone IK legs locked to the pedals
- Web Audio 实时合成（噪声缓冲 + 振荡器 + 滤波器 + LFO）/ runtime-synthesised audio
- 纯 ES Modules，无外部模型 / 贴图 / 音频资源；响应式并遵循 `prefers-reduced-motion`

## 本地运行 / Run locally

```bash
python3 -m http.server 8787 --directory site
```

然后打开 <http://localhost:8787> （需通过 HTTP 访问，ES Modules 不能直接以 `file://` 打开）
Then open <http://localhost:8787> — serve over HTTP; ES modules do not load from `file://`.

## 操作 / Controls

| 输入 / Input | 作用 / Action |
| --- | --- |
| 拖拽 · 双指拖动 / drag · two-finger drag | 环视镜头 / orbit the camera |
| 滚轮 · 捏合 / scroll · pinch | 缩放 / zoom |
| 双击 · R / double-click · R | 复位镜头 / reset camera |
| 空格 / Space | 暂停 / 继续 / pause & resume |
| 1 · 2 · 3 · 4 | 主角 / 跟随 / 环岛 / 电影镜头 / camera modes |
| S | 声音开关（默认静音）/ sound toggle (muted by default) |
| P | 保存海报图片 / save poster |
| H | 隐藏界面 / hide HUD |
| I | 关于 / about |
| 点击鹈鹕 / click the pelican | 车铃响 / ring the bell |

## 目录 / Layout

```text
site/
  index.html      HUD 与启动 / HUD & boot
  js/scene.js     Three.js 场景：几何、着色器、动画 / scene
  js/audio.js     Web Audio 音景引擎 / procedural audio engine
  css/style.css   界面样式 / interface styles
  assets/         favicon 与吉祥物 SVG / favicon & mascot
  vendor/         Three.js r170 + addons（本地）
```

## 致谢 / Credits

Built with **DeepSeek Harness + Agent Teams** · Three.js r170 · 一切皆程序化 / procedural everything.

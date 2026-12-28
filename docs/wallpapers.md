# 动态壁纸

在「外观」中切换 45 款主题。点「预览壁纸」可隐藏工作区查看全屏效果，点画面或按 Esc 返回外观面板。「静止」可暂停动画，系统减少动态效果和减少透明度设置也会暂停播放。

## 资源与运行方式

- `client/scenes/catalog.js` 保留原有主题 ID。10 款基础主题、20 款电影风景、12 款生肖玉雕和 3 款插画伙伴共用同一套壁纸与玻璃取景规则。
- 外观面板只载入 `public/scenes/samples/` 中的小图。当前主题使用单张本地背景。十二生肖在宽高比不超过 4∶5 时切换到独立竖构图，静态背景、动画、玻璃采样一起切换。
- `public/scenes/atlas/` 包含 20 张电影风景、12 张横屏和 12 张竖屏玉雕图，以及 24 份对应的深度网格。图像均在本项目中使用 OpenAI ImageGen 生成。横屏与风景使用单独的场景描述，竖屏使用对应的横屏作品作构图参考。运行时只读取本地文件。
- 电影风景使用固定机位。雨窗、水面、雪粒、蒸汽、极光、火星与花瓣等效果由 `cinema.glsl`、`atmosphere.glsl` 实时计算。景物位置保持稳定。
- 生肖使用单视角三维浮雕。每份网格以 256 × 144 个 16 位深度值保存。顶点着色器沿原相机射线重建表面，雕像和底座绕竖轴缓转，相机沿小幅弧线运动。片元着色器根据表面法线、视角和移动光源计算高光，主体遮挡远处的粒子。单个模型有 36,864 个顶点、72,930 个有效三角形。可见面来自单张参考图，视点范围有限，未建模背面和动物骨骼。
- 晨湖保留荷塘底图。三条锦鲤使用同一套立体网格，分别呈现红白、墨斑和金色花纹。`public/scenes/koi-top.png` 只提供纹理。鱼身由 32 节等长骨骼驱动，胸鳍、腹鳍和分叉尾鳍各自弯曲。转弯时鱼头先偏转，内侧胸鳍展开，躯干向弯内收成弧形，尾柄和尾鳍随后回摆。三条鱼以不同节奏交替单次拨尾、连续发力和滑行。尾波沿尾尖实际划水的方向散开。竖屏会收窄游动范围，避开右下方荷花。
- 晨湖的路线由 `koi-paths.js` 计算，`koi-swim.js` 按场景时间还原肌肉发力、滑行与尾鳍回弹。`koi-mesh.js` 构造网格，`koi.vert` 和 `koi.frag` 在小尺寸离屏缓冲中绘制鱼身，`lake.glsl` 处理水下阴影、折射和水面遮挡。后台暂停计时，恢复时沿用原有姿态。

## 维护

普通构建只需已有静态资源。更新后用 `node scripts/render-wallpapers.mjs --refresh` 重新导出电影风景、生肖和晨湖的缩略图。浏览器预览和自检均在本机执行。

只有重建深度网格时才需要 Python、torch、transformers、safetensors、Pillow 和 numpy。本次离线推理使用 [Depth Anything V2 Small 官方模型](https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf)，许可为 Apache 2.0。模型版本为 `5426e4f0f36572d16453bbda7a8389317b1bef99`，权重 SHA-256 为 `3152477ce0d8d6978d76b995120de97cb5b928701fd0f817769f59e249a16b70`。模型权重不随应用发布。

将同一模型版本的 `config.json`、`preprocessor_config.json` 和 `model.safetensors` 放在本机的同一目录，运行 `python3 scripts/build-zodiac-geometry.py /本机模型目录`。脚本读取横竖构图，输出对应的 73,728 字节小端序 `.bin` 文件。只更新纹理却未同步更新网格会导致轮廓错位。

## 复核

| 命令                                                                 | 检查范围                                                                                                       |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `node --test tests/wallpapers.test.mjs`                              | 主题资源、深度范围、网格拓扑、三鱼 20 分钟轨迹与间距、骨骼长度、入弯与回摆时差、发力与滑行、尾波方向与窗口变化 |
| `npm run check:wallpapers`                                           | Chrome 中全部主题的十轮技术检查                                                                                |
| `npm run check:wallpapers:cross`                                     | Chrome、Playwright WebKit、Playwright Firefox 各自跑十轮                                                       |
| `npm run check:wallpapers:continuity`                                | 上述三种环境中的电影主题、生肖与晨湖逐帧连续性                                                                 |
| `node scripts/check-wallpapers-safari.mjs`                           | 在 macOS 已安装的 Safari 中打开一次性本机页面，执行同一组十轮与连续性检查，无需开启远程自动化                  |
| `node scripts/summarize-wallpapers.mjs chrome webkit firefox safari` | 汇总四份已生成的同版报告                                                                                       |
| `node scripts/check-wallpaper-performance.mjs`                       | 本机代表性场景的绘制与帧间隔抽样                                                                               |
| `node scripts/check-orbit.mjs`                                       | 在已构建且使用隔离测试数据库的应用内运行主题切换、预览、暂停、设置持久化与页面回归                             |

十轮分别使用桌面、超宽屏、横向平板、正方形、竖向平板、手机、窄屏，以及十分钟、一小时和十二小时附近的场景时间。每轮每款取十帧，步长 0.42 秒。长时段检查使用指定时间采样。逐帧连续性另用 1/30 秒的步长检查。性能脚本实际等待显示刷新，包含同步读回一个像素的开销。

报告保存在 `output/wallpapers/`。技术分汇总完整帧数、亮度范围、对比度、平均与峰值帧差、极端明暗像素比例。100 分表示所有阈值通过。观感、写实程度和不同设备上的实际流畅度需要另行判断。

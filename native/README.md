# macOS 桌面版

主应用是 `/Applications/SoulStack.app`，使用独立标识 `local.soulstack.desktop`。从 `native/desktop` 编译，构建时不覆盖正在运行的网页和助手。请参阅[桌面版与顶部导航](../docs/mac-app.md)。

菜单栏与提醒共用 `DesktopLinks.swift`。仅为已知的本机工作区页面生成深链接，若未安装桌面版，继续在浏览器打开。正在运行的菜单栏助手保留未提交的输入，下次启动后使用新版。

# macOS 通知助手

在已登录图形桌面的 Mac 上运行，要求 macOS 13 或更新版本、Xcode 命令行工具和 Node.js 24。于项目根目录运行 `bash native/build.sh`。脚本生成仅供本机使用的临时签名应用 `native/build/Soul Stack.app`。通知由这个独立的助手发送。它使用 `desktop/Tools/Icon.swift` 生成桌面版共用的 `SoulStack.icns`，并在自己的清单中声明图标。源码和清单没有变化、图标存在且签名有效时跳过构建。构建不修改系统设置。

- `notificationStatus()` 仅读取授权状态。返回 `{ status, detail }`，其中 `unknown` 表示尚未选择，`granted` 表示可以投到通知中心，`denied` 表示通知或通知中心显示已关闭，`unavailable` 表示环境或助手不可用。
- `requestPermission()` 仅在尚未选择时请求系统授权。被拒后前往「系统设置 → 通知 → Soul Stack」，打开「允许通知」和「通知中心」。想看到横幅时还需开启对应提示样式。
- `notify({ id, title, body, scenario })` 立即尝试投递一条通知。每个提醒计划使用独立的、稳定的编号。修改时间后要换新编号。正文可使用空字符串。
- 可选的 `scenario` 为 `task` 或 `focus` 时，助手分别使用待办或番茄钟铃声。其他场景与缺少音频资源时沿用系统默认声。运行 `bash native/build.sh` 会用 `shared/sounds.mjs` 合成两份 WAV 文件并一起签名。铃声服从 macOS 通知与声音设置，关闭网页后依然有效。

助手通过 LaunchServices 启动，使用权限受限的临时目录传递本次请求与结果，调用结束清理临时文件。通知正文会显示在系统通知中心，锁屏预览遵循系统设置。助手只核对自己的通知编号，不读取其他应用的通知或业务数据库。

在 `UNUserNotificationCenter` 接受请求后，助手最多轮询约 4 秒。只有按编号在已投递列表找到记录时才返回 `delivered: true`。专注模式可能压制横幅，用户也可能立即清除通知。未能回读时会抛出错误，无法排除系统稍后展示的可能，避免自动重发。相同编号仍在通知中心时会直接复用，长期去重由服务器执行。关闭网页不影响助手，关机、睡眠或退出图形会话时无法保证定时投递。

## 独立检查

```sh
node --input-type=module -e "import {notificationStatus} from './server/notify.mjs'; console.log(await notificationStatus())"
node --test tests/notify.test.mjs
```

默认测试不发通知。需要亲自检查实际投递和相同编号复用时，在授权后运行下方命令，测试期间保留通知中心的「领取云朵明信片」提醒。

```sh
SOULSTACK_TEST_NOTIFY=1 node --test tests/notify.test.mjs
```

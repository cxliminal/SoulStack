# SoulStack iOS 外壳

这个目录是移动网页 App 的原生 SwiftUI 外壳。业务界面继续复用项目生成的 PWA，原生层负责连接地址、WKWebView、系统权限和浏览器内外跳转。

## 生成工程

需要安装完整版 Xcode 和 [XcodeGen](https://github.com/yonaskolb/XcodeGen)。在仓库根目录执行以下命令。

```sh
cd ios/SoulStackMobile
xcodegen generate
open SoulStackMobile.xcodeproj
```

然后在 Xcode 里选择你的 iPhone，设置签名团队并运行。第一次打开会让你填写 SoulStack 工作区地址。地址可以是 HTTPS 域名，也可以是你私有网络中的 Mac 地址。局域网地址需要带上 `?mobileToken=...`，令牌来自 `npm run mobile:serve` 输出的手机地址。

当前工作区的服务默认只监听 `127.0.0.1`，不会因为加入 iOS 外壳而自动暴露到局域网。`npm run mobile:serve` 才会显式绑定局域网地址，并为移动请求启用令牌认证和受限接口。外网使用时应部署 HTTPS、私有访问控制和反向代理，再把带令牌的地址填入外壳。

## 切换工作区

已连接时，从「更多」的所有功能菜单进入「连接设置」。首次请求使用设置的工作区地址，切换页面不会重载配对链接。地址失效时可以重新配对。外部网页仅在用户点击后由系统浏览器打开。

在 macOS 上运行 `npm run check:ios-scaffold` 可以校验工程源文件、图标、权限、Swift 语法和地址判断。完整 iOS 应用仍需用 Xcode 的 iOS SDK 编译和签名。网络配对地址应保密。仅在信任的私有网络中使用明文 HTTP。

## 验证首次打开

安装 Xcode 和 XcodeGen 之后，可以在仓库根目录运行 `npm run ios:build -- CODE_SIGNING_ALLOWED=NO` 检查 iPhone 版本能否编译。要实际安装到手机，还需使用自己的开发团队签名。

打开生成的工程，选择 SoulStackMobile 方案和一台 iPhone 模拟器，按 ⌘U。界面测试检查空地址和不完整地址时连接按钮不可用，填入完整地址后可用。测试使用保留的 `.invalid` 域名，停在点击连接之前。项目的 macOS 持续集成检查也会执行这两步。

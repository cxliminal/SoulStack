# 安全与隐私 · Security

请通过 [GitHub 私密漏洞报告](https://github.com/cxliminal/SoulStack/security/advisories/new) 发送安全问题。若入口暂时不可用，可开一个仅请求建立私密联系渠道的 Issue，公开内容不要包含漏洞细节。

请说明版本或提交号、macOS 和 Node 版本、最小复现步骤、预期权限边界及实际影响。请使用合成数据。不要附上令牌、工作区备份、对话、终端历史、录音、真实文件或未脱敏的日志。

当前维护范围为主分支和最新公开预览版。确认问题后，维护者会通过私密报告讨论修复、测试和披露时间。

### 使用边界

- 服务面向本机单用户，监听回环地址。不要用公网转发、局域网反向代理或共享主机暴露它。能访问本机服务的其他程序可能接触工作区数据。
- 备份及日志可能含敏感信息。将它们保存在私有目录，并按需使用操作系统的磁盘保护。取消或删除一条记录可能仍会在操作回执中保留历史。
- 本地资料目录、助手权限、模型 CLI、MCP 和外部通知渠道有不同的访问范围。启用前检查数据去向。原生 CLI 工具使用自己的权限设置。详情见[助手文档](docs/agent-modes.md)。
- 若泄露了令牌，请在提供方撤销或更换令牌。仅从当前分支删除文件无法清除已经复制的内容。

### English

Use [private vulnerability reporting](https://github.com/cxliminal/SoulStack/security/advisories/new) and include the affected revision, platform, impact and steps with synthetic data. If the private form is unavailable, request a private contact channel without publishing details. The current development branch and latest public preview are in scope.

Use the loopback service on a trusted, single-user Mac. Keep backups private. Review what each CLI, assistant, MCP server and notification channel is allowed to read or send. Revoke any exposed credentials at their source.

# 小刺 Moki · Windows x64

## 第一次使用

1. 下载 Windows 构建的 moki-windows-x64.zip。右键「全部解压」，把完整文件夹放在自己有写入权限的本地 NTFS 目录，如个人用户目录下的 Moki。测试包没有代码签名。请先核对来源和 SHA-256，保留系统安全设置。
2. 双击 Start.cmd，保留命令窗口。首次运行会创建 config.yaml，以后沿用。浏览器未自动打开时，在这台电脑访问 http://127.0.0.1:7788/#/today 。端口改过时看 listening 行的地址。
3. 到「设置 → AI 工具与项目」添加工作区。可以点「选择文件夹…」，也可以输入 C:\Projects\demo 一类的绝对路径。使用「独立副本」需要 Git for Windows 和已有提交的仓库根目录。「原目录」会直接修改该文件夹。
4. 在电脑上安装并登录所需的命令行工具。在工作台重新检测，确认项目后启用。打开「新建会话」，选择刚才的项目和工具。新增 PATH 后要让启动器重新读取环境，请在任务结束后重启小刺。无需安装 WSL。
5. 连接手机时，在电脑打开「设备配对」，在手机上选择这台电脑或扫码。按两端提示核对。电脑工作台只监听本机。跨设备连接走单独的配对通道。小刺不会替你修改 Windows 防火墙或开放公网访问。列表为空时检查当前网络、电脑显示开关和系统网络权限。
6. 退出前确认任务、待发、配对和审批均已结束，在命令窗口按 Ctrl+C。下次仍双击原目录的 Start.cmd。不要把已经用过的文件夹分享出去，里面有历史和配对信息。

## 排查与更新

- 地址已被占用时，先检查原工作台是否仍在运行。不要停止来源不明的进程。桌面选择器被策略禁用时直接粘贴文件夹路径。
- 如果工具无法启动，请在同一个 Windows 用户的终端检查工具版本、登录状态和 PATH。支持原生 .exe 以及指向原生程序或 Node.js 入口的标准 npm 启动器。不会将对话内容交给 cmd.exe 解释。工具入口或授权变化后，请重新检测并确认项目。
- 已有对话按原设置发现。外部窗口能否控制取决于工具提供的本机通道和身份核验。无法核验的窗口保留只读，不能用一个新进程冒充原窗口。只读查看可在 config.yaml 把 node.outside.control 设为 false，关闭发现用 node.outside.disabled。
- 首次升级建议在空闲后正常退出，备份 config.yaml、data 和原程序，再替换 bin\lifeagent.exe 和 Start.cmd。不要覆盖自己的 config.yaml 或 data。启动后在原目录的 PowerShell 执行 .\bin\lifeagent.exe hub status，核对 Hub、节点和执行器。异常时先退出，再放回备份的原程序。
- 首次配置后在本机访问 http://127.0.0.1:7788/#/today 。项目主页 https://github.com/yintamaa/moki-xiaoci ，完整指南 https://github.com/yintamaa/moki-xiaoci/blob/main/docs/guide.md 。

## 从源码构建

需要 Git、Go 1.27.2 或兼容版本、Node.js 22、pnpm 9 和 Python 3.11+。在仓库根目录运行以下命令。解压包的用户无需安装这组构建工具。

```powershell
python scripts/windows/bundle.py
Get-FileHash .\bin\moki-windows-x64.zip -Algorithm SHA256
```

程序、内嵌工作台、公开配置模板和使用说明在 bin\moki-windows-x64.zip。校验文件为 bin\moki-windows-x64.zip.sha256。

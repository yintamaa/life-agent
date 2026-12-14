# 使用 Persona 扩展

life-agent 直接读取 Persona 的 `persona-extension.json`。已有插件只要实现下表中的接口，就能保留原包和开发语言。宿主默认关闭，不扫描目录或自动安装插件。

## 先检查插件

在项目根目录运行下列命令。只有 `inspect` 可以在不启动插件的情况下查看清单。

```sh
bin/lifeagent extension inspect ../persona-extensions/extensions/larkx
```

- `declared_points` 与 `connector.capabilities` 来自清单。`supported_connector_capabilities` 是宿主与所选连接器支持的交集。多个连接器时，在目录之前加 `-connector ID`。
- `executable_available` 检查当前平台对应的包内可执行文件。源码包可能需要先构建。检查成功也不代表依赖、账号和权限已就绪。
- `requested_permissions` 是插件申请的权限。`requires_persona` 仅显示 Persona 构建号要求。life-agent 校验清单和协议版本，不模拟具体 Persona 构建版本。

**只运行已审核的本地插件。** 以下命令及启用配置会执行第三方程序。进程与 life-agent 拥有相同的系统权限，可读写文件或联网。独立数据目录、精简环境变量和空的 RPC 授权不能提供系统沙箱。不要把凭据放进配置或命令行。

对已经构建的 Go 插件包，可以检查状态和工具列表，再显式调用其中一个工具。

```sh
pkg=./extensions/feishu-sidebar
settings='{"hub_url":"https://demo.example.org"}'
bin/lifeagent extension check -settings "$settings" "$pkg"
bin/lifeagent extension tool -settings "$settings" "$pkg" feishu_sidebar_link '{"path":"/"}'
```

每条命令启动一个临时进程，退出时清理临时数据。只接受当前连接器列出的工具名和 JSON 对象参数。工具按 Persona 的只读约定调用，实际行为由插件代码决定。没有开放任意 RPC、网页执行入口或模型自动调用。

## 作为消息来源

在 `config.yaml` 顶层添加配置，替换为实际目录和连接器 ID 后重启。只适用于无需宿主提供登录凭据且能独立就绪的归档插件。

```yaml
extensions:
  - enabled: true
    dir: ./extensions/example
    connector: example
    settings: {}
```

`dir` 相对配置文件解析。每个扩展 ID 只允许启用一次，选中的连接器须同时声明 `status` 和 `archive`。宿主将非敏感设置覆盖到清单默认值上，未实现完整 JSON Schema 表单校验。进程数据保存在 `<data_dir>/extensions/<扩展 ID>/<连接器 ID>`，消息与游标沿用现有 SQLite 存储。来源按扩展和连接器 ID 区分，同一来源不要混用多个账号。

首次回填标为已读，按页入库后保存游标。收到变更事件会合并刷新，也会定时轮询。进程断开后退避重试并从游标恢复。图片按需加载。停用后历史消息仍保留，插件不再启动。

## 宿主分工和兼容范围

[Persona 进程协议](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/docs/extensions/extensions.md#L6253-L6287) 定义双向请求、响应和事件。[扩展清单](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/docs/reference.md) 把连接器、助手、会话通道和界面分开声明。宿主在握手中通过 `active` 选择实际启用的项目，通过 `granted` 传递授权。

| 接口 | life-agent 当前行为 |
| --- | --- |
| 清单 v1、进程协议 1 | 支持包内程序路径或平台映射及参数，标准输入输出每行一个 JSON 对象。依次调用 `manifest`、`initialize`、`ping`，校验身份和协议。 |
| `connectors` v2 子集 | 只激活一个连接器。支持 `connector.status`、`connector.changed`、`connector.archive.changes` 与图片 `connector.archive.media`。只接受当前连接器来源。 |
| 连接器工具 | 本地命令行支持 `connector.tools.list` 和 `connector.tools.call`。只有工具的插件可单独调用，无需配置成消息渠道。 |
| 授权和写入 | `granted` 为空，当前连接器的 `connector.secrets.load` 返回空值，拒绝其他反向调用。未接入登录、操作确认、发送或凭据存储。 |
| 其他扩展点 | 暂未启用 `assistant`、`channel`、`messaging`、`ui`，不支持远程 socket、HTTP 或自定义运行环境。 |

[原版 larkx](https://github.com/nwverse/persona-extensions/blob/acf0ea37dbc5440dc35c665d2cc6e8231a888ebb/extensions/larkx/persona-extension.json) 同时声明了 `connectors`、`assistant` 和 `channel`。消息归档、助手提示与会话指令属于不同接口。支持归档不意味着已接通飞书本人账号或 `/agent` 回复。已有的 [Messaging v1 服务适配器](feishu-personal.md) 是另一条独立接入路径。

## 复验和维护

```sh
go test ./internal/extension
scripts/test-persona-extensions.sh ../persona-extensions
```

第二条命令需要可信的上游仓库、兼容的 Go 工具链和 Python 3。在临时目录构建原版 `feishu-sidebar`，验证生成链接，再使用原版 `larkx` 的 fixture 后端与模拟凭据，验证事件、归档、重复同步和 PNG。测试不登录真实账号或发送消息。验证版本为 `persona-extensions@acf0ea37`。

宿主代码在 `internal/extension/`。Persona 的生产宿主位于其 Go `internal` 目录，SDK 的传输实现未导出。这里沿用 [SDK 的 RPC 实现](https://github.com/nwverse/persona/blob/d8de80f70715088b81db0fc5806f0978044073bb/sdk/go/ext/rpc.go) 和所需的 wire 字段，保留 MIT 许可。升级时对照源码头中的版本更新并复跑上述验证。新增能力先核对上游扩展点和授权约定，再映射到现有应用接口。

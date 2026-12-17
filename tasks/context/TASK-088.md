# TASK-088 工作台前端配置入口

用户反馈找不到前端配置项，核对配置来源与可编辑范围。

2026-12-18 完成。原先首页、侧栏、消息各有不同设置，无统一入口。桌面侧栏底部和手机导航均可点一次进入设置。保留外观快捷按钮，复用通知、分拣和渠道控件。渠道在消息页直接打开，登录与历史状态由原页面管理。未开放配置文件或凭据编辑。

从 web/src/packages/preferences 导入 readPreferences 和 PreferenceFields，依赖 React、浏览器存储与包内 CSS。宿主提供非空 pages（key、label，首项为默认），用 useState(() => readPreferences(pages)) 初始化，渲染 <PreferenceFields pages={pages} value={value} onChange={setValue} />。宿主处理路由、侧栏分页和后台轮询。显式链接优先。默认今天、8 条、30 秒。实时事件、独立会话轮询和各业务页面的请求节奏不变。

复现用 VITE_MOCK=1 启动 Vite，Chrome 1366 浅色、390 和 320 深色，同一示例首页改前无设置入口，改后点设置，选择任务、4 条、60 秒，刷新再打开站点根路径进入任务。外观和分拣弹窗可退出，接入渠道直达管理弹窗，返回设置，模拟存储写入失败显示保留原值。设置页与底栏均未横向溢出。浏览器存储按站点隔离。独立 tsc、pnpm build、node --experimental-strip-types --test --test-concurrency=1 tests/*.test.mjs 通过。独立前端连接本机服务只读验证，未改真实账户设置，未重启主服务。

## 2026-12-18 主入口与分类

用户在常用地址看不到设置。核对发现主进程内嵌的资源仍是旧版。改前的独立预览不能代表常用地址。将设置移到桌面主导航消息下方，保留手机底栏入口。参考 Persona 的 SettingsV2Shell，桌面分类搜索和右侧详情，窄屏先选分类再返回。按现有功能提供通用与外观、小刺与模型、消息与渠道和通知。模型在小刺下一次发送时生效，沿用对话页控件。

从 web/src/packages/preferences 导入 SettingsBrowser，依赖 React 与局部 CSS，传 categories（非空，每项含 id、title、hint、icon、content）、selected 和 open。宿主提供各分类内容并将所选项写入路由。示例数据 1366 浅色、390 和 320 深色，设置入口、搜索飞书、分拣与接入渠道、关闭返回、存储失败恢复原值通过。单包类型、17 项前端测试和前后端构建通过。

自动巡检完成后更新主服务，核对内嵌资源与构建结果一致。Chrome 直接在主服务三个尺寸从首页点击设置、进入通用与外观、刷新后仍可见三个选择框，计数接口正常。未写入真实配置。

## 2026-12-18 只放需要手改的配置

用户不希望堆叠重复入口。取消二级目录和搜索，移除外观、渠道、AI 分拣、通知和对话模型跳转，保留各自原操作位置。浏览器偏好折叠。原设置分类链接仍进入设置页。服务端读取正式 YAML，按白名单显示规则、本机节点、团队和小刺字段。仅本机同源访问，版本冲突拒绝写入。敏感字段、命令、路径、审批放行规则均不暴露。消息规则在写入成功后切换，新消息使用新规则，既有历史不重算。其他项按启动时的值标记待重启，网页不重启服务。保存会重新序列化 YAML，缩进和空行可能变化。多文档、编辑锚点等无法安全保留的写法拒绝保存。外部编辑器不参与进程锁，保存时避免并发改同一文件。

标准库包 pkg/configedit 由宿主提供可信路径、串行化和内容校验，使用 configedit.Replace(path, configedit.Version(original), next) 在替换前复核版本并原子改名。internal/config.Editor(path, cfg, store.SetTriage) 负责可编辑字段、校验和热更新。GET 和 POST /api/settings 传 Snapshot 与 Change。web/src/packages/preferences 导出 ConfigForm，依赖 React、局部样式，最短用法为 <ConfigForm groups={groups} load={load} save={save}/>，宿主提供分组、鉴权和异步接口。取代前版 SettingsBrowser。

对照上一轮同尺寸 Chrome，进入设置即可编辑消息规则，展开一次可改并发或团队上限。隔离 hub 临时配置，1366 浅色、390 和 320 深色验证保存、刷新、无效正则、待重启和无横向溢出。桌面双页冲突保留草稿。真实配置仅在内存试算，未写入。独立 Go 包离线 race、前端包类型检查、20 项前端测试、隔离构建、make test 和配置、接口、存储专项 race 通过。

实现由自动保存提交 7e250ba 留存。巡检完成后使用该提交构建更新主服务。Chrome 三尺寸从首页点击设置，均读到 14 项并可展开本机并发与审批，未改动时保存禁用，页面无水平溢出。

# TASK-088 工作台前端配置入口

用户反馈找不到前端配置项，核对配置来源与可编辑范围。

2026-12-18 完成。原先首页、侧栏、消息各有不同设置，无统一入口。桌面侧栏底部和手机导航均可点一次进入设置。保留外观快捷按钮，复用通知、分拣和渠道控件。渠道在消息页直接打开，登录与历史状态由原页面管理。未开放配置文件或凭据编辑。

从 web/src/packages/preferences 导入 readPreferences 和 PreferenceFields，依赖 React、浏览器存储与包内 CSS。宿主提供非空 pages（key、label，首项为默认），用 useState(() => readPreferences(pages)) 初始化，渲染 <PreferenceFields pages={pages} value={value} onChange={setValue} />。宿主处理路由、侧栏分页和后台轮询。显式链接优先。默认今天、8 条、30 秒。实时事件、独立会话轮询和各业务页面的请求节奏不变。

复现用 VITE_MOCK=1 启动 Vite，Chrome 1366 浅色、390 和 320 深色，同一示例首页改前无设置入口，改后点设置，选择任务、4 条、60 秒，刷新再打开站点根路径进入任务。外观和分拣弹窗可退出，接入渠道直达管理弹窗，返回设置，模拟存储写入失败显示保留原值。设置页与底栏均未横向溢出。浏览器存储按站点隔离。独立 tsc、pnpm build、node --experimental-strip-types --test --test-concurrency=1 tests/*.test.mjs 通过。独立前端连接本机服务只读验证，未改真实账户设置，未重启主服务。

## 2026-12-18 主入口与分类

用户在常用地址看不到设置。核对发现主进程内嵌的资源仍是旧版。改前的独立预览不能代表常用地址。将设置移到桌面主导航消息下方，保留手机底栏入口。参考 Persona 的 SettingsV2Shell，桌面分类搜索和右侧详情，窄屏先选分类再返回。按现有功能提供通用与外观、小刺与模型、消息与渠道和通知。模型在小刺下一次发送时生效，沿用对话页控件。

从 web/src/packages/preferences 导入 SettingsBrowser，依赖 React 与局部 CSS，传 categories（非空，每项含 id、title、hint、icon、content）、selected 和 open。宿主提供各分类内容并将所选项写入路由。示例数据 1366 浅色、390 和 320 深色，设置入口、搜索飞书、分拣与接入渠道、关闭返回、存储失败恢复原值通过。单包类型、17 项前端测试和前后端构建通过。

自动巡检完成后更新主服务，核对内嵌资源与构建结果一致。Chrome 直接在主服务三个尺寸从首页点击设置、进入通用与外观、刷新后仍可见三个选择框，计数接口正常。未写入真实配置。

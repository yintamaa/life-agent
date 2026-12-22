# 小刺 Moki · 工作台实测

侧栏保留了像素小刺，点击「小刺 Moki」回到今天。左侧「小刺」仍然打开助理对话。[查看深色模式](brand-dark.png)

[![今天页左上角的小刺 Moki、外观、用量和查找会话](brand-wide.png)](brand-wide.png)

## 手机上看图

手机从「更多」查看品牌和快捷入口。回复里的图片可以点开放大，按系统返回键后继续读原文。

| [更多](brand-phone.png) | [会话配图](preview-phone.png) |
| --- | --- |
| [![手机更多面板的品牌与快捷操作](brand-phone.png)](brand-phone.png) | [![手机会话里直接显示小刺配图](preview-phone.png)](preview-phone.png) |

## 在一张表里对比多张图

图中的三套旧方案只用于复现表格预览。点开任意一张，可以在同一条回复里切换。关闭后仍停留在原来的行。

[![深色模式下，原会话的三张设计图和比较文字在同一张表中](preview-table.png)](preview-table.png)

## 从会话列表打开旧回复

列表保留图片前的标题或表格前的说明。进入对比表后，手机把每张图和对应评价排在一起。右图是在第一行打开图片、翻到第二张再关闭后的画面。图中的推荐语来自旧回复，三套旧稿都未采用。

| [带图和表格的两条摘要](summary-phone.png) | [关图后回到第一行](table-phone.png) |
| --- | --- |
| [![列表里的标题、图名与表头](summary-phone.png)](summary-phone.png) | [![返回原行后，图片、风格和评价仍在一起](table-phone.png)](table-phone.png) |

## 从搜索回到消息

搜索摘要显示图片名称和前面的简短说明。打开聊天后，内嵌图片可以放大，按返回仍留在这条聊天。外部图片显示网站名，点开才访问。为保护项目文件，普通消息只显示项目路径。

| [查找图片消息](search-phone.png) | [关闭大图后](message-phone.png) |
| --- | --- |
| [![两条搜索结果均显示图片名称](search-phone.png)](search-phone.png) | [![内嵌图片、项目路径及外部链接三种情况](message-phone.png)](message-phone.png) |

截图来自连接测试工作台的 Android 15 模拟器。「从会话列表打开旧回复」使用 0.6.1 正式包，其余使用 0.6.0 正式包。图中的失败任务用于验证异常状态。项目内图片需要工作台和执行节点同时支持预览。[查看验证记录](../../../tasks/context/TASK-156.md)

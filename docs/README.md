# 弦笺文档索引

项目文档只有三类：**用户说明以公开版本为准；维护规则以当前主线为准；路线图不是已经交付的功能。** 当前下载渠道和准确版本以[官网](https://li-songbai.github.io/StringNote/download.html)为准。

| 我想找 | 从这里开始 |
| --- | --- |
| 安装、升级、写谱、练琴、分享与换机 | [使用文档（网页）](https://li-songbai.github.io/StringNote/manual.html) · [Markdown 原文](USER_GUIDE.md)、[各平台功能与版本](FEATURES.md) |
| Android 的触屏、系统权限和后台行为 | [Android 使用与验收](FUNCTIONAL-ACCEPTANCE.md#android-使用与验收) |
| 28 节乐理课、指板联动与课程维护 | [乐理课程](THEORY_CURRICULUM.md) |
| 源码分层、平台差异和构建 | [工程规范](ENGINEERING-STANDARDS.md)、[协作约定](../AGENTS.md) |
| Core 设计与契约约束 | [核心设计与变更指南](CORE-DESIGN.md) |
| 设计与功能回归 | [界面交互准则](ENGINEERING-STANDARDS.md#35-谱面布局与乐手交互准则)、[跨端及局域网功能验收](FUNCTIONAL-ACCEPTANCE.md) |
| 正式发包、应用更新与镜像同步 | [发布手册](RELEASING.md) |
| 官网内容、体验验收及曲谱资源 | [官网维护](WEBSITE.md)、[官网验收](WEBSITE.md#官网验收清单)、[曲谱资源维护](WEBSITE.md#曲谱资源维护) |
| 后续计划 | [C1–C9 产品待办](ROADMAP.md#产品待办) · [性能与可靠性](ROADMAP.md#性能与可靠性) · [多端与跨设备](ROADMAP.md#多端与跨设备) · [验收规则](ROADMAP.md#每批如何验收) |

2026-12-22 的写谱与练琴走查、模块拆分报告及原体验路线图见[整理前的文档快照](https://github.com/li-songbai/StringNote/tree/cc01c03904aa502a251f814daf2aaf2f3946ba93/docs)。已勾选的体验项目不再列作待办。

## 如何判断一条说明是否仍有效

- 用户文档写菜单看到的名字，并核对对应发行标签。主线有某段代码，不表示 Windows、Android 和 macOS 的已公开包都包含它。
- 测试记录注明版本/提交、机型、日期与证据层级。源码、自动化、浏览器模拟、签名包、原生设备和双机网络结果不能互相替代。
- 一次性交付清单和旧版审计已从当前树移出。未完成或可重复的验收项收进现行验收文档；原始观察、设计取舍和实测记录仍可从[清理前的主线快照](https://github.com/li-songbai/StringNote/tree/a11f4e00632c3d969f1e21e53ddbb277b982fd32/docs)找回。1.x/WPF 源码与文档仍在 [dotnet 分支](https://github.com/li-songbai/StringNote/tree/dotnet)。
- 网页、图片、更新清单、示例或测试夹具即使在 `docs/` 下，也不是可按文档过期清理的文字材料。旧网页锚点仍要保留。

# 官网页面的曲谱资源维护

管理入口：[管理官网曲谱资源](https://github.com/li-songbai/StringNote/actions/workflows/manage-score-resources.yml)。

- 登录仓库所有者的 GitHub 账号 `li-songbai`，选择 **Run workflow**，保持分支 `main`。公开仓库的工作流链接可能被别人看到，但只有所有者账号能执行写入。
- **新增**：操作选 `upsert`，填一个固定 ID（如 `my-first-score`）、曲名，可选描述。在弦笺分享面板选纯文本，复制可见的 `XIANPU://gz/` 口令（不要粘贴两行隐形消息；官网会自行转换供用户复制），分别填入弹唱、指弹或电吉他项目。已经确认可公开的整合包可上传到本仓库的独立 GitHub Release（不要标成 Latest），文件名使用英文字母、数字、短横线并以 `.xianpu.zip` 结尾，再把下载直链贴到表单。
- **修改**：使用同一个 ID。口令或 ZIP 留空保留已有项，填单个 `-` 移除这一项。至少保留一项。**下架**：选 `remove` 并填曲目 ID。下架只从当前页面移除入口，不会清理 Git 历史、Release 资产或他人已下载的内容。
- 每次运行只写入独立分支 `score-resources-data` 的 `catalog.json`。不推 main、不重新部署网页、不更新应用安装包。成功后刷新官网资源页，GitHub 缓存可能延迟几分钟。
- 口令、ZIP、表单输入和内容分支都是按公开内容设计。不要在这里填密码、私密曲谱或无权分发的伴奏。网络读不到独立清单时，官网会回退到随站点发布的初始样谱。

本地验证：`node --test docs/scripts/manage-resources.test.mjs`。

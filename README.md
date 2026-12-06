# pi-session-record

pi-session-record 为 Pi 保存可检索的历史轨迹（trace）与显式笔记（note）。扩展不会向系统提示词注入历史，也不会调用模型生成笔记。

## 安装

请先在 `~/.pi/agent/session-record/config.json` 配置身份分区，再从本目录试载扩展。未匹配目录归入共同的 `default` 分区；不要在未配置的情况下混用多个身份。

```json
{
  "realms": {
    "school": "/home/you/Programs/school",
    "personal": "/home/you/Programs/personal"
  }
}
```

前缀必须是绝对路径。每个分区可配置一个路径或路径数组；最长匹配优先。配置变更不会迁移既有记录。安装需要支持 `node:sqlite` 的 Node.js 和支持结构化工具输出的 Pi。

```sh
pi -e ./src/extension.ts
# 验证后可选：持久安装本地包
pi install "$PWD"
```

## 使用

- `record_search` 默认检索活跃笔记和本项目轨迹。指定 `scope: "workspace"` 可检索同一分区中的其他项目轨迹。
- `record_read` 可按笔记 ID 展开正文（单次默认 8 000 字符，用 `offset` 续读），或按会话 ID 和条目 ID 读取有限窗口。窗口以目标条目开头，返回分页的正文与工具证据；其余条目只给 240 字符预览，需用其 `entryId` 重新读取才能展开。继续读取目标条目时，用返回的 `textNextOffset`、`nestedCallsNextOffset` 或 `toolCallsNextOffset`。
- `record_save` 显式保存结论、踩坑记录、配方或交接事项。传入 `files` 可锚定源码，传入 `request` 可安全重试。
- `record_update` 可结单、归档、重开、扩大可见范围或清除记录。清除须经交互确认。
- `/record` 打开交互菜单。可用子命令为 `search`、`pickup`、`save`、`edit`、`sync`、`stats` 和 `rebuild`。

笔记和索引均以明文保存在 `~/.pi/agent/session-record/`，不应提交或同步到未加密的存储。全局笔记不得携带本地文件锚点或分区内取代链接；设置为全局前，请检查正文和标签是否含身份敏感信息。清除轨迹索引不会改写 Pi 的源会话。

直接编辑 `notes/rec_<8hex>.md` 时，请保留文件头元数据。`/record sync` 可立即重索引外部编辑并导入新增会话字节；`/record rebuild` 可重新生成派生索引。

全文搜索先限定候选数量，再按可见性和筛选条件排序。找不到较早的条目时，请增加更具体的关键词，或者用已知 ID 直接读取。

运行 `npm test` 可检查存储行为，无需模型凭据。完整契约见 [设计概览](docs/design/zh-CN/01-overview.md)。

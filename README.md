# Zotero Quick Import

从命令行把网页、论文元数据及本地 PDF 批量整理到 Zotero 指定文件夹，适合连接文献检索工具与自动化 Agent。

## 导入效果

在 Zotero 中按指定的多级文件夹自动归档条目，可直接查看文献元数据和 PDF 附件。

![Quick Import 批量导入后的 Zotero 文库](docs/images/imported-library.png)

*截图展示插件在隔离文库中实际导入的五条合成示例。*

## 工作流程

```mermaid
flowchart LR
    A["网页 URL / JSON 清单"] --> B["本地 CLI"]
    B --> C["JSON 文件队列"]
    C --> D["Zotero 插件"]
    D --> E{"DOI / URL / 标题匹配"}
    E --> F["复用或创建条目"]
    F --> G["加入指定文件夹及 PDF"]
    G --> H["逐条返回导入结果"]
```

## 快速开始

1. 从 [Releases](https://github.com/K-An23/zotero-quick-import/releases) 下载 XPI，在 Zotero 10 的「工具 → 插件」中从文件安装。
2. 安装 Node.js 18 或更高版本，下载仓库中的 `zotero-import.cjs`。
3. 在 Zotero 设置中查看自己的数据目录，保持 Zotero 打开。

```powershell
node .\zotero-import.cjs --data-dir "<Zotero 数据目录>" --collection "研究/待读" --title "示例网页" "https://example.com/"
node .\zotero-import.cjs --data-dir "<Zotero 数据目录>" --collection "研究/待读" --manifest .\examples\batch.json
```

`--data-dir` 可用环境变量 `ZOTERO_IMPORT_DATA_DIR` 替代。未指定标题的 URL 会尝试联网读取网页标题。清单可以为每个条目单独指定 `collection`、`creators`、`DOI` 等字段。已有条目可传 Zotero 的 `key` 添加集合或本地 PDF，PDF 相对路径以清单所在目录为准。

每批支持 1—1000 条数据。按 DOI、URL 与相容且无歧义的标题查重。批次返回每条记录的条目键、是否新建及附件键，出错的条目包含错误说明。超时后任务可能继续运行，CLI 会给出回执路径。

## 项目结构

| 文件 | 职责 |
| --- | --- |
| `bootstrap.js` | Zotero 文件队列消费、查重、归档和附件导入 |
| `manifest.json` | 插件元数据 |
| `zotero-import.cjs` | CLI 请求与回执 |
| `examples/` | 合成批量导入示例 |

插件只处理当前 Zotero 个人文库，队列位于用户自己的数据目录。请勿共享含真实条目键、附件路径和私人文献的任务文件。

## 从源码构建

```powershell
Compress-Archive -LiteralPath manifest.json,bootstrap.js,LICENSE -DestinationPath quick-import.zip -Force
Copy-Item quick-import.zip quick-import.xpi -Force
node .\zotero-import.cjs --help
```

## 许可证

[PolyForm Noncommercial License 1.0.0](LICENSE)。

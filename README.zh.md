# dsh-token-squeeze

面向 [DeepSeek Harness](https://github.com/deepseek-ai) 的工具结果压缩插件：**先无损、后有序丢信息**。

模型即将读到的每一条工具结果都会过一次流水线：

| 步骤 | 做什么 | 是否丢内容 |
| --- | --- | --- |
| **denoise** | 去除终端 ANSI/OSC 转义、连续空行折叠、把长串相同行折成 `[… previous line repeated N more times]` | 不丢 |
| **reshape** | JSONL → 紧凑记录表，带大量缩进的 JSON → 压缩成一行，对齐的控制台表格 → 头/尾 + 省略行数 | 丢，但有界 |
| **budget** | 单条结果超过 `budgetChars` 时保留头尾，中间写 `N lines / M chars omitted` 标记 | 丢，但有界 |
| **dedupe** | 同一会话里同工具、同参数、逐字节相同的结果，折叠成指向早先那次调用的一行提示 | 按设计丢 |

任何要被丢掉的原文都会**先落盘**（spill），压缩后的提示行里带着绝对路径，模型或你随时可以读回原文。

两条不变量贯穿所有调用：

1. **绝不更差**：只有新文本严格更短时才替换；有损步骤自身必须省下至少 `minSavingChars` 才允许生效。
2. **不碰程序值**：钩子只改写模型可见的 `content`，绝不改写工具调用的 `value`，所以 PTC 程序拿到的数据始终精确。

## 安装

从 GitHub 装（先 clone，再把目录交给 `dsh`）：

```bash
git clone https://github.com/MuTao106/dsh-token-squeeze.git
dsh plugin add ./dsh-token-squeeze
```

本地既有目录时（推荐）：

```bash
dsh plugin add E:\path\to\dsh-token-squeeze
```

或让 agent 调用 `plugin_manager` 的 `install_bundle`，目标填包目录的绝对路径。包的 `cordis.patch.yml` 会插入一行插件并带上默认配置；之后任何 profile patch 层都可以用 `id: token-squeeze` 覆盖单个键。

手动安装：把包放进 profile 的 `packages/` 目录，在 profile `package.json` 的依赖里写 `"dsh-token-squeeze": "link:packages/dsh-token-squeeze"` 后重装 profile。不要手改 `cordis.patch.yml`，用 patch 层覆盖。

## 配置

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `denoise` | `true` | 转义、空行、重复行 |
| `reshape` | `true` | JSON / JSONL / 对齐表格压缩 |
| `budget` | `true` | 是否应用字符上限 |
| `budgetChars` | `16000` | 单条结果上限，`0` 表示不限制 |
| `errorBudgetChars` | `12000` | 失败结果的下限，保证报错读得全 |
| `minSavingChars` | `800` | 有损步骤的生效门槛 |
| `minChars` | `200` | 短于此长度的结果不动 |
| `skipTools` | `["write","edit"]` | 这些工具的结果永不改写 |
| `dedupe` | `true` | 跨调用去重 |
| `dedupeTtlMs` | `600000` | 指纹存活时间 |
| `dedupeMinChars` | `400` | 只去重长于此的结果 |
| `spill` | `true` | 丢内容前先落盘原文 |
| `spillDir` | `""` | 空表示 `~/.dsh/token-squeeze/spill` |
| `spillMaxBytes` | `4000000` | 超过此大小的原文不落盘 |
| `notice` | `true` | 是否加一行节省提示 |
| `verbose` | `false` | 每次改写都写插件日志 |

偏保守的配置（代码类工作）：

```yaml
- id: token-squeeze
  config:
    budgetChars: 24000
    minSavingChars: 2000
    skipTools: ["write", "edit", "read"]
```

`read` 的结果本身就有文件兜底，跳过它能保证源码逐行精确地留在模型眼前。

## 与内置插件的关系

`dsh-token-squeeze` 刻意只做内置插件没做的事：

- `@deepseek-ai/dsh-spill-policy`：会在超大结果时落盘并截断，但不去噪、不重排、不去重。
- `@deepseek-ai/dsh-compaction-tool-result-pruner`：在 `Session` 层做更晚的剪枝。两者可以共存，剪枝器此时看到的已经是压缩后的文本。
- `dsh-plugin-save-token`（第三方）：在空行/重复行折叠和跨轮去重上与本插件重叠。同时启用会对同一条结果改写两次、提示行翻倍 —— 二者只留一个。

## 成本

不调模型、不联网、不起定时器。整个流程是纯字符串运算；只有在有损改写真正生效时才多一次
`writeFile` 保存原文。提示里的 token 估算把中日韩字符按 1 个 token 计，其余按 4 字符 1 token。

## 开发

```bash
node --test          # 压缩器单元测试，不需要 DSH 运行时
```

`lib/compress.js` 零依赖，可单独使用：

```js
import { squeezeText } from 'dsh-token-squeeze/compress'

const { text, steps, before, after, lossy } = squeezeText(raw, { budgetChars: 8000 })
```

# 发布到 DSH 插件市场

DSH 本体没有"上传插件"的页面。插件市场是**索引 + 静态站**：索引由
[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 维护，
CI 从 `data/plugins/*.yml` 生成 README 和
[plugins.json](https://awesome-dsh-plugin.com/plugins.json)，`dsh-market`
再读这个索引。所以"发布"= **把代码放到一个公开 GitHub 仓库 + 往那个仓库提一个 YAML 文件**。

## 0. 三条硬性门槛（自动检查，不过就没有人看）

1. `package.json` 里必须声明 `dsh.bundle`（本包已声明：`dsh.bundle.patch`）。只声明
   `dsh.client` 的提交会被直接拒。
2. 仓库要有 `dsh-plugin` 这个 GitHub topic。
3. 仓库至少存在 **1 天**才能提交（今天建的仓库明天再提；没有提交数要求）。

## 1. 建仓库并推送

在 GitHub 上新建一个空仓库，名字用 `dsh-token-squeeze`，不要初始化 README
（本地已经有提交历史）：

```powershell
cd E:\建模思路\dsh-token-squeeze
git remote add origin https://github.com/MuTao106/dsh-token-squeeze.git
git push -u origin main
```

推送后在仓库页面 → About → Topics 里加 `dsh-plugin`。

## 2. 提市场条目

Fork `awesome-dsh-plugin/awesome-dsh-plugin`，然后在 fork 里新增**一个文件**：

`data/plugins/MuTao106__dsh-token-squeeze.yml`

```yaml
url: https://github.com/MuTao106/dsh-token-squeeze
name: MuTao106/dsh-token-squeeze
category: tools
description:
  en: Squeezes every tool result before the model reads it, stripping terminal noise, folding JSON and console tables into compact records, capping oversized output with an on-disk spill and collapsing repeated results.
  zh: 在模型读到之前压缩每条工具结果：去除终端噪声、把 JSON 与控制台表格折成紧凑记录、超大输出按上限截断并把原文落盘、重复结果折叠成一行指针。
```

同一份内容也在 [marketplace/data-plugins-entry.yml](marketplace/data-plugins-entry.yml)。

规则要点：

- 文件名必须与 `url` 推出的 slug 一致（`MuTao106__repo.yml`）。
- `category` 只能取这些值之一：`agi ui usage theme model identity session memory tools wsl browser vision voice docs skill workflow git notify dev security remote market fun`。
- `description.en` 必填、单行、以句号结尾；`description.zh` 可以不写，维护者会补。
- 描述里出现 `: `（冒号+空格）时整行要加引号。
- 不要在 YAML 里写注释，注释会变成条目数据。

本地自查（可选，跑的就是 CI 那套校验）：

```powershell
npm ci
node scripts/generate-readme.mjs
```

> 本条目的 YAML 已经在本地用这套校验跑过：`README.md: regenerated (13446 entries)`、
> `README.zh.md: regenerated (13446 entries)`、exit 0。格式这一关是绿的，
> 剩下的门槛只有"仓库公开"和"建仓满 1 天"。

## 3. 发到 npm（可选，但强烈建议）

市场索引对 npm 上有的插件会显示版本号，`dsh plugin add dsh-token-squeeze` 也才能直接装：

```powershell
npm publish --access public
```

发布前确认包内容只有 `lib/`、`cordis.patch.yml`、README、LICENSE（`files` 字段已限定）：

```powershell
npm pack --dry-run
```

## 4. 装到自己的 profile

```powershell
dsh plugin add E:\建模思路\dsh-token-squeeze
```

或用 agent 的 `plugin_manager`：

```json
{ "action": "install_bundle", "target": "E:\\建模思路\\dsh-token-squeeze" }
```

> 本机已经这样装过了，profile 依赖里是 `"dsh-token-squeeze": "link:E:/建模思路/dsh-token-squeeze"`。
> 该插件的唯一 peer 依赖 `@deepseek-ai/schemastery` 在 profile 的 `node_modules` 里；
> 用 `link:` 从外部目录装时 Node 不会往 profile 找，所以包里放了一个
> `node_modules/@deepseek-ai/schemastery` → profile 的 junction 供本地开发用（不进 git、不进 npm 包）。
> 从 npm 正常安装时 pnpm 会自动解析这个 peer，无需该 junction。

## 5. 与 dsh-plugin-save-token 的关系

本 profile 里原本同时装着 `dsh-plugin-save-token` 2.4.1，两者都做空行/重复行折叠和跨轮去重，
同一条结果会被改写两次、提示行翻倍。**已按你的选择停用 save-token**（patch 行 `id: save-token`
+ `disabled: true`，热生效，无需重启）；想换回去就把它重新启用、再停用本插件。

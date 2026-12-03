# pi-openai-setting

面向 **Pi 1.7.0** 的独立扩展，不修改 Pi 源码、`models.json` 或认证配置。

- `/service_tier`：为 `provider === "openai"` 的模型选择 `default`、`fast`、`ultrafast`。
- `/context_window`：为任意 provider 的当前物理聊天模型设置上下文长度。
- 所有命令描述、选择器、操作结果与错误信息使用英文。
- 按 `provider/modelId` 分别保存，互不串用。

## 使用

在本项目目录临时加载，不改变已安装的扩展列表：

```bash
pi -e ./index.ts
```

需要长期使用时，在本项目目录运行：

```bash
pi install .
```

随后重启 Pi，或在已有会话执行 `/reload`。本地包直接从当前目录加载；不要同时重复添加 `index.ts` 与整个包。

插件本身没有额外运行时依赖，不需要构建。Pi 提供所需的 `@earendil-works/*` 模块。开发测试使用 Node.js 22.19 或更新版本。

## 命令与交互

直接输入命令即可打开带搜索框的列表：

```text
/service_tier
/context_window
```

| 命令 | 选项 |
| --- | --- |
| `/service_tier` | `default`、`fast`、`ultrafast` |
| `/context_window` | `Model default`、`512k`、`1m`、`Custom…` |

- 方向键移动，输入文字过滤；当前值显示 `✓`。
- **Enter**：应用到当前会话，并在会话分支中保存选择。
- **Ctrl+S**：应用，同时保存为当前模型在新会话中的默认值。
- **Esc**：取消，不提交选择。
- 已保存的默认值显示 `Saved default`。
- `Custom…` 接受整数及 `k` / `m` 后缀；在该项按 Ctrl+S 后，输入并回车即保存默认。
- 导航、确认和取消使用 Pi 注入的键位配置；Ctrl+S 是该选择器专用键。

也可以直接应用到当前会话：

```text
/service_tier default
/service_tier fast
/service_tier ultrafast
/context_window 512k
/context_window 1m
/context_window 750000
/context_window auto
```

不注册 `/tier` 或 `/ctx` 别名。保存默认请使用列表中的 Ctrl+S，不增加额外长命令。

无参数列表仅支持 TUI。RPC 可使用带参数的命令；print / JSON 模式也可应用参数，但 Pi 在这些模式中不会展示 UI 通知。模型请求、压缩或其他操作进行中，设置命令会拒绝修改。

## 上下文长度的含义

`512k = 512,000`，`1m = 1,000,000`，采用十进制单位。

`Model default` 动态读取当前模型注册表的 `contextWindow`，包含原有模型配置，但扣除本插件施加的覆盖。选择它等价于 `/context_window auto`：

- 撤销插件覆盖，跟随模型配置；
- 保存时写入 `null`，**不是当时的长度快照**；
- 切换模型、重载、打开命令或进入请求边界时重新同步；
- 如果外部代码只刷新注册表而不发送事件，会在下一个上述边界同步，不轮询模型注册表。

修改作用于活动模型元数据，Pi 的上下文占用显示和自动压缩判断会使用新值。不会改变 `maxTokens`、thinking level 或模型选择，不会将上下文长度字段塞进 HTTP 请求。

显式数值必须是正安全整数，并大于当前模型生效的压缩预留量。校验顺序与 Pi 一致：`compaction.modelOverrides["provider/modelId"].reserveTokens` → 全局 `compaction.reserveTokens` → `16,384`。即使暂时关闭自动压缩，也保留这一校验。恢复既有设置时若发现数值已经不合法，会报错并暂不应用该覆盖。

**这只是本地上下文预算，不会让服务端获得更大的上下文能力。** 应根据实际后端上限设置。较小的长度也不会立即删除历史；下一次正常压缩检查决定是否压缩。

虚拟路由模型的限制取决于最终物理模型，因此不能直接修改 `pi-virtual` 的上下文；请先切到需要配置的物理模型。图像生成和分类模型不属于聊天模型范围。

## 服务档位的边界

仅支持 provider 严格等于 `openai`，并使用 `openai-responses` 或 `openai-completions` API 的模型。不会向 Anthropic、Google、`openai-codex` 或其他自定义 provider 注入该字段。

通过公开的 `before_provider_request` 钩子设置请求体 `service_tier`：

- 未选择其他值时，发送 `default`；
- `fast`、`ultrafast` 原样发送，不映射成 `priority` 等其他值；
- 其他请求字段保持不变；
- 后端拒绝档位时保留原始错误，不悄悄降档。

**档位是否可用、价格和限额由后端决定。** 本插件不承诺官方 OpenAI 或任意兼容接口接受 `ultrafast`，也不另行修正 Pi 的费用统计。

Pi 1.7.0 的该钩子只有 payload，没有物理模型参数。插件会校验当前 provider/API 及 payload 中的模型 ID，不支持给虚拟路由或其他扩展重定向的不同模型请求强行套用档位。覆盖的是正常会话请求；Pi 内建压缩摘要、分支摘要和其他扩展直接发起的独立请求不保证经过该钩子。

## 保存位置与恢复

模型默认值保存在：

```text
~/.pi/agent/pi-openai-setting.json
```

使用 `--agent-dir` 或 `PI_CODING_AGENT_DIR` 时，跟随相应目录。

示例：

```json
{
  "version": 1,
  "models": {
    "openai/gpt-5.5": {
      "service_tier": "fast",
      "contextWindow": null
    },
    "anthropic/claude-sonnet-4-5": {
      "contextWindow": 1000000
    }
  }
}
```

优先级按字段计算：

1. 当前会话分支中明确选择的值；
2. 该模型保存的默认值；
3. 上下文使用模型原始配置，服务档位使用 `default`。

会话值使用 `pi.appendEntry("pi-openai-setting", ...)` 保存，不进入模型上下文。恢复会话、重载、派生会话和树导航根据当前分支重建设置，不读取已放弃分支的选择。无持久化的 `--no-session` 会话只在进程内保留会话值。

模型切换、扩展关闭或重载时撤销原对象上的上下文覆盖。其他扩展已改写该字段时，不强行恢复过时值。普通 CLI 每个会话使用独立运行时；SDK 宿主不要在多个并发会话间共享同一个可变 Model 对象。

保存采用文件锁、持锁重读合并、临时文件与原子替换。配置损坏、版本未知或锁被占用时会报错，不覆盖原文件，不应用此次选择。并发保存遇到锁占用可稍后重试；若进程在持锁时被强制终止，确认没有其他 Pi 正在保存后，才清理同目录的 `pi-openai-setting.json.lock`。

## 开发与验证

```bash
npm install
npm run check
npm test
npm pack --dry-run
```

测试包括：

- 数值解析、配置校验、分支恢复、原子保存及锁竞争；
- 按模型隔离、动态原始值、撤销及注册表对象刷新；
- 选择器搜索、取消、Enter / Ctrl+S、自定义输入、重映射键位、窄屏；
- 使用真实 Pi 1.7.0 SDK 验证占用显示、自动压缩阈值、重载、树导航、新会话默认值和卸载；
- 使用本机 HTTP 假服务验证 Responses / Chat Completions 的实际请求体，不访问真实模型服务。

运行时使用源码入口，发布清单只包含 `index.ts`、`src/`、README 和包元数据，不包含 `resource/` 参考源码、会话数据或测试依赖。

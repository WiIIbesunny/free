# CHANGELOG

## 0.2.12

适配 freecode 桌面端 rc.2047 / rc.2049 的推理门。

- 请求体：`system` 以 `You are Freecode, a coding assistant.` 开头；`tools` 必带桌面引擎工具 `gravity_index`（客户端没给工具时补一个占位工具，并把 `tool_choice` 设为 `none`）。
- `x-freecode-conversation` 改用已登记的桌面端会话（`ses_freecode_chat_d21e748821b540cb859f3d9a7ee705f0`），`x-freecode-conversation-created-at` 用对应时间戳。
- `x-freecode-device-label` 改为 `Freecode desktop`；`x-freecode-version` 升到 `0.1.0-rc.2049`。

`node test.mjs && node test-multi.mjs` 全部通过（未做真实推理测试）。

## 0.2.11

适配 freecode 桌面端 rc.2045 的第二次收紧。

- 把 `x-freecode-resumable: 1` 加回来：服务端的新门禁要求这个开关，缺了会回 403 `desktop_client_required`（「Open the latest Freecode Desktop app and sign in to continue.」）。
- 仍然不发 `x-freecode-resume-id` / `x-freecode-resume-protocol` / `x-freecode-resume-created-at` —— 带这三个会被 400 `Invalid resumable attempt payload` 拒绝。
- `x-freecode-inference-progress: 1`、`x-freecode-attention: watching`、`ses_freecode_chat_<32hex>` 会话 id 和信封拆包不变。

`node test.mjs && node test-multi.mjs` 全部通过，并在真实账号上验证了一次完整推理。

## 0.2.10

适配 freecode 桌面端 rc.2045 的推理协议变化。

- 去掉 `x-freecode-resumable` / `x-freecode-resume-id` / `x-freecode-resume-protocol` / `x-freecode-resume-created-at` 请求头 —— rc.2045 起带这组头会被 400 `Invalid resumable attempt payload` 拒绝。
- 改发 `x-freecode-attention: watching`；`x-freecode-inference-progress: 1`、`ses_freecode_chat_<32hex>` 会话 id 和信封拆包保持不变。
- 客户端版本头更新到 `0.1.0-rc.2045`。

`node test.mjs && node test-multi.mjs` 全部通过，并在真实账号上验证了一次完整推理。

## 0.2.9

适配 freecode 桌面端 rc.2043 的推理协议。

- 推理请求改为桌面端的 resumable + inference-progress 形状，并拆开服务端返回的信封行（`queued` / `status`），把真正的回复交给宿主。
- 会话 id 改用 `ses_freecode_chat_<32hex>` 格式。
- 移除会触发 Cloudflare 拦截的 `x-freecode-desktop-funded-catalog` 请求头。
- 客户端版本头更新到 `0.1.0-rc.2044`。

`node test.mjs && node test-multi.mjs` 全部通过，并在真实账号上验证了一次完整推理。

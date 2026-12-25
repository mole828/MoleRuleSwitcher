# MoleRuleSwitcher

一个自用分流规则项目，面向 `sub-store / Mihomo Party Override` 的 YAML 覆写配置。

## 规则来源

规则由 [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)（Mihomo 官方维护，自动同步 `v2fly/domain-list-community`）、历史沿用的 [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script) 与仓库内的自定义列表共同构成。

> **迁移说明**：`blackmatrix7/ios_rule_script` 的更新已明显放缓，部分服务的新增域名开始出现覆盖不全的情况。后续计划将目前仍沿用 `blackmatrix7/ios_rule_script` 的其余规则集（`Apple`、`AppleTV`、`Microsoft`、`Copilot`、`GitHub`、`Jetbrains`、`Pixiv`、`MEGA`、`Game`、`SteamCN`、`Majsoul`、`Proxy`、`ProxyDomain`、`ChinaClassical`、`ChinaMaxIp`、`Direct`、`Lan`）逐步迁移至 `MetaCubeX/meta-rules-dat`。

目前已迁至 `MetaCubeX/meta-rules-dat` 的规则集：
- AI 服务：`Gemini & AGY`（`geosite/google-gemini.yaml`，另补充 `cloudcode-pa`、`jetski-webchannel.googleapis.com`、`aiplatform` 以及 Google OAuth/账号核心域名 `oauth2.googleapis.com`、`www.googleapis.com`、`openidconnect.googleapis.com`、`accounts.google.com`）、`Claude`（`geosite/anthropic.yaml`）、`OpenAI`（`geosite/openai.yaml`）、`xAI / Grok` 与 `Cursor`（合并进入 `Grok` 组）
- Google 全系：`Google`（`geosite/google.yaml`、`geosite/googlefcm.yaml`、`geosite/youtube.yaml`，覆盖 Google 搜索、Play、下载与 YouTube；OAuth/账号核心域名已前置归入 `Gemini & AGY` 走 `AGY Fallback`）
- 其他：`X`（域名 + 独立 IP 规则）、`Meta Quest`（`oculus`、`facebook`）

由于规则遵循“先匹配先命中”，所以顺序非常重要。

`xAI / Grok` 与 `Cursor` 的域名规则排在 `X / Twitter` 之前。`twitter.yaml` 含 `+.x.com`，放在前面会先命中 `grok.x.com`。`Grok` 默认 `高分美国节点`，`X` 默认香港节点。X 的 IP 规则单独放在域名规则之后，并使用 `no-resolve`，避免仅有域名的连接被 IP 规则提前触发 DNS 后误判。

规则集保留为可读的 YAML，没有使用 Mihomo 专用的二进制 MRS 格式。整份覆写配置仍然只面向 Mihomo；Shadowrocket 需要使用其自身支持的文本规则配置，不能直接加载该 YAML 覆写。

## 文件说明

- `MoleRuleOverride.yaml`: 新版 `sub-store / Mihomo Party` 风格覆写配置，结构参考 `override-hub`，并已合并基础 Clash 配置
- `GeneralClashConfig.yml`: 历史基础配置来源，关键设置已迁入 `MoleRuleOverride.yaml`
- `scripts/sub-store-ip-trust.js`: 探测美国节点 IPv4 出口，评分严格大于 70 时添加 `[high_score_node]`；提供 `geminiKey`（参数 `#geminiKey=...` 或环境变量 `GEMINI_API_KEY`）时，同时检测美国节点的 Gemini API 地区可用性与 Google Search 非送港状态（拦截 `google.com.hk` / `hkredirect` 跳转）并为通过节点添加 `[gemini_ok]`，保留全部节点。默认跳过 `[cheap_node]` / `[premium_node]`，出口软过期 24 小时、Gemini/送港检测默认软过期 12 小时、评分软过期 48 小时、有效缓存保留 7 天，失败缓存 2 小时；支持 `#cacheOnly=1` 只读缓存打标、不阻塞客户端刷新。
- `scripts/warmup-ip-trust.py`: 零依赖 Python 3 后台预热脚本，配合 `#cacheOnly=1` 使用；定时读取 Sub-Store 组合订阅并通过 `POST /api/preview/collection` 临时以 `cacheOnly=0` 执行探测并写入缓存，不修改已保存订阅配置。
- `scripts/sync-local-subs.py`: 零依赖 Python 3 脚本，用于在非云厂商出口或手动解锁更新窗口后拉取上游订阅、校验有效节点并推送更新到 Sub-Store 的 `local` 订阅（适用于屏蔽机房 IP 或需要手动开启更新开关的上游）。

## 使用

来源订阅可添加 `premium_node`（贵重流量）或 `cheap_node`（经济流量）标签。`scripts/sub-store-rename.js` 将其写入节点名称，多个标签使用独立方括号，`[cheap_node]` 保持末尾。日常自动测速组（含 `高分美国节点`、`AGY 美国`）排除 `[premium_node]`、`[cheap_node]` 及信息提示节点；`经济节点` 仅匹配 `[cheap_node]`；具体哪些订阅打什么标签仅在 Sub-Store 中维护。

`高分美国节点` 由 YAML 按 `[high_score_node]` 匹配，`AGY 美国` 要求同时匹配 `[high_score_node]` 与 `[gemini_ok]`（同时通过 Gemini API 与 Google Search 非送港检测），由 `AGY Fallback` 按 `美国自建 -> AGY 美国 -> 日本节点` 顺序自动故障转移，作为独立 `Gemini & AGY` 组的默认选项（规则排在 `Google` 之前，覆盖 Gemini、Antigravity、`cloudcode-pa` 及 `oauth2.googleapis.com` / `www.googleapis.com` / `openidconnect.googleapis.com` / `accounts.google.com` 等 Google OAuth 核心域名，避免令牌刷新与业务出口割裂导致掉登录）。为缩短故障切换窗口并减少美国机场节点抖动，`AGY Fallback` 配置为 `interval: 30`、`timeout: 3000`、`max-failed-times: 1`、`lazy: false`，`AGY 美国` 配置为 `interval: 60`、`timeout: 3000`、`max-failed-times: 1`、`tolerance: 150`、`lazy: false`（`高分美国节点`、`美国节点`、`日本节点` 亦同步收紧超时并提高 `tolerance`）；`Google` 组覆盖其余 Google 服务与 YouTube（已迁至 MetaCubeX `google`、`googlefcm`、`youtube`），默认走 `AGY 美国`，备选为美国相关组与 `日本节点`，彻底剔除香港节点与 `自动选择`，避免账号登录态、搜索或 YouTube 落入香港/送港出口。所有策略组均取消隐藏，不常手动修改的组排在后段。评分脚本放在组合订阅的重命名操作之后，推荐在 Sub-Store 组合订阅中开启 `#cacheOnly=1`：`https://raw.githubusercontent.com/mole828/MoleRuleSwitcher/main/scripts/sub-store-ip-trust.js#cacheOnly=1&minScore=70&probeHours=24&scoreHours=48&geminiKey=YOUR_GEMINI_API_KEY`（或在 Sub-Store 服务器设置环境变量 `GEMINI_API_KEY` 后省略 `#geminiKey`），由服务器上的 sub-store 只读缓存快速打标，并由后台定时任务运行 `scripts/warmup-ip-trust.py` 预热缓存。脚本修改并推送后，更新时需留意 sub-store 的远程脚本缓存。IPv6 出口尚未评估；未达标或探测失败的节点仅不打标签，不会删除。

服务器组合订阅的重命名脚本、`MoleSub` 的覆写都以链接模式读取 GitHub 上的 `scripts/sub-store-rename.js` 和 `MoleRuleOverride.yaml`。修改并推送后，需让 sub-store 重新获取远程脚本并重新生成订阅，再由客户端更新加载。若仍返回旧规则，需检查 sub-store 的远程脚本缓存。

调试通过 `POST /api/preview/collection` 临时追加脚本操作，直接验证真实节点结果，并确认已保存配置未变化。预览不保存订阅配置，但脚本的缓存写入和网络请求仍会实际发生。

`漏网之鱼` 和 `Claude` 的默认选择是 `美国自建`。未命中其他规则的流量进入 `漏网之鱼`。`国外流量`、`Google`、`Microsoft`、`Jetbrains`、`Grok` 只是把 `美国自建` 加进可选项，第一项不变。`OpenAI` 里本来就有 `美国自建`。客户端若保留旧选择，刷新后需要手动切换一次。

`Claude` 使用独立策略组，默认选择 `美国自建`，也可手动选择 `高分美国节点`、`美国节点`、`新加坡节点`、`日本节点`。规则使用 MetaCubeX 的 `anthropic` 域名 YAML（已覆盖 `claude.com`、`claude.ai`、`anthropic.com`、`claudeusercontent.com` 等），优先于通用代理规则。`新加坡节点` 自动匹配名称含 `新加坡`、`狮城`、`獅城`、`SG` 或 `Singapore` 的非自建节点，并通过测速选择节点。刷新覆写并重新加载配置后，可在 `Claude` 组中切换地区；客户端若保留旧选择，需手动切换一次。此设置只改变网络出口，不修改系统时区，也不保证账号安全。

`Grok` 使用独立策略组，默认选择 `高分美国节点`，也可手动选择 `美国节点`、`日本节点`、`新加坡节点`、`香港节点`、`国外流量` 或 `美国自建`。规则使用 MetaCubeX 的 `xai` 与 `cursor` 域名 YAML，覆盖 `grok.com`、`x.ai`、`grok.x.com` 以及 `cursor.com`、`cursor.sh`、`cursorapi.com`、`cursor-cdn.com`、`cursorvm.com` 等，并排在 X 的域名规则之前。此组同时用于 Grok 网页、App、官方 API 以及已更名为 Grok Build 的 Cursor 相关服务。这些域名在大陆不可达或直连不稳定，默认不走直连。`api.x.ai` 会拒绝一部分云厂商地址，香港机房节点容易返回 403，所以默认使用高分美国节点。刷新覆写并重新加载配置后，这些域名进入 `Grok` 组，并使用列表中的第一项。此设置只改变网络出口。

`开发依赖` 策略组目前覆盖 Maven Central 的 `repo.maven.apache.org` 和 `repo1.maven.org`，默认选择 `DIRECT`，可手动切换地区节点、自建节点或其他代理策略，规则优先于通用代理规则。国内镜像沿用现有分流规则。此配置只控制访问出口，不会把 Central 请求改写为国内镜像；使用镜像仍需在 Maven 的 `settings.xml` 中配置。刷新覆写并重新加载配置后，可在连接面板检查 Maven 下载是否命中 `开发依赖`；切换策略后重新发起下载。

`下载流量` 策略组由原 `Gofile & MEGA` 更名而来，覆盖 `MEGA` 与 `gofile.io`（原并入该组的 Google 下载域名已全部收回 `Google` 组，避免任何 Google 域名经香港节点出口）。默认选择 `香港节点`，可按需切换 `日本节点`、`新加坡节点`、`经济节点`、`香港自建`、`手动选择`（固定单节点）或其他出口。

Quest 系统更新、商店及登录相关域名使用独立的 `Meta Quest` 策略组，默认选择 `日本节点`，可切换美国、香港或手动选择具体节点。规则使用 MetaCubeX 的 `oculus`、`facebook` 域名 YAML，并补充 `meta.com`，优先于通用代理及游戏规则；Facebook 和共享 CDN 流量也会进入此组。这是域名分流，并不保证覆盖头显的所有第三方连接。

修改发布到远程覆写地址后，需在 sub-store / Mihomo Party 中刷新覆写并重新生成或加载配置；仅刷新节点订阅不一定会更新覆写。也可先将本地 YAML 导入覆写测试。确认使用规则模式，并在连接面板检查 Quest 下载连接是否命中 `Meta Quest`。切换节点后重新发起下载，让新连接使用所选节点。头显本身的流量必须经过运行此配置的代理设备，单独开启电脑系统代理不会自动代理头显。

将覆写地址设置为：

https://raw.githubusercontent.com/mole828/MoleRuleSwitcher/main/MoleRuleOverride.yaml

适用于需要 `proxy-groups + rule-providers + rules` 结构的覆写场景，也已经包含基础 DNS / 端口 / CFW 相关设置。

## 本地订阅同步脚本（`scripts/sync-local-subs.py`）

针对无法或不适合由香港 Sub-Store 服务器每次刷新时直接拉取的上游（例如屏蔽机房 IP 返回 `403`，或需手动解锁刷新窗口的上游），可在 Sub-Store 中将对应订阅设为 `source: local`（保留原 `url` 字段），再由家里常驻设备（如 NAS）或本机通过 `scripts/sync-local-subs.py` 拉取上游并写回 Sub-Store。具体针对哪些订阅仅在 Sub-Store 和运行机器的本地定时任务中维护。

脚本仅依赖 Python 3 标准库，流程为 `GET /api/sub/<name>` → 拉取上游 → 基础格式校验（HTTP 200、非 HTML、含 `proxies:` 或可解码节点）→ `PATCH` 写回；拉取失败或处于锁定期时直接中止，保留 Sub-Store 原有节点。

先在运行机器本地准备不包含在仓库内的环境文件（如 `~/.config/sub-sync.env`，权限 `600`）：

```bash
export SUB_STORE_API_BASE=https://your-sub-store.example.com/<SUB_STORE_FRONTEND_BACKEND_PATH>
export SUB_SYNC_PROXY=http://127.0.0.1:7890
```

常用命令：

```bash
source ~/.config/sub-sync.env

# 预览同步（不写入 Sub-Store）
python3 scripts/sync-local-subs.py --dry-run <sub_name>

# 定时或手动同步指定本地订阅（可放入本地设备 crontab）
python3 scripts/sync-local-subs.py <sub_name>
```

## IP 评分后台预热脚本（`scripts/warmup-ip-trust.py`）

将 Sub-Store 组合订阅 `MoleProxies` 中的 `sub-store-ip-trust.js` 参数加上 `cacheOnly=1` 后，客户端刷新订阅不再触发 HTTP META 探测，仅读取 7 天保留期内的本地缓存打标。探测工作交由 Sub-Store 所在服务器定时运行 `scripts/warmup-ip-trust.py` 在后台完成。

在 Sub-Store 服务器本地准备环境文件（如 `~/.config/sub-store-warmup.env`，权限 `600`）：

```bash
SUB_STORE_API_BASE=http://127.0.0.1:3001/<SUB_STORE_FRONTEND_BACKEND_PATH>
```

常用命令与 cron 示例（每 6 小时预热一次）：

```bash
# 检查配置与改写后的参数（不触发探测）
python3 scripts/warmup-ip-trust.py --env-file ~/.config/sub-store-warmup.env --dry-run

# 立即后台预热缓存
python3 scripts/warmup-ip-trust.py --env-file ~/.config/sub-store-warmup.env

# 忽略 24h/48h 软过期，强制全量重探
python3 scripts/warmup-ip-trust.py --env-file ~/.config/sub-store-warmup.env --force

# crontab 示例（每 6 小时执行一次）
0 */6 * * * /usr/bin/python3 /path/to/MoleRuleSwitcher/scripts/warmup-ip-trust.py --env-file ~/.config/sub-store-warmup.env >> ~/.cache/warmup-ip-trust.log 2>&1
```

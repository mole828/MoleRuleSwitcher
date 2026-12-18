# MoleRuleSwitcher

一个自用分流规则项目，面向 `sub-store / Mihomo Party Override` 的 YAML 覆写配置。

## 规则来源

规则主要基于 [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script)，并补充了仓库内的自定义列表。`X`、`xAI / Grok` 与 `Cursor` 使用 [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat) 的域名规则（`xAI / Grok` 与 `Cursor` 合并进入 `Grok` 组）；X 另有单独的 IP 规则。

由于规则遵循“先匹配先命中”，所以顺序非常重要。

`xAI / Grok` 与 `Cursor` 的域名规则排在 `X / Twitter` 之前。`twitter.yaml` 含 `+.x.com`，放在前面会先命中 `grok.x.com`。`Grok` 默认 `高分美国节点`，`X` 默认香港节点。X 的 IP 规则单独放在域名规则之后，并使用 `no-resolve`，避免仅有域名的连接被 IP 规则提前触发 DNS 后误判。

规则集保留为可读的 YAML，没有使用 Mihomo 专用的二进制 MRS 格式。整份覆写配置仍然只面向 Mihomo；Shadowrocket 需要使用其自身支持的文本规则配置，不能直接加载该 YAML 覆写。

## 文件说明

- `MoleRuleOverride.yaml`: 新版 `sub-store / Mihomo Party` 风格覆写配置，结构参考 `override-hub`，并已合并基础 Clash 配置
- `GeneralClashConfig.yml`: 历史基础配置来源，关键设置已迁入 `MoleRuleOverride.yaml`
- `scripts/sub-store-ip-trust.js`: 探测美国节点 IPv4 出口，评分严格大于 70 时添加 `[high_score_node]`；提供 `geminiKey`（参数 `#geminiKey=...` 或环境变量 `GEMINI_API_KEY`）时，同时检测美国节点的 Gemini API 地区可用性并为通过节点添加 `[gemini_ok]`，保留全部节点；出口与 Gemini 检测默认缓存 24 小时，评分缓存 48 小时。

## 使用

来源订阅可添加 `premium_node`（贵重流量）或 `cheap_node`（经济流量）标签。`scripts/sub-store-rename.js` 将其写入节点名称，多个标签使用独立方括号，`[cheap_node]` 保持末尾。日常自动测速组（含 `高分美国节点`、`AGY 美国`）排除 `[premium_node]`、`[cheap_node]` 及信息提示节点；`经济节点` 仅匹配 `[cheap_node]`；赛博云使用 `premium_node`，良心云使用 `cheap_node`。

`高分美国节点` 由 YAML 按 `[high_score_node]` 匹配，`AGY 美国` 要求同时匹配 `[high_score_node]` 与 `[gemini_ok]`，由 `AGY Fallback` 按 `美国自建 -> AGY 美国` 顺序自动故障转移，作为独立 `Gemini & AGY` 组的默认选项（规则排在 `Google` 之前，覆盖 Gemini、Antigravity 与 `aicode.googleapis.com`）；普通 `Google` 组默认走常规地区节点（`美国节点 -> 日本节点 -> ...`）。所有策略组均取消隐藏，不常手动修改的组排在后段。评分脚本放在组合订阅的重命名操作之后，以链接模式使用 `https://raw.githubusercontent.com/mole828/MoleRuleSwitcher/main/scripts/sub-store-ip-trust.js#minScore=70&probeHours=24&scoreHours=48&geminiKey=YOUR_GEMINI_API_KEY`（或在 Sub-Store 服务器设置环境变量 `GEMINI_API_KEY` 后省略 `#geminiKey`），由服务器上的 sub-store 执行并访问本机 HTTP META。脚本修改并推送后，更新时需留意 sub-store 的远程脚本缓存。IPv6 出口尚未评估；未达标或探测失败的节点仅不打标签，不会删除。

服务器组合订阅的重命名脚本、`MoleSub` 的覆写都以链接模式读取 GitHub 上的 `scripts/sub-store-rename.js` 和 `MoleRuleOverride.yaml`。修改并推送后，需让 sub-store 重新获取远程脚本并重新生成订阅，再由客户端更新加载。若仍返回旧规则，需检查 sub-store 的远程脚本缓存。

调试通过 `POST /api/preview/collection` 临时追加脚本操作，直接验证真实节点结果，并确认已保存配置未变化。预览不保存订阅配置，但脚本的缓存写入和网络请求仍会实际发生。

`漏网之鱼` 和 `Claude` 的默认选择是 `美国自建`。未命中其他规则的流量进入 `漏网之鱼`。`国外流量`、`Google`、`Microsoft`、`Jetbrains`、`Grok` 只是把 `美国自建` 加进可选项，第一项不变。`OpenAI` 里本来就有 `美国自建`。客户端若保留旧选择，刷新后需要手动切换一次。

`Claude` 使用独立策略组，默认选择 `美国自建`，也可手动选择 `高分美国节点`、`美国节点`、`新加坡节点`、`日本节点`。规则使用 blackmatrix7 的 Claude 规则集，并补充 `claude.com`，优先于通用代理规则。`新加坡节点` 自动匹配名称含 `新加坡`、`狮城`、`獅城`、`SG` 或 `Singapore` 的非自建节点，并通过测速选择节点。刷新覆写并重新加载配置后，可在 `Claude` 组中切换地区；客户端若保留旧选择，需手动切换一次。此设置只改变网络出口，不修改系统时区，也不保证账号安全。

`Grok` 使用独立策略组，默认选择 `高分美国节点`，也可手动选择 `美国节点`、`日本节点`、`新加坡节点`、`香港节点`、`国外流量` 或 `美国自建`。规则使用 MetaCubeX 的 `xai` 与 `cursor` 域名 YAML，覆盖 `grok.com`、`x.ai`、`grok.x.com` 以及 `cursor.com`、`cursor.sh`、`cursorapi.com`、`cursor-cdn.com`、`cursorvm.com` 等，并排在 X 的域名规则之前。此组同时用于 Grok 网页、App、官方 API 以及已更名为 Grok Build 的 Cursor 相关服务。这些域名在大陆不可达或直连不稳定，默认不走直连。`api.x.ai` 会拒绝一部分云厂商地址，香港机房节点容易返回 403，所以默认使用高分美国节点。刷新覆写并重新加载配置后，这些域名进入 `Grok` 组，并使用列表中的第一项。此设置只改变网络出口。

`开发依赖` 策略组目前覆盖 Maven Central 的 `repo.maven.apache.org` 和 `repo1.maven.org`，默认选择 `DIRECT`，可手动切换地区节点、自建节点或其他代理策略，规则优先于通用代理规则。国内镜像沿用现有分流规则。此配置只控制访问出口，不会把 Central 请求改写为国内镜像；使用镜像仍需在 Maven 的 `settings.xml` 中配置。刷新覆写并重新加载配置后，可在连接面板检查 Maven 下载是否命中 `开发依赖`；切换策略后重新发起下载。

`下载流量` 策略组由原 `Gofile & MEGA` 更名扩展而来，覆盖 `MEGA`、`gofile.io` 以及 Google 的文件、软件、云盘与制品下载域名（`storage.googleapis.com`、`commondatastorage.googleapis.com`、`storage.cloud.google.com`、`dl.google.com`、`dl-ssl.google.com`、`gvt1.com`、`gvt2.com`、`gvt3.com`、`drive.usercontent.google.com`、`docs.googleusercontent.com`、`gcr.io`、`pkg.dev`、`googlesource.com`），规则排在 `Google` 之前，避免默认走美国节点。默认选择 `香港节点`，可按需切换 `日本节点`、`新加坡节点`、`经济节点`、`香港自建`、`手动选择`（固定单节点）或其他出口。

Quest 系统更新、商店及登录相关域名使用独立的 `Meta Quest` 策略组，默认选择 `日本节点`，可切换美国、香港或手动选择具体节点。规则使用 MetaCubeX 的 `oculus`、`facebook` 域名 YAML，并补充 `meta.com`，优先于通用代理及游戏规则；Facebook 和共享 CDN 流量也会进入此组。这是域名分流，并不保证覆盖头显的所有第三方连接。

修改发布到远程覆写地址后，需在 sub-store / Mihomo Party 中刷新覆写并重新生成或加载配置；仅刷新节点订阅不一定会更新覆写。也可先将本地 YAML 导入覆写测试。确认使用规则模式，并在连接面板检查 Quest 下载连接是否命中 `Meta Quest`。切换节点后重新发起下载，让新连接使用所选节点。头显本身的流量必须经过运行此配置的代理设备，单独开启电脑系统代理不会自动代理头显。

将覆写地址设置为：

https://raw.githubusercontent.com/mole828/MoleRuleSwitcher/main/MoleRuleOverride.yaml

适用于需要 `proxy-groups + rule-providers + rules` 结构的覆写场景，也已经包含基础 DNS / 端口 / CFW 相关设置。

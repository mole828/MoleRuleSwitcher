#!/usr/bin/env python3
"""从上游拉取订阅并更新 Sub-Store 的 local 订阅（仅依赖 Python 3 标准库）。

环境变量:
  SUB_STORE_API_BASE  必填，如 https://your-sub-store.example.com/<backend_path>
  SUB_SYNC_PROXY      可选，拉取上游的代理，如 http://127.0.0.1:7890
"""

import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


def req(url, *, method="GET", headers=None, data=None, proxy=None, timeout=20, retries=3):
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy, "https": proxy} if proxy else {})
    )
    for i in range(retries):
        try:
            r = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
            with opener.open(r, timeout=timeout) as resp:
                return resp.read(), {k.lower(): v for k, v in resp.headers.items()}
        except urllib.error.HTTPError:
            raise
        except Exception:
            if i == retries - 1:
                raise
            time.sleep(1)


def is_valid_sub(text):
    s = text.strip()
    if not s or s[:200].lstrip().lower().startswith(("<!doctype", "<html")):
        return False
    if re.search(r"^proxies:\s*$", s, re.MULTILINE):
        return True
    if "://" in s:
        return True
    try:
        compact = re.sub(r"\s+", "", s)
        decoded = base64.b64decode(compact + "=" * (-len(compact) % 4)).decode("utf-8", "replace")
        return "://" in decoded
    except Exception:
        return False


def sync_sub(api_base, name, proxy=None, dry_run=False):
    sub_url = f"{api_base}/api/sub/{urllib.parse.quote(name, safe='')}"
    raw, _ = req(sub_url)
    sub = json.loads(raw)["data"]
    if sub.get("source") != "local":
        raise RuntimeError(f"source={sub.get('source')!r}，不是 local 订阅")
    upstream = (sub.get("url") or "").strip()
    if not upstream:
        raise RuntimeError("Sub-Store 中未配置上游 url")

    ua = (sub.get("ua") or "clash.meta").strip()
    body, headers = req(upstream, headers={"User-Agent": ua}, proxy=proxy)
    content = body.decode("utf-8", "replace")
    if not is_valid_sub(content):
        raise RuntimeError(f"返回内容不是有效订阅: {content[:120]!r}")

    userinfo = (headers.get("subscription-userinfo") or "").strip()
    if content == (sub.get("content") or "") and (not userinfo or userinfo == (sub.get("subUserinfo") or "").strip()):
        print(f"[{name}] 无变化，跳过")
        return

    patch = {"name": sub.get("name", name), "content": content}
    if userinfo:
        patch["subUserinfo"] = userinfo
    if dry_run:
        print(f"[{name}] [dry-run] 校验通过 ({len(content)} chars)，将更新: {', '.join(patch.keys())}")
        return

    req(
        sub_url,
        method="PATCH",
        headers={"Content-Type": "application/json; charset=utf-8"},
        data=json.dumps(patch, ensure_ascii=False).encode("utf-8"),
    )
    print(f"[{name}] 已更新 ({len(content)} chars)")


def main():
    p = argparse.ArgumentParser(description="拉取上游订阅并写入 Sub-Store local 订阅")
    p.add_argument("names", nargs="+", help="Sub-Store 订阅名（与 Sub-Store 中配置一致）")
    p.add_argument("--proxy", default=os.environ.get("SUB_SYNC_PROXY"), help="拉取上游使用的代理")
    p.add_argument("--dry-run", action="store_true", help="仅拉取校验，不写入 Sub-Store")
    args = p.parse_args()

    api_base = os.environ.get("SUB_STORE_API_BASE", "").strip().rstrip("/")
    if not api_base:
        sys.exit("错误: 请设置环境变量 SUB_STORE_API_BASE")

    failed = 0
    for name in args.names:
        try:
            sync_sub(api_base, name, proxy=args.proxy, dry_run=args.dry_run)
        except urllib.error.HTTPError as e:
            failed += 1
            msg = e.read().decode("utf-8", "replace").strip()[:160]
            print(f"[{name}] HTTP {e.code}: {msg}", file=sys.stderr)
        except Exception as e:
            failed += 1
            print(f"[{name}] 失败: {e}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Warm up Sub-Store IP Trust & Gemini probe caches in the background.

Reads a saved Sub-Store collection (default: MoleProxies), temporarily switches
the `sub-store-ip-trust.js` Script Operator from `cacheOnly=1` to `cacheOnly=0`
in memory, and runs `POST /api/preview/collection`. Because Sub-Store preview
does not save the collection config while still populating `scriptResourceCache`,
client refreshes stay fast (<1s) in `cacheOnly=1` mode.

Zero third-party dependencies (Python 3 stdlib only).
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DEFAULT_COLLECTION = "MoleProxies"
DEFAULT_SCRIPT_MATCH = "sub-store-ip-trust.js"
DEFAULT_TIMEOUT = 180.0


class WarmupError(Exception):
    """Expected operational error during cache warmup."""


def load_env_file(path: str) -> dict[str, str]:
    values: dict[str, str] = {}
    with open(path, "r", encoding="utf-8") as fh:
        for raw_line in fh:
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[len("export ") :].strip()
            if "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1]
            values[key] = val
    return values


def normalize_api_base(api_base: str) -> str:
    base = api_base.strip().rstrip("/")
    if base.endswith("/api"):
        base = base[:-4]
    if not base.startswith(("http://", "https://")):
        raise WarmupError("SUB_STORE_API_BASE 必须以 http:// 或 https:// 开头")
    return base


def sanitize_text(text: str, secrets: list[str]) -> str:
    result = text
    for secret in secrets:
        if secret:
            result = result.replace(secret, "[redacted]")
    return result


def redact_script_link(link: str) -> str:
    base, sep, frag = link.partition("#")
    if not sep:
        return base
    pairs = urllib.parse.parse_qsl(frag, keep_blank_values=True)
    redacted = [
        (k, "[redacted]" if "key" in k.lower() or "token" in k.lower() else v)
        for k, v in pairs
    ]
    return f"{base}#{urllib.parse.urlencode(redacted)}"


def rewrite_script_fragment(
    link: str,
    *,
    force: bool = False,
    concurrency: int | None = None,
    timeout_ms: int | None = None,
) -> str:
    base, _, frag = link.partition("#")
    pairs = urllib.parse.parse_qsl(frag, keep_blank_values=True) if frag else []

    updates: dict[str, str] = {"cacheOnly": "0"}
    if force:
        updates["force"] = "1"
    if concurrency is not None:
        updates["concurrency"] = str(concurrency)
    if timeout_ms is not None:
        updates["timeoutMs"] = str(timeout_ms)

    seen: set[str] = set()
    new_pairs: list[tuple[str, str]] = []
    for key, val in pairs:
        if key in updates:
            if key not in seen:
                new_pairs.append((key, updates[key]))
                seen.add(key)
        else:
            new_pairs.append((key, val))
    for key, val in updates.items():
        if key not in seen:
            new_pairs.append((key, val))

    return f"{base}#{urllib.parse.urlencode(new_pairs)}"


def api_json(
    api_base: str,
    path: str,
    *,
    method: str = "GET",
    payload: dict[str, Any] | None = None,
    timeout: float = DEFAULT_TIMEOUT,
    secrets: list[str] | None = None,
) -> Any:
    url = f"{api_base}{path}"
    headers = {"Accept": "application/json"}
    body: bytes | None = None
    if payload is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    # 显式禁用环境代理，保证访问本机 127.0.0.1:3001 或直连域名可控
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", "replace")[:240].strip()
        raise WarmupError(f"Sub-Store API {method} {path} 返回 HTTP {exc.code}: {err_body}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        msg = sanitize_text(str(exc), secrets or [])
        raise WarmupError(f"Sub-Store API {method} {path} 请求失败: {msg}") from exc

    try:
        data = json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise WarmupError(f"Sub-Store API {path} 返回非 JSON 响应: {exc}") from exc

    if not isinstance(data, dict) or data.get("status") != "success":
        raise WarmupError(f"Sub-Store API {path} 返回异常状态: {data}")
    return data.get("data")


def prepare_warmup_collection(
    collection: dict[str, Any],
    *,
    script_match: str,
    force: bool,
    concurrency: int | None,
    timeout_ms: int | None,
) -> tuple[dict[str, Any], str]:
    cloned = copy.deepcopy(collection)
    process = cloned.get("process")
    if not isinstance(process, list):
        raise WarmupError("组合订阅缺少 process 操作列表")

    matched_link: str | None = None
    for op in process:
        if not isinstance(op, dict):
            continue
        if op.get("disabled") is True:
            continue
        if op.get("type") != "Script Operator":
            continue
        args = op.get("args")
        if not isinstance(args, dict) or args.get("mode") != "link":
            continue
        content = str(args.get("content") or "").strip()
        if script_match in content:
            rewritten = rewrite_script_fragment(
                content,
                force=force,
                concurrency=concurrency,
                timeout_ms=timeout_ms,
            )
            args["content"] = rewritten
            matched_link = rewritten
            break

    if not matched_link:
        raise WarmupError(
            f"在组合订阅 {collection.get('name')!r} 中未找到启用的 link 模式脚本（匹配: {script_match}）"
        )
    return cloned, matched_link


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="后台预热 Sub-Store 的 IP 信任评分与 Gemini 可用性缓存（不修改已保存订阅配置）。"
    )
    parser.add_argument(
        "--collection",
        default=DEFAULT_COLLECTION,
        help=f"Sub-Store 组合订阅名称（默认 {DEFAULT_COLLECTION}）",
    )
    parser.add_argument(
        "--script-match",
        default=DEFAULT_SCRIPT_MATCH,
        help=f"用于定位评分脚本链接的子串（默认 {DEFAULT_SCRIPT_MATCH}）",
    )
    parser.add_argument(
        "--env-file",
        default=None,
        help="可选的 KEY=VALUE 环境配置文件路径（便于 cron 避免在命令行暴露后端路径）",
    )
    parser.add_argument(
        "--api-base",
        default=None,
        help="Sub-Store 后端地址，含 backend path（也可用环境变量 SUB_STORE_API_BASE）",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="强制忽略现有软过期时间，重新探测全部目标节点",
    )
    parser.add_argument(
        "--concurrency",
        type=int,
        default=None,
        help="临时覆盖脚本探测并发度（1-20）",
    )
    parser.add_argument(
        "--timeout-ms",
        type=int,
        default=None,
        help="临时覆盖单次探测超时毫秒数（1000-60000）",
    )
    parser.add_argument(
        "--http-timeout",
        type=float,
        default=DEFAULT_TIMEOUT,
        help=f"等待 /api/preview/collection 响应的超时秒数（默认 {int(DEFAULT_TIMEOUT)}）",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="仅检查组合订阅与改写后的脚本参数，不实际触发探测",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)

    file_env: dict[str, str] = {}
    if args.env_file:
        try:
            file_env = load_env_file(args.env_file)
        except OSError as exc:
            print(f"错误: 无法读取 --env-file ({args.env_file}): {exc}", file=sys.stderr)
            return 2

    raw_api_base = (
        args.api_base
        or os.environ.get("SUB_STORE_API_BASE")
        or file_env.get("SUB_STORE_API_BASE")
        or ""
    ).strip()
    if not raw_api_base:
        print("错误: 必须通过 --api-base 或环境变量 SUB_STORE_API_BASE 指定 Sub-Store 后端地址", file=sys.stderr)
        return 2

    try:
        api_base = normalize_api_base(raw_api_base)
    except WarmupError as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 2

    secrets = [api_base, raw_api_base]
    encoded_name = urllib.parse.quote(args.collection, safe="")

    try:
        collection = api_json(
            api_base,
            f"/api/collection/{encoded_name}",
            method="GET",
            timeout=30.0,
            secrets=secrets,
        )
        if not isinstance(collection, dict):
            raise WarmupError(f"组合订阅 {args.collection!r} 返回数据无效")

        payload, rewritten_link = prepare_warmup_collection(
            collection,
            script_match=args.script_match,
            force=args.force,
            concurrency=args.concurrency,
            timeout_ms=args.timeout_ms,
        )
        print(f"[{args.collection}] 预热脚本参数: {redact_script_link(rewritten_link)}")
        if args.dry_run:
            print(f"[{args.collection}] [dry-run] 检查通过，未触发探测")
            return 0

        started = time.monotonic()
        result = api_json(
            api_base,
            "/api/preview/collection",
            method="POST",
            payload=payload,
            timeout=args.http_timeout,
            secrets=secrets,
        )
        elapsed = time.monotonic() - started
        processed = result.get("processed") if isinstance(result, dict) else None
        if not isinstance(processed, list):
            raise WarmupError("Sub-Store 预览接口未返回 processed 节点数组")

        names = [str(p.get("name") or "") for p in processed if isinstance(p, dict)]
        high_score = sum("[high_score_node]" in n for n in names)
        gemini_ok = sum("[gemini_ok]" in n for n in names)
        agy_ok = sum("[high_score_node]" in n and "[gemini_ok]" in n for n in names)
        print(
            f"[{args.collection}] 缓存预热完成 ({elapsed:.1f}s): "
            f"总节点={len(names)}, 高分美国={high_score}, Gemini达标={gemini_ok}, AGY双达标={agy_ok}"
        )
        return 0
    except WarmupError as exc:
        print(f"[{args.collection}] 预热失败: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

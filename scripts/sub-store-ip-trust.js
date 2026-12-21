// Sub-Store / Node + HTTP META：给评分 >70 的美国节点添加 [high_score_node]；
// 若提供 geminiKey（参数 #geminiKey=... 或环境变量 GEMINI_API_KEY），同时检测美国节点的 Gemini API 地区可用性与 Google Search 非送港状态，并添加 [gemini_ok]。
// 支持 #cacheOnly=1（客户端刷新只读缓存打标、不触发探测）配合后台定时预热脚本 scripts/warmup-ip-trust.py 使用。
// 默认跳过 [cheap_node] 与 [premium_node]（可用 #includeTagged=1 关闭）；保留全部节点。
// 只评估 IPv4 出口，不能保证机场之后使用相同出口。
async function operator(proxies = []) {
  const args = $arguments || {};
  const mode = args.mode || "tag";
  const cacheOnly = parseBool(args.cacheOnly, false);
  const force = parseBool(args.force, false);
  const includeTagged = parseBool(args.includeTagged, false);
  const minScore = Number(args.minScore ?? 70);
  const probeTTL = Number(args.probeHours ?? 24) * 3600000;
  const scoreTTL = Number(args.scoreHours ?? 48) * 3600000;
  const geminiTTL = Number(args.geminiHours ?? 12) * 3600000;
  const staleTTL = Number(args.staleDays ?? 7) * 86400000;
  const failureTTL = Number(args.failureHours ?? 2) * 3600000;
  const concurrency = Number(args.concurrency ?? 8);
  const timeout = Number(args.timeoutMs ?? 6000);
  const samples = 2, geminiAttempts = 2;
  const probeURL = "https://api.ipify.org?format=json";
  const scoreAPI = "https://ip.net.coffee/api/ip/lookup/";
  const geminiURL = "https://generativelanguage.googleapis.com/v1beta/models";
  const googleSearchURL = "https://www.google.com/search?q=test";
  const browserUA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const metaURL = "http://127.0.0.1:9876";
  const prefix = "mole-ip-trust-v1:";
  const ignoreName = /剩余流量|套餐到期|过期时间|官网|域名|更新订阅/i;
  const skipTagged = /\[(?:cheap_node|premium_node)\]/i;
  const usName = /美国|美國|🇺🇸|美西|美东|波特兰|达拉斯|俄勒冈|凤凰城|费利蒙|硅谷|拉斯维加斯|洛杉矶|圣何塞|圣克拉拉|西雅图|芝加哥|纽约|旧金山|亚特兰大|迈阿密|华盛顿|(?<![a-z])US(?:A|LA|NY|SJ|SEA|ORD|DFW|MIA|ATL|\d|\b)|United States/i;
  const crypto = require("node:crypto");
  const http = require("node:http");
  const https = require("node:https");
  const tls = require("node:tls");
  const process = require("node:process");
  const isIP = require("node:net").isIP;
  const geminiKey = String(args.geminiKey ?? process.env.GEMINI_API_KEY ?? "").trim();
  const metrics = {
    probes: 0, scoreRequests: 0, probeHits: 0, scoreHits: 0,
    geminiProbes: 0, geminiHits: 0,
    staleHits: 0, cacheMisses: 0, skippedTagged: 0,
  };
  let lastScoreRequest = 0;

  if (!["tag", "audit"].includes(mode) || !Number.isFinite(minScore) || minScore < 0 || minScore > 100 ||
      !Number.isFinite(probeTTL) || probeTTL <= 0 || !Number.isFinite(scoreTTL) || scoreTTL <= 0 ||
      !Number.isFinite(geminiTTL) || geminiTTL <= 0 || !Number.isFinite(staleTTL) || staleTTL <= 0 ||
      !Number.isFinite(failureTTL) || failureTTL <= 0 ||
      !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 20 ||
      !Number.isFinite(timeout) || timeout < 1000 || timeout > 60000) {
    throw new Error("请检查 mode、minScore、probeHours、scoreHours、geminiHours、staleDays、failureHours、concurrency 和 timeoutMs 参数");
  }

  // cacheOnly 模式只读本地缓存，无需排队，直接秒出。
  if (cacheOnly) {
    return await annotateProxies();
  }

  // 多个主动探测请求同时触发时排队，后面的请求可以直接使用前一次的缓存。
  const lock = Symbol.for("mole.ip-trust.queue.v1");
  const previous = process[lock] || Promise.resolve();
  let release;
  process[lock] = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    return await annotateProxies();
  } finally {
    release();
  }

  async function annotateProxies() {
    const { entries, pending } = prepareProbes();
    if (!cacheOnly) {
      await probeNodes(pending);
    }
    const ips = [...new Set(entries.flatMap(({ needTrust, record }) =>
      needTrust && record.result && !record.result.error ? record.result.ips : []))];
    const scores = new Map();
    for (const ip of ips) scores.set(ip, await getTrustScore(ip));
    const ratings = new Map();
    const rows = entries.map(({ proxy, needTrust, record }) => {
      const observed = needTrust && record.result
        ? (record.result.ips || []).map(ip => ({ ip, ...scores.get(ip) }))
        : [];
      const known = needTrust && record.result && !record.result.error && observed.length > 0 &&
        observed.every(item => Number.isFinite(item.score) && !item.error);
      const score = known ? Math.min(...observed.map(item => item.score)) : null;
      const pass = known && score > minScore;
      const geminiOk = Boolean(geminiKey && record.gemini?.ok);
      ratings.set(proxy, { highScore: pass, geminiOk });
      return {
        name: proxy.name,
        trustChecked: needTrust,
        score,
        pass,
        error: needTrust ? (record.result?.error || null) : null,
        observed,
        ...(geminiKey ? { gemini: record.gemini } : {}),
      };
    });
    if (!cacheOnly) {
      const report = {
        mode, minScore, addressFamily: 4, geminiEnabled: Boolean(geminiKey),
        checkedAt: Date.now(), metrics, rows,
      };
      scriptResourceCache.set(`${prefix}report`, report, Math.max(7 * 86400000, staleTTL));
    }
    const trustRows = rows.filter(row => row.trustChecked);
    const geminiSummary = geminiKey
      ? `，Gemini ${rows.filter(row => row.gemini?.ok).length}/${rows.length} 达标`
      : "";
    const tag = cacheOnly ? "[IP Trust][cacheOnly]" : "[IP Trust]";
    $substore.info(`${tag} 美国高分 ${trustRows.filter(row => row.pass).length}/${trustRows.length}${geminiSummary}，${JSON.stringify(metrics)}`);
    if (mode === "audit") return proxies;
    return proxies.map(proxy => ratings.has(proxy) ? applyTags(proxy, ratings.get(proxy)) : proxy);
  }

  function prepareProbes() {
    const now = Date.now();
    const entries = [], pending = [], records = new Map();
    for (const proxy of proxies) {
      const name = String(proxy.name || "");
      if (ignoreName.test(name)) continue;
      if (!includeTagged && skipTagged.test(name)) {
        if (usName.test(name)) metrics.skippedTagged++;
        continue;
      }
      const isUS = usName.test(name);
      const needTrust = isUS;
      const needGemini = Boolean(geminiKey) && isUS;
      if (!needTrust && !needGemini) continue;
      try {
        if (proxy["dialer-proxy"] || proxy["underlying-proxy"]) throw new Error("暂不支持链式代理");
        // 转换器会原地修改 TLS 等字段，必须使用副本。
        const converted = ProxyUtils.produce([JSON.parse(JSON.stringify(proxy))], "ClashMeta", "internal");
        if (!Array.isArray(converted) || converted.length !== 1) throw new Error("无法转换节点");
        const node = { ...converted[0], name: "probe" };
        const nodeHash = hash(JSON.stringify(sortKeys(node)));
        const cacheKey = needTrust ? `${prefix}exit:${samples}:${hash(probeURL)}:${nodeHash}` : null;
        const geminiCacheKey = needGemini ? `${prefix}gemini-v3:${hash(`${geminiURL}|${googleSearchURL}`)}:${nodeHash}` : null;
        let record = records.get(nodeHash);
        if (!record) {
          const result = cacheKey ? scriptResourceCache.get(cacheKey) : null;
          const gemini = geminiCacheKey ? scriptResourceCache.get(geminiCacheKey) : null;
          const exitFresh = Boolean(cacheKey && isFresh(result, result?.error ? failureTTL : probeTTL, now));
          const geminiFresh = Boolean(geminiCacheKey && isFresh(gemini, gemini?.error ? failureTTL : geminiTTL, now));
          const probeExit = !cacheOnly && Boolean(cacheKey) && !exitFresh;
          // 若出口探测结果在失败缓存期内，直接复用失败状态，不再重复发起 Gemini 探测。
          const skipGeminiDueToFailedExit = !probeExit && Boolean(result?.error);
          const probeGemini = !cacheOnly && Boolean(geminiCacheKey) && !geminiFresh && !skipGeminiDueToFailedExit;
          record = {
            node, cacheKey, result, geminiCacheKey, gemini,
            probeExit, probeGemini,
          };
          records.set(nodeHash, record);
          if (cacheKey) {
            if (exitFresh) metrics.probeHits++;
            else if (result) metrics.staleHits++;
            else if (cacheOnly) metrics.cacheMisses++;
          }
          if (geminiCacheKey) {
            if (geminiFresh) metrics.geminiHits++;
            else if (gemini) metrics.staleHits++;
            else if (cacheOnly) metrics.cacheMisses++;
          }
          if (probeExit || probeGemini) pending.push(record);
        } else {
          let addedWork = false;
          if (cacheKey && !record.cacheKey) {
            record.cacheKey = cacheKey;
            record.result = scriptResourceCache.get(cacheKey);
            const exitFresh = isFresh(record.result, record.result?.error ? failureTTL : probeTTL, now);
            if (exitFresh) metrics.probeHits++;
            else if (record.result) metrics.staleHits++;
            else if (cacheOnly) metrics.cacheMisses++;
            if (!cacheOnly && !exitFresh) {
              record.probeExit = true;
              addedWork = true;
            }
          }
          if (geminiCacheKey && !record.geminiCacheKey) {
            record.geminiCacheKey = geminiCacheKey;
            record.gemini = scriptResourceCache.get(geminiCacheKey);
            const geminiFresh = isFresh(record.gemini, record.gemini?.error ? failureTTL : geminiTTL, now);
            if (geminiFresh) metrics.geminiHits++;
            else if (record.gemini) metrics.staleHits++;
            else if (cacheOnly) metrics.cacheMisses++;
            const skipGeminiDueToFailedExit = !record.probeExit && Boolean(record.result?.error);
            if (!cacheOnly && !geminiFresh && !skipGeminiDueToFailedExit) {
              record.probeGemini = true;
              addedWork = true;
            }
          }
          if (addedWork && !pending.includes(record)) pending.push(record);
        }
        entries.push({ proxy, needTrust, record });
      } catch (error) {
        entries.push({
          proxy,
          needTrust,
          record: {
            result: needTrust ? { error: error.message } : null,
            gemini: needGemini ? { ok: false, error: error.message } : null,
          },
        });
      }
    }
    return { entries, pending };
  }

  async function probeNodes(records) {
    if (!records.length) return;
    let instance;
    const perNodeRequests = samples + (geminiKey ? geminiAttempts + 1 : 0);
    try {
      instance = await callProxyService("/start", {
        proxies: records.map(record => record.node),
        timeout: 30000 + Math.ceil(records.length / concurrency) * perNodeRequests * (timeout + 1000),
      });
      if (!Number.isInteger(instance.pid) || instance.pid <= 0 || !Array.isArray(instance.ports) ||
          instance.ports.length !== records.length || instance.ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535)) {
        throw new Error("HTTP META 返回无效的 PID 或端口");
      }
      await sleep(1500);
      let next = 0;
      async function worker() {
        while (next < records.length) {
          const index = next++;
          const record = records[index];
          const port = instance.ports[index];
          if (record.cacheKey && record.probeExit) {
            const res = await detectEgressAddresses(port);
            record.result = stampCacheEntry(res, res.error ? failureTTL : probeTTL);
            record.probeExit = false;
            scriptResourceCache.set(
              record.cacheKey,
              record.result,
              res.error ? failureTTL : Math.max(probeTTL, staleTTL),
            );
          }
          if (record.geminiCacheKey && record.probeGemini) {
            let res;
            if (record.result?.error) {
              res = { ok: false, error: "出口探测失败，跳过 Gemini 检测", checkedAt: Date.now() };
            } else {
              res = await detectGeminiAccess(port);
            }
            record.gemini = stampCacheEntry(res, res.error ? failureTTL : geminiTTL);
            record.probeGemini = false;
            scriptResourceCache.set(
              record.geminiCacheKey,
              record.gemini,
              res.error ? failureTTL : Math.max(geminiTTL, staleTTL),
            );
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, records.length) }, worker));
    } catch (error) {
      // HTTP META 本身启动或通信异常时，保留旧缓存（若有），避免把已有有效标签全部清空。
      for (const record of records) {
        if (record.cacheKey && record.probeExit && !record.result) {
          record.result = stampCacheEntry({ error: error.message, checkedAt: Date.now() }, failureTTL);
          scriptResourceCache.set(record.cacheKey, record.result, failureTTL);
        }
        if (record.geminiCacheKey && record.probeGemini && !record.gemini) {
          record.gemini = stampCacheEntry({ ok: false, error: error.message, checkedAt: Date.now() }, failureTTL);
          scriptResourceCache.set(record.geminiCacheKey, record.gemini, failureTTL);
        }
      }
    } finally {
      // 只关闭自己创建的实例；清理失败时由 HTTP META 按超时回收。
      if (Number.isInteger(instance?.pid) && instance.pid > 0) {
        try { await callProxyService("/stop", { pid: instance.pid }); }
        catch (error) { $substore.info(`[IP Trust] 临时实例清理失败：${error.message}`); }
      }
    }
  }

  async function detectEgressAddresses(port) {
    const ips = new Set();
    try {
      for (let i = 0; i < samples; i++) {
        metrics.probes++;
        const data = await requestJson(probeURL, {
          proxy: `http://127.0.0.1:${port}`,
          headers: { Connection: "close", "Cache-Control": "no-cache" },
        });
        if (isIP(data.ip) !== 4) throw new Error("探测接口未返回 IPv4 地址");
        ips.add(data.ip);
      }
      return { ips: [...ips], checkedAt: Date.now() };
    } catch (error) {
      return { ips: [...ips], error: error.message, checkedAt: Date.now() };
    }
  }

  async function detectGeminiAccess(port) {
    let lastResult = { ok: false, error: "请求失败", checkedAt: Date.now() };
    for (let attempt = 0; attempt < geminiAttempts; attempt++) {
      metrics.geminiProbes++;
      try {
        const response = await $substore.http.get({
          url: `${geminiURL}?key=${encodeURIComponent(geminiKey)}`,
          timeout,
          proxy: `http://127.0.0.1:${port}`,
          headers: { Connection: "close", "Cache-Control": "no-cache" },
        });
        const status = Number(response.statusCode ?? response.status);
        let body;
        try { body = JSON.parse(response.body || "{}"); } catch { body = null; }
        if (status === 200) {
          if (Array.isArray(body?.models)) {
            const searchCheck = await detectGoogleSearchRegion(port);
            if (!searchCheck.ok) {
              return { ...searchCheck, geminiStatus: status, checkedAt: Date.now() };
            }
            return { ok: true, status, searchStatus: searchCheck.status, checkedAt: Date.now() };
          }
          return { ok: false, status, error: "Gemini 响应格式异常", checkedAt: Date.now() };
        }
        const message = String(body?.error?.message || "");
        if (status === 400 && /not supported|location/i.test(message)) {
          return { ok: false, status, reason: message, checkedAt: Date.now() };
        }
        if (/API key not valid|API_KEY_INVALID/i.test(message)) {
          return { ok: false, status, error: "无效的 Gemini API Key", checkedAt: Date.now() };
        }
        lastResult = { ok: false, status, error: message || `HTTP ${status}`, checkedAt: Date.now() };
        if (status >= 400 && status < 500) return lastResult;
      } catch (error) {
        lastResult = { ok: false, error: sanitizeError(error.message), checkedAt: Date.now() };
      }
    }
    return lastResult;
  }

  async function detectGoogleSearchRegion(port) {
    let lastError = "请求失败";
    for (let attempt = 0; attempt < geminiAttempts; attempt++) {
      try {
        const { status, location, setCookie } = await probeHttpsHeadersViaProxy(port, googleSearchURL, {
          "User-Agent": browserUA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          Connection: "close",
          "Cache-Control": "no-cache",
        });
        const hkPattern = /google\.com\.hk|pref=hkredirect|google\.cn/i;
        if ((status >= 300 && status < 400 && hkPattern.test(location)) ||
            /domain=\.google\.com\.hk/i.test(setCookie)) {
          return {
            ok: false,
            status,
            reason: `Google Search 重定向至 HK/CN（${location || "google.com.hk"}）`.slice(0, 180),
          };
        }
        return { ok: true, status };
      } catch (error) {
        lastError = sanitizeError(error.message);
      }
    }
    return { ok: false, error: `Google Search 地区检测失败：${lastError}` };
  }

  function probeHttpsHeadersViaProxy(port, targetUrl, headers = {}) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      const targetPort = Number(parsed.port || 443);
      let settled = false;
      let tunnelSocket = null;
      let httpsReq = null;
      const done = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (httpsReq) try { httpsReq.destroy(); } catch {}
        if (tunnelSocket) try { tunnelSocket.destroy(); } catch {}
        if (err) reject(err);
        else resolve(value);
      };
      const timer = setTimeout(() => done(new Error("请求超时")), timeout);
      const connectReq = http.request({
        host: "127.0.0.1",
        port,
        method: "CONNECT",
        path: `${parsed.hostname}:${targetPort}`,
        headers: { Host: `${parsed.hostname}:${targetPort}` },
      });
      connectReq.on("connect", (res, socket) => {
        tunnelSocket = socket;
        if (res.statusCode !== 200) {
          return done(new Error(`代理 CONNECT 返回 HTTP ${res.statusCode}`));
        }
        httpsReq = https.request({
          host: parsed.hostname,
          servername: parsed.hostname,
          port: targetPort,
          path: `${parsed.pathname}${parsed.search}`,
          method: "GET",
          createConnection: () => tls.connect({ socket, servername: parsed.hostname }),
          agent: false,
          headers: { Host: parsed.host, ...headers },
        }, httpsRes => {
          const location = String(httpsRes.headers.location || "");
          const rawCookie = httpsRes.headers["set-cookie"];
          const setCookie = Array.isArray(rawCookie) ? rawCookie.join("; ") : String(rawCookie || "");
          httpsRes.resume();
          done(null, { status: Number(httpsRes.statusCode || 0), location, setCookie });
        });
        httpsReq.on("error", err => done(err));
        httpsReq.end();
      });
      connectReq.on("error", err => done(err));
      connectReq.end();
    });
  }

  function sanitizeError(message) {
    const text = String(message || "请求失败");
    return geminiKey ? text.split(geminiKey).join("[redacted]") : text;
  }

  async function getTrustScore(ip) {
    const key = `${prefix}score:${hash(scoreAPI)}:${ip}`;
    const cached = scriptResourceCache.get(key);
    const now = Date.now();
    if (cacheOnly) {
      if (cached) {
        if (isFresh(cached, cached.error ? failureTTL : scoreTTL, now)) metrics.scoreHits++;
        else metrics.staleHits++;
        return cached;
      }
      metrics.cacheMisses++;
      return { error: "cache-miss" };
    }
    if (cached && isFresh(cached, cached.error ? failureTTL : scoreTTL, now)) {
      metrics.scoreHits++;
      return cached;
    }
    await sleep(Math.max(0, 1000 - (Date.now() - lastScoreRequest)));
    lastScoreRequest = Date.now();
    metrics.scoreRequests++;
    let result;
    try {
      const data = await requestJson(scoreAPI + encodeURIComponent(ip));
      if (data.ip !== ip) throw new Error("评分响应 IP 不一致");
      if (typeof data.trust_score !== "number" || !Number.isFinite(data.trust_score) ||
          data.trust_score < 0 || data.trust_score > 100) throw new Error("无效的 trust_score");
      result = stampCacheEntry({ score: data.trust_score, checkedAt: Date.now() }, scoreTTL);
    } catch (error) {
      result = stampCacheEntry({ error: error.message, checkedAt: Date.now() }, failureTTL);
    }
    scriptResourceCache.set(key, result, result.error ? failureTTL : Math.max(scoreTTL, staleTTL));
    return result;
  }

  function isFresh(entry, ttl, now = Date.now()) {
    if (!entry || force) return false;
    if (Number.isFinite(entry.freshUntil)) return now < entry.freshUntil;
    if (Number.isFinite(entry.checkedAt)) return (now - entry.checkedAt) < ttl;
    return true;
  }

  function stampCacheEntry(entry, ttl) {
    const checkedAt = Number.isFinite(entry.checkedAt) ? entry.checkedAt : Date.now();
    return { ...entry, checkedAt, freshUntil: checkedAt + ttl };
  }

  function parseBool(value, defaultValue = false) {
    if (value === undefined || value === null || value === "") return defaultValue;
    if (typeof value === "boolean") return value;
    const text = String(value).trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(text)) return true;
    if (["0", "false", "no", "off"].includes(text)) return false;
    return defaultValue;
  }

  function applyTags(proxy, { highScore, geminiOk }) {
    const name = String(proxy.name || "").replace(/\s*\[(?:high_score_node|gemini_ok)\]/g, "");
    const cheapTag = name.match(/(?:\s*\[cheap_node\])+$/)?.[0] || "";
    const base = name.slice(0, name.length - cheapTag.length).trimEnd();
    const tags = [
      highScore ? " [high_score_node]" : "",
      geminiOk ? " [gemini_ok]" : "",
    ].join("");
    return { ...proxy, name: base + tags + cheapTag };
  }

  async function requestJson(url, options = {}) {
    const { method = "get", ...request } = options;
    const response = await $substore.http[method]({ url, timeout, ...request });
    if (Number(response.statusCode ?? response.status) !== 200) throw new Error(`HTTP ${response.statusCode ?? response.status}`);
    return JSON.parse(response.body);
  }

  function callProxyService(path, body) {
    return requestJson(metaURL + path, {
      method: "post", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
  }

  function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === "object") return Object.fromEntries(
      Object.keys(value).sort().map(key => [key, sortKeys(value[key])]),
    );
    return value;
  }
  function hash(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
  function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
}

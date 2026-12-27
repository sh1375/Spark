#!/usr/bin/env python3
"""Enforce the configured Spark browser-origin boundary before the API gateway.

The Spark UI uses its own origin; native/internal clients may omit Origin.
This is not authentication. Do not infer trust from Host or forwarding headers.
"""
import argparse
import ipaddress
import re
from pathlib import Path
from urllib.parse import urlsplit

BEGIN = "# SPARK_BROWSER_CORS_BEGIN"
END = "# SPARK_BROWSER_CORS_END"
SERVER = re.compile(r"(?ms)^server[ \t]*\{[ \t]*\n.*?^\}[ \t]*(?=\n|$)")
API = re.compile(r"(?m)^[ \t]*location[^\n{]*(?:/auth/v1|/rest/v1|/storage/v1|/functions/v1|/realtime/v1|/graphql/v1)")
MANAGED = re.compile(r"(?ms)^    " + BEGIN + r"\n.*?^    " + END + r"\n")


def origins(raw):
    result = []
    for value in raw.split(","):
        if not value or value != value.strip() or any(c in value for c in '\\?#"\r\n\t'):
            raise ValueError("Expected exact trusted origins")
        parsed = urlsplit(value)
        host = parsed.hostname or ""
        if ":" in host:
            host = "[" + ipaddress.IPv6Address(host).compressed + "]"
        elif re.fullmatch(r"[0-9.]+", host):
            host = str(ipaddress.IPv4Address(host))
        elif not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", p) for p in host.split(".")):
            raise ValueError("Invalid trusted host")
        if parsed.scheme not in ("http", "https") or parsed.username is not None or parsed.path or parsed.query or parsed.fragment or parsed.port == 0:
            raise ValueError("Expected a complete origin")
        port = "" if parsed.port in (None, 443 if parsed.scheme == "https" else 80) else ":" + str(parsed.port)
        if value != parsed.scheme + "://" + host + port:
            raise ValueError("Origin must be canonical")
        if value not in result:
            result.append(value)
    if not result:
        raise ValueError("No trusted origins")
    return result


def trusted_proxy_networks(raw):
    if not raw:
        return []
    result = []
    for value in raw.split(","):
        if not value or value != value.strip() or "/" not in value:
            raise ValueError("Trusted proxies require exact canonical CIDRs")
        network = ipaddress.ip_network(value, strict=True)
        if str(network) != value or network.prefixlen == 0:
            raise ValueError("Refuse wildcard or noncanonical trusted proxy")
        if value not in result:
            result.append(value)
    return result


FORWARD = re.compile(r"(?mi)^[ \t]*proxy_set_header[ \t]+(?:X-Forwarded-For|X-Forwarded-Host|X-Forwarded-Proto|X-Forwarded-Port|X-Forwarded-Prefix|X-Forwarded-Ssl|X-Real-IP|X-Spark-Client-IP|Forwarded|CF-Connecting-IP|True-Client-IP|X-User-ID)[ \t]+[^;\n]+;[ \t]*\n")
PASS = re.compile(r"(?m)^(?P<indent>[ \t]+)proxy_pass[ \t]+[^;\n]+;[ \t]*$")


def normalize_forwarding(block):
    # The gateway receives only the canonical connection IP. If the deployment
    # supplies trusted WAF CIDRs, nginx realip processes its forwarded chain first.
    # No caller-provided identity/header survives this boundary.
    protocols=re.findall(r'(?mi)^[ \t]*proxy_set_header[ \t]+X-Forwarded-Proto[ \t]+([^;\n]+);',block)
    # External-WAF generated servers declare https explicitly; that comes from
    # deployment settings, not the request. Other hosts use their local scheme.
    fixed_https=bool(protocols) and all(v.strip()=='https' for v in protocols)
    protocol='https' if fixed_https else '$scheme'
    port='443' if fixed_https else '$server_port'
    cleaned = FORWARD.sub("", block)
    count = len(re.findall(r"(?m)^[ \t]*proxy_pass\b", cleaned))
    def add(match):
        i=match.group("indent")
        fields=(
            "X-Forwarded-For $remote_addr", "X-Real-IP $remote_addr",
            "X-Spark-Client-IP $remote_addr", "X-Forwarded-Host $host",
            "X-Forwarded-Proto "+protocol, "X-Forwarded-Port "+port,
            'X-Forwarded-Prefix ""', 'X-Forwarded-Ssl ""',
            'Forwarded ""', 'CF-Connecting-IP ""', 'True-Client-IP ""', 'X-User-ID ""',
        )
        return "\n".join(i+"proxy_set_header "+field+";" for field in fields)+"\n"+match.group()
    output,n=PASS.subn(add,cleaned)
    if n != count:
        raise ValueError("Cannot normalize every proxy route")
    return output


def render(config, raw, proxy_cidrs=""):
    networks=trusted_proxy_networks(proxy_cidrs)
    # Eliminate existing generated mappings which trusted attacker-provided
    # forwarded host/protocol values. Explicit WAF-mode constants are retained.
    config=config.replace("default $http_x_forwarded_host;","default $host;").replace("default $http_x_forwarded_proto;","default $scheme;")
    config=config.replace("base-uri 'self'","base-uri 'none'")
    allowed = origins(raw)
    # Character classes avoid nginx string-escape ambiguity for PCRE punctuation.
    def literal(value):
        return "".join({"." : "[.]", "[" : "[[]", "]" : "[]]"}.get(c, c) for c in value)
    regex = "|".join(literal(o) for o in allowed)
    removed = MANAGED.sub("", config)
    if BEGIN in removed or END in removed:
        raise ValueError("Unexpected partial browser CORS marker")
    proxy_policy = "".join("    set_real_ip_from "+n+";\n" for n in networks)
    if networks:
        proxy_policy += "    real_ip_header X-Forwarded-For;\n    real_ip_recursive on;\n"
    managed = (
        "    " + BEGIN + "\n"
        + proxy_policy +
        "    if ($request_method = TRACE) { return 405; }\n"
        "    if ($uri ~* \"^/(graphql/v1|rest/v1/rpc/graphql)(/|$)\") { return 404; }\n"
        "    set $spark_sensitive_cache \"\";\n"
        "    if ($uri ~* \"^/(auth|rest|functions|graphql|realtime|storage)/v1(/|$)\") { set $spark_sensitive_cache \"no-store\"; }\n"
        "    if ($uri ~* \"^/storage/v1/object/public/avatars/\") { set $spark_sensitive_cache \"\"; }\n"
        "    add_header Cache-Control $spark_sensitive_cache always;\n"
        "    set $spark_browser_allowed_origin \"\";\n"
        f'    if ($http_origin ~ "^(?:{regex})$") {{ set $spark_browser_allowed_origin $http_origin; }}\n'
        f'    if ($http_origin !~ "^(?:{regex})?$") {{ return 403; }}\n'
        "    proxy_hide_header Access-Control-Allow-Origin;\n"
        "    add_header Access-Control-Allow-Origin $spark_browser_allowed_origin always;\n"
        "    add_header Vary Origin always;\n"
        "    set $spark_storage_context \"\";\n"
        "    if ($uri ~* \"^/(auth|rest|functions|graphql|realtime|storage)/v1(/|$)\") { set $spark_storage_context \"default-src 'none'; script-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'\"; }\n"
        "    if ($uri ~* \"^/storage/v1/object/upload/sign/portal-assets(/|$)\") { return 403; }\n"
        "    if ($uri ~* \"^/storage/v1/(object|render/image)/\") { set $spark_storage_context \"sandbox; default-src 'none'; script-src 'none'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'\"; }\n"
        "    add_header Content-Security-Policy $spark_storage_context always;\n"
        "    " + END + "\n"
    )
    covered = 0
    count = 0
    def add(match):
        nonlocal count, covered
        block = match.group()
        routes = len(API.findall(block))
        if not routes:
            return block
        # Competing overrides could bypass the managed response policy. Reject
        # unfamiliar custom configurations instead of silently weakening them.
        if re.search(r"(?mi)^[ \t]*(?:add_header\s+Access-Control-Allow-Origin\b|proxy_hide_header\b|proxy_pass_header\s+Access-Control-Allow-Origin\b)", block):
            raise ValueError("Conflicting custom CORS proxy directives")
        # Nginx add_header is inherited only when no location-level add_header
        # exists. Refuse custom Storage overrides that would drop the sandbox.
        for storage in re.finditer(r"(?ms)^[ \t]*location[^\n{]*/storage/v1[^\n{]*\{[^{}]*\}", block):
            if re.search(r"(?mi)^[ \t]*add_header\s+", storage.group()):
                raise ValueError("Storage location would override response context headers")
        if networks and re.search(r'(?mi)^[ \t]*(?:set_real_ip_from|real_ip_header|real_ip_recursive)\b',block):
            raise ValueError('Conflicting custom trusted proxy configuration')
        block=normalize_forwarding(block)
        count += 1
        covered += routes
        start = block.index("\n") + 1
        return block[:start] + managed + block[start:]
    output = SERVER.sub(add, removed)
    if not count or covered != len(API.findall(removed)):
        raise ValueError("Could not cover every generated API server")
    return output, count


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("site", type=Path)
    parser.add_argument("origins")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--trusted-proxies", default="")
    options = parser.parse_args()
    original = options.site.read_text(encoding="utf-8")
    new, count = render(original, options.origins, options.trusted_proxies)
    if options.check:
        if original != new:
            raise SystemExit("REFUSED: Spark browser CORS boundary is missing or stale")
    elif original != new:
        options.site.write_text(new, encoding="utf-8")
    print("SPARK_BROWSER_CORS_SERVERS=" + str(count))


if __name__ == "__main__":
    main()

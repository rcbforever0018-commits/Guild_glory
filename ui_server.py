#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
BATTLE ROYAL — Squad Control
Local web dashboard for battle_royal/main.py

Run:
    python3 ui_server.py                # http://127.0.0.1:8088
    python3 ui_server.py --host 0.0.0.0 --port 8088

Features:
    • Accounts      — add / remove / change region (accounts.json)
    • Clan Join     — BD + IND /RequestJoinClan, guild preview
    • Match Control — start / stop BR match workers, live status, console
"""

import argparse
import asyncio
import json
import os
import socket
import sys
import time
import traceback
import uuid
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

from aiohttp import web
import aiohttp

import main as bot

WEB_DIR = BASE_DIR / "web"
ACCOUNTS_FILE = BASE_DIR / "accounts.json"
BACKUP_DIR = BASE_DIR / "backups"

REGION_HOSTS = {
    "BD":  "https://clientbp.ppmainecoonghj.com",
    "IND": "https://client.ind.freefiremobile.com",
}
TEAM_SIZE = int(getattr(bot, "TEAM_SIZE", 4) or 4)

JOBS = {"clan": None, "match": None}


# ═══════════════════════════ ACCOUNTS ═══════════════════════════
def read_accounts():
    try:
        data = json.loads(ACCOUNTS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except FileNotFoundError:
        return []
    except Exception:
        return []


def write_accounts(entries):
    BACKUP_DIR.mkdir(exist_ok=True)
    if ACCOUNTS_FILE.exists():
        try:
            stamp = time.strftime("%Y%m%d-%H%M%S")
            (BACKUP_DIR / f"accounts-{stamp}.json").write_bytes(
                ACCOUNTS_FILE.read_bytes())
            backups = sorted(BACKUP_DIR.glob("accounts-*.json"))
            for old in backups[:-20]:
                old.unlink(missing_ok=True)
        except Exception:
            pass
    tmp = ACCOUNTS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(entries, indent=2), encoding="utf-8")
    os.replace(tmp, ACCOUNTS_FILE)


def account_key(acc):
    if not isinstance(acc, dict):
        return ""
    uid = str(acc.get("uid") or acc.get("account_id") or "").strip()
    if uid:
        return uid
    token = str(acc.get("token") or "").strip()
    return f"token:{token[:12]}" if token else ""


def find_account(entries, key):
    for i, acc in enumerate(entries):
        if account_key(acc) == key:
            return i, acc
    return -1, None


def public_accounts():
    out = []
    for acc in read_accounts():
        key = account_key(acc)
        if not key:
            continue
        uid = str(acc.get("uid") or acc.get("account_id") or "").strip()
        out.append({
            "key": key,
            "uid": uid or key,
            "region": str(acc.get("region") or "IND").upper(),
            "has_password": bool(acc.get("password")),
            "has_token": bool(acc.get("token")),
        })
    return out


def usable_entries(keys=None):
    """accounts.json entries that can actually log in, optionally filtered."""
    wanted = set(keys or [])
    out = []
    for acc in read_accounts():
        key = account_key(acc)
        if not key:
            continue
        if wanted and key not in wanted:
            continue
        if acc.get("token") or (acc.get("uid") and acc.get("password")):
            out.append(acc)
    return out


def prepare_cache(acc, region):
    """Drop a cached session when it belongs to another region."""
    uid = str(acc.get("uid") or "").strip()
    token = str(acc.get("token") or "").strip()
    candidates = []
    if uid:
        candidates.append(uid)
    if token:
        candidates.append(f"tok_{token[:20]}")
    for key in candidates:
        try:
            cached = bot.cache_get(key)
            if cached and str(cached.get("region") or "").upper() != region:
                bot.cache_invalidate(key)
        except Exception:
            pass


async def login_account(acc, region):
    prepare_cache(acc, region)
    token = str(acc.get("token") or "").strip()
    if token:
        return await bot.process_account_token(token, region)
    uid = str(acc.get("uid") or "").strip()
    password = str(acc.get("password") or "")
    if not uid or not password:
        return None
    return await bot.process_account_uid_pass(uid, password, region)


# ═══════════════════════════ JOBS ═══════════════════════════
def new_job(kind, region, clan_id="", items=None):
    return {
        "id": uuid.uuid4().hex[:8],
        "kind": kind,
        "status": "running",
        "region": region,
        "clan_id": str(clan_id or ""),
        "started_at": time.time(),
        "finished_at": None,
        "guild": None,
        "error": None,
        "items": items or {},
        "task": None,
    }


def job_public(job):
    if not job:
        return None
    items = list(job.get("items", {}).values())
    total = len(items)
    done = sum(1 for i in items if i.get("status") in ("joined", "failed", "skipped", "stopped"))
    ok = sum(1 for i in items if i.get("status") == "joined")
    fail = sum(1 for i in items if i.get("status") == "failed")
    return {
        "id": job["id"],
        "kind": job["kind"],
        "status": job["status"],
        "region": job.get("region"),
        "clan_id": job.get("clan_id"),
        "started_at": job.get("started_at"),
        "finished_at": job.get("finished_at"),
        "guild": job.get("guild"),
        "error": job.get("error"),
        "items": items,
        "progress": {"total": total, "done": done, "ok": ok, "failed": fail},
    }


def add_item(job, key, uid, status="pending", message=""):
    job["items"][key] = {
        "key": key,
        "uid": uid,
        "status": status,
        "message": message,
        "ts": time.time(),
    }


def set_item(job, key, status=None, message=None):
    item = job["items"].get(key)
    if not item:
        return
    if status is not None:
        item["status"] = status
    if message is not None:
        item["message"] = message
    item["ts"] = time.time()


async def run_clan_job(job, entries, clan_id, region):
    try:
        bot.print_info(
            f"[UI] Clan join started | region={region} | clan={clan_id} | "
            f"{len(entries)} account(s)")
        try:
            info = await bot.get_guild_info(clan_id, region)
            if info:
                job["guild"] = info
        except Exception as exc:
            bot.print_warning(f"[UI] Guild preview failed: {exc}")

        for idx, acc in enumerate(entries, 1):
            if job.get("_stop"):
                break
            key = account_key(acc)
            uid = str(acc.get("uid") or acc.get("account_id") or key)
            set_item(job, key, "login", f"Logging in ({idx}/{len(entries)})...")
            try:
                ad = await login_account(acc, region)
            except Exception as exc:
                set_item(job, key, "failed", f"Login error: {exc}")
                continue
            if not ad or ad == "BANNED":
                set_item(job, key, "failed",
                         "BANNED" if ad == "BANNED" else "Login failed")
                continue
            if not ad.get("token"):
                set_item(job, key, "failed", "No session token")
                continue
            ad["region"] = region
            set_item(job, key, "joining", f"Joining clan {clan_id}...")
            try:
                ok = await bot.join_clan(
                    ad["token"], clan_id, region_override=region)
            except Exception as exc:
                set_item(job, key, "failed", f"Join error: {exc}")
                continue
            if ok:
                set_item(job, key, "joined", f"Joined clan {clan_id}")
                bot.print_success(f"[UI] {uid} -> clan {clan_id} ({region})")
            else:
                set_item(job, key, "failed",
                         "Rejected / already in a clan")
                bot.print_warning(f"[UI] {uid} join rejected ({region})")
            try:
                bot.bot_state.update_status(
                    str(ad.get("account_id") or uid), "READY")
            except Exception:
                pass
            await asyncio.sleep(0.45)

        for key, item in job["items"].items():
            if item["status"] in ("pending", "login", "joining"):
                set_item(job, key, "stopped", "Stopped")
        job["status"] = "stopped" if job.get("_stop") else "done"
        job["finished_at"] = time.time()
        p = job_public(job)["progress"]
        bot.print_info(
            f"[UI] Clan join {job['status']} | {p['ok']}/{p['total']} joined")
    except asyncio.CancelledError:
        job["status"] = "stopped"
        job["finished_at"] = time.time()
        for key, item in job["items"].items():
            if item["status"] in ("pending", "login", "joining"):
                set_item(job, key, "stopped", "Stopped")
        raise
    except Exception as exc:
        job["status"] = "error"
        job["error"] = str(exc)
        job["finished_at"] = time.time()
        bot.print_error(f"[UI] Clan job crashed: {exc}")
        traceback.print_exc()


async def run_match_job(job, entries, region, clan_id):
    tasks = []
    try:
        bot.print_info(
            f"[UI] Match start | region={region} | clan={clan_id or '-'} | "
            f"{len(entries)} account(s)")
        squads = [entries[i:i + TEAM_SIZE]
                  for i in range(0, len(entries), TEAM_SIZE)]
        job["squads"] = len(squads)
        for gi, chunk in enumerate(squads):
            try:
                grp = bot.TeamGroup(gi, size=len(chunk))
                bot._TEAM_REGISTRY[gi] = grp
            except Exception:
                grp = None
            for acc in chunk:
                key = account_key(acc)
                uid = str(acc.get("uid") or "").strip()
                token = str(acc.get("token") or "").strip()
                try:
                    if token:
                        coro = bot.account_loop_token(
                            token, grp, region, clan_id or None)
                    else:
                        coro = bot.account_loop_guest(
                            uid, acc.get("password", ""), grp, region,
                            clan_id or None)
                    task = asyncio.create_task(coro)
                    bot.bot_state.account_workers[key] = task
                    tasks.append(task)
                    set_item(job, key, "running", "Worker started")
                except Exception as exc:
                    set_item(job, key, "failed", f"Start error: {exc}")
                await asyncio.sleep(0.35)
        job["_tasks"] = tasks

        while tasks:
            if job.get("_stop"):
                break
            await asyncio.sleep(2.0)
            if all(t.done() for t in tasks):
                break
        if job.get("_stop"):
            job["status"] = "stopped"
        else:
            job["status"] = "done"
    except asyncio.CancelledError:
        job["status"] = "stopped"
        raise
    except Exception as exc:
        job["status"] = "error"
        job["error"] = str(exc)
        bot.print_error(f"[UI] Match job crashed: {exc}")
        traceback.print_exc()
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        try:
            bot.bot_state.account_workers.clear()
        except Exception:
            pass
        for item in job["items"].values():
            if item["status"] in ("pending", "starting", "running"):
                set_item(job, item["key"], "stopped", "Stopped")
        job["finished_at"] = time.time()
        bot.print_info(f"[UI] Match session {job['status']}")


# ═══════════════════════════ HTTP ═══════════════════════════
def json_error(message, status=400):
    return web.json_response({"ok": False, "error": message}, status=status)


def valid_region(value):
    return str(value or "").upper() if str(value or "").upper() in REGION_HOSTS else None


# ═══════════════════════════ SESSIONS / GLORY ═══════════════════════════
GLORY_API = "https://requirements-ten.vercel.app/clan_members"


def session_accounts():
    """Logged-in accounts that can provide a JWT for the glory API."""
    found = {}

    def add(ad):
        if not isinstance(ad, dict):
            return
        aid = str(ad.get("account_id") or "").strip()
        if not aid or aid in found or not ad.get("token"):
            return
        found[aid] = {
            "key": aid,
            "uid": aid,
            "login_uid": str(ad.get("auth_uid") or ""),
            "nickname": ad.get("nickname") or f"Player_{aid}",
            "region": str(ad.get("region") or "?").upper(),
        }

    try:
        for ad in bot.bot_state.account_credentials.values():
            add(ad)
    except Exception:
        pass

    # sessions from the disk cache survive a dashboard restart
    try:
        path = Path(getattr(bot, "TOKEN_CACHE_FILE",
                            str(BASE_DIR / "token_cache.json")))
        if path.is_file():
            cache = json.loads(path.read_text(encoding="utf-8"))
            now = time.time()
            ttl = float(getattr(bot, "TOKEN_CACHE_TTL", 4500) or 4500)
            for ad in cache.values():
                if isinstance(ad, dict) and now - float(ad.get("cached_at") or 0) <= ttl:
                    add(ad)
    except Exception:
        pass

    return list(found.values())


def resolve_session_tokens(key):
    """Return candidate (label, token) pairs for a logged-in account."""
    key = str(key or "").strip()
    if not key:
        return []
    ad = None
    try:
        ad = bot.bot_state.account_credentials.get(key)
        if not ad:
            for cand in bot.bot_state.account_credentials.values():
                if str(cand.get("account_id")) == key or \
                   str(cand.get("auth_uid")) == key:
                    ad = cand
                    break
    except Exception:
        ad = None
    if not ad:
        try:
            ad = bot.cache_get(key)
        except Exception:
            ad = None
    if not isinstance(ad, dict):
        return []

    out = []
    for label, field in (("jwt", "token"), ("access", "access_token")):
        value = str(ad.get(field) or "").strip()
        if value and all(value != t for _, t in out):
            out.append((label, value))
    return out


def known_identities():
    ids, nicks = set(), set()
    try:
        for acc in bot.bot_state.accounts.values():
            for field in ("uid", "auth_uid"):
                value = str(acc.get(field) or "").strip()
                if value:
                    ids.add(value)
            nick = str(acc.get("nickname") or "").strip().lower()
            if nick:
                nicks.add(nick)
    except Exception:
        pass
    for acc in read_accounts():
        if isinstance(acc, dict) and acc.get("account_id"):
            ids.add(str(acc["account_id"]))
    return ids, nicks


def _first_value(obj, keys):
    for key in keys:
        if key in obj:
            value = obj.get(key)
            if value not in (None, "", [], {}):
                return value
    return None


def _to_int(value):
    try:
        if isinstance(value, bool):
            return int(value)
        if isinstance(value, (int, float)):
            return int(value)
        text = str(value).strip().replace(",", "")
        return int(float(text)) if text else None
    except Exception:
        return None


def extract_member_list(payload):
    if isinstance(payload, list):
        return payload
    if not isinstance(payload, dict):
        return []

    list_keys = ("members", "clan_members", "players", "list", "items",
                 "result", "data", "rows", "records")

    def walk(obj, depth=0):
        if depth > 3:
            return None
        for key in list_keys:
            value = obj.get(key)
            if isinstance(value, list):
                return value
        for value in obj.values():
            if isinstance(value, dict):
                found = walk(value, depth + 1)
                if found is not None:
                    return found
        return None

    found = walk(payload)
    return found if found is not None else []


def _flatten_member(member):
    """Pull nested player/profile objects up into one flat dict."""
    flat = dict(member)
    for key in ("player", "user", "profile", "member", "account", "info",
                "player_info", "guild_member"):
        nested = member.get(key)
        if isinstance(nested, dict):
            for sub_key, value in nested.items():
                flat.setdefault(sub_key, value)
    return flat


def normalize_members(payload):
    ids, nicks = known_identities()
    rows = []
    for raw_member in extract_member_list(payload):
        if not isinstance(raw_member, dict):
            continue
        member = _flatten_member(raw_member)
        uid = _first_value(member, (
            "uid", "account_id", "player_id", "game_id", "user_id", "id",
            "open_id"))
        nick = _first_value(member, (
            "nickname", "nick", "name", "ign", "player_name", "username",
            "in_game_name", "display_name"))
        glory = _to_int(_first_value(member, (
            "glory", "glory_points", "glory_point", "guild_glory",
            "total_glory", "contribution", "points", "activity",
            "activity_points", "score")))
        level = _to_int(_first_value(member, (
            "level", "player_level", "lvl")))
        role = _first_value(member, (
            "role", "rank", "position", "guild_rank", "title",
            "member_type", "designation"))

        uid_text = str(uid).strip() if uid is not None else ""
        nick_text = str(nick).strip() if nick is not None else ""
        mine = bool(uid_text and uid_text in ids) or bool(
            nick_text and nick_text.lower() in nicks)
        rows.append({
            "uid": uid_text,
            "nickname": nick_text or (f"UID {uid_text}" if uid_text else "Unknown"),
            "glory": glory,
            "level": level,
            "role": str(role).strip() if role not in (None, "") else "",
            "mine": mine,
            "raw": raw_member,
        })

    rows.sort(key=lambda r: (
        r["glory"] is None, -(r["glory"] or 0), r["nickname"].lower()))
    for index, row in enumerate(rows, 1):
        row["rank"] = index

    glories = [r["glory"] for r in rows if r["glory"] is not None]
    summary = {
        "count": len(rows),
        "with_glory": len(glories),
        "total_glory": sum(glories),
        "avg_glory": round(sum(glories) / len(glories), 1) if glories else 0,
        "max_glory": max(glories) if glories else 0,
        "zero_glory": sum(1 for g in glories if g == 0),
        "mine": sum(1 for r in rows if r["mine"]),
    }
    return rows, summary


async def glory_api_call(token, clan_id, region):
    timeout = aiohttp.ClientTimeout(total=25)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.post(GLORY_API, json={
            "token": token,
            "clan_id": int(clan_id),
            "region": region,
        }) as resp:
            text = await resp.text()
            status = resp.status
    try:
        payload = json.loads(text)
    except Exception:
        payload = {"message": text[:2000]}
    return status, payload


async def api_glory_members(request):
    data = await request.json()
    clan_id = str(data.get("clan_id") or "").strip()
    region = valid_region(data.get("region"))
    token = str(data.get("token") or "").strip()
    account_key = str(data.get("account_key") or "").strip()

    if not clan_id.isdigit():
        return json_error("Clan UID must be numeric")
    if not region:
        return json_error("Region must be BD or IND")

    if token:
        candidates = [("paste", token)]
        source = "paste"
    elif account_key:
        candidates = resolve_session_tokens(account_key)
        source = "session"
        if not candidates:
            return json_error(
                "Session token not found — login that account first", 404)
    else:
        return json_error("Token required — pick a session or paste a JWT")

    last_status, last_payload, used = None, None, ""
    for label, candidate in candidates:
        try:
            last_status, last_payload = await glory_api_call(
                candidate, clan_id, region)
        except Exception as exc:
            last_status, last_payload = None, {"message": str(exc)}
        used = label
        failed = (last_status is None or last_status >= 400 or
                  (isinstance(last_payload, dict) and
                   last_payload.get("success") is False))
        if not failed:
            break

    if last_status is None or last_status >= 400 or \
       (isinstance(last_payload, dict) and last_payload.get("success") is False):
        message = ""
        if isinstance(last_payload, dict):
            message = str(last_payload.get("message") or
                          last_payload.get("error") or "")
        return web.json_response({
            "ok": False,
            "error": message or f"Glory API HTTP {last_status}",
            "raw": last_payload,
            "status": last_status,
        }, status=502)

    members, summary = normalize_members(last_payload)
    bot.print_info(
        f"[UI] Glory fetched | clan {clan_id} | {region} | "
        f"{len(members)} member(s) | token={used}")
    return web.json_response({
        "ok": True,
        "members": members,
        "summary": summary,
        "raw": last_payload,
        "source": source,
        "token_kind": used,
        "clan_id": clan_id,
        "region": region,
    })


async def api_state(request):
    try:
        after = float(request.query.get("after") or 0)
    except ValueError:
        after = 0
    logs = [l for l in bot.bot_state.logs if float(l.get("t") or 0) > after]
    logs = logs[-250:]

    live = []
    try:
        for acc in bot.bot_state.accounts.values():
            live.append({
                "uid": str(acc.get("uid")),
                "auth_uid": str(acc.get("auth_uid") or ""),
                "nickname": acc.get("nickname") or "?",
                "region": acc.get("region") or "?",
                "level": acc.get("level") or 1,
                "exp": acc.get("exp") or 0,
                "gained_exp": acc.get("gained_exp") or 0,
                "status": acc.get("status") or "OFFLINE",
                "matches": acc.get("matches") or 0,
            })
    except Exception:
        pass

    accounts = public_accounts()
    match_job = JOBS.get("match")
    clan_job = JOBS.get("clan")
    return web.json_response({
        "ok": True,
        "accounts": accounts,
        "stats": {
            "total": len(accounts),
            "bd": sum(1 for a in accounts if a["region"] == "BD"),
            "ind": sum(1 for a in accounts if a["region"] == "IND"),
            "online": sum(1 for a in live if a["status"] not in ("OFFLINE", "ERROR")),
            "matches": int(getattr(bot.bot_state, "total_matches", 0) or 0),
        },
        "regions": REGION_HOSTS,
        "sessions": session_accounts(),
        "match": job_public(match_job),
        "clan": job_public(clan_job),
        "live": live,
        "logs": logs,
        "now": time.time(),
    })


async def api_accounts_add(request):
    data = await request.json()
    uid = str(data.get("uid") or "").strip()
    password = str(data.get("password") or "")
    region = valid_region(data.get("region"))
    if not uid:
        return json_error("UID required")
    if not uid.isdigit():
        return json_error("UID must be numeric")
    if not password:
        return json_error("Password required")
    if not region:
        return json_error("Region must be BD or IND")

    entries = read_accounts()
    idx, existing = find_account(entries, uid)
    if existing is not None:
        existing["password"] = password
        existing["region"] = region
        existing.pop("token", None)
        msg = f"Account {uid} updated"
    else:
        entries.append({"uid": uid, "password": password, "region": region})
        msg = f"Account {uid} added"
    write_accounts(entries)
    bot.print_success(f"[UI] {msg}")
    return web.json_response({"ok": True, "message": msg})


async def api_accounts_update(request):
    data = await request.json()
    key = str(data.get("key") or "").strip()
    region = valid_region(data.get("region"))
    password = data.get("password")
    entries = read_accounts()
    idx, acc = find_account(entries, key)
    if acc is None:
        return json_error("Account not found", 404)
    if region:
        acc["region"] = region
    if password:
        acc["password"] = str(password)
        acc.pop("token", None)
    write_accounts(entries)
    return web.json_response({"ok": True})


async def api_accounts_delete(request):
    data = await request.json()
    key = str(data.get("key") or "").strip()
    entries = read_accounts()
    idx, acc = find_account(entries, key)
    if acc is None:
        return json_error("Account not found", 404)
    entries.pop(idx)
    write_accounts(entries)
    bot.print_warning(f"[UI] Account {key} removed")
    return web.json_response({"ok": True})


async def api_clan_preview(request):
    data = await request.json()
    clan_id = str(data.get("clan_id") or "").strip()
    region = valid_region(data.get("region"))
    if not clan_id.isdigit():
        return json_error("Clan UID must be numeric")
    if not region:
        return json_error("Region must be BD or IND")
    info = await bot.get_guild_info(clan_id, region)
    if not info:
        return web.json_response({
            "ok": False,
            "error": "Guild not found or server did not respond",
        }, status=404)
    return web.json_response({"ok": True, "guild": info})


async def api_clan_join(request):
    data = await request.json()
    clan_id = str(data.get("clan_id") or "").strip()
    region = valid_region(data.get("region"))
    if not clan_id.isdigit():
        return json_error("Clan UID must be numeric")
    if not region:
        return json_error("Region must be BD or IND")
    if JOBS["clan"] and JOBS["clan"]["status"] == "running":
        return json_error("A clan join job is already running", 409)
    if JOBS["match"] and JOBS["match"]["status"] == "running":
        return json_error("Stop the match session first", 409)

    entries = usable_entries()
    if not entries:
        return json_error("No usable accounts in accounts.json", 404)

    job = new_job("clan", region, clan_id)
    for acc in entries:
        key = account_key(acc)
        uid = str(acc.get("uid") or acc.get("account_id") or key)
        add_item(job, key, uid)
    JOBS["clan"] = job
    job["task"] = asyncio.create_task(run_clan_job(job, entries, clan_id, region))
    return web.json_response({"ok": True, "job": job_public(job)})


async def api_clan_stop(request):
    job = JOBS.get("clan")
    if not job or job["status"] != "running":
        return web.json_response({"ok": True})
    job["_stop"] = True
    task = job.get("task")
    if task and not task.done():
        task.cancel()
    return web.json_response({"ok": True})


async def api_match_start(request):
    data = await request.json()
    region = valid_region(data.get("region"))
    clan_id = str(data.get("clan_id") or "").strip()
    keys = data.get("keys")
    if not region:
        return json_error("Region must be BD or IND")
    if clan_id and not clan_id.isdigit():
        return json_error("Clan UID must be numeric")
    if keys is not None and not isinstance(keys, list):
        return json_error("keys must be a list")
    if keys == []:
        return json_error("Select at least one account")
    if JOBS["match"] and JOBS["match"]["status"] == "running":
        return json_error("Match session already running", 409)
    if JOBS["clan"] and JOBS["clan"]["status"] == "running":
        return json_error("Clan join is running — wait for it to finish", 409)

    entries = usable_entries(keys)
    if not entries:
        return json_error("No usable accounts selected", 404)
    if len(entries) < TEAM_SIZE:
        bot.print_warning(
            f"[UI] Only {len(entries)} account(s) — squads of {TEAM_SIZE} "
            "may not fill")

    for acc in entries:
        prepare_cache(acc, region)

    job = new_job("match", region, clan_id)
    for acc in entries:
        key = account_key(acc)
        uid = str(acc.get("uid") or acc.get("account_id") or key)
        add_item(job, key, uid, "starting", "Starting worker...")
    JOBS["match"] = job
    job["task"] = asyncio.create_task(run_match_job(job, entries, region, clan_id))
    return web.json_response({"ok": True, "job": job_public(job)})


async def api_match_stop(request):
    job = JOBS.get("match")
    if not job or job["status"] != "running":
        return web.json_response({"ok": True})
    job["_stop"] = True
    for task in job.get("_tasks", []):
        if not task.done():
            task.cancel()
    return web.json_response({"ok": True})


async def api_logs_clear(request):
    bot.bot_state.logs.clear()
    return web.json_response({"ok": True})


# ═══════════════════════════ APP ═══════════════════════════
async def index(request):
    resp = web.FileResponse(WEB_DIR / "index.html")
    resp.headers["Cache-Control"] = "no-store"
    return resp


async def on_startup(app):
    if not ACCOUNTS_FILE.exists():
        ACCOUNTS_FILE.write_text("[]", encoding="utf-8")
    bot.print_info("[UI] Squad Control dashboard online")


async def on_cleanup(app):
    for kind in ("clan", "match"):
        job = JOBS.get(kind)
        if job and job.get("task") and not job["task"].done():
            job["task"].cancel()
            try:
                await job["task"]
            except Exception:
                pass
    try:
        await bot.client.aclose()
    except Exception:
        pass


def build_app():
    app = web.Application(client_max_size=2 * 1024 * 1024)
    app.router.add_get("/", index)
    app.router.add_get("/api/state", api_state)
    app.router.add_post("/api/accounts/add", api_accounts_add)
    app.router.add_post("/api/accounts/update", api_accounts_update)
    app.router.add_post("/api/accounts/delete", api_accounts_delete)
    app.router.add_post("/api/clan/preview", api_clan_preview)
    app.router.add_post("/api/clan/join", api_clan_join)
    app.router.add_post("/api/clan/stop", api_clan_stop)
    app.router.add_post("/api/glory/members", api_glory_members)
    app.router.add_post("/api/match/start", api_match_start)
    app.router.add_post("/api/match/stop", api_match_stop)
    app.router.add_post("/api/logs/clear", api_logs_clear)
    app.router.add_static("/static/", WEB_DIR, show_index=False)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def port_free(host, port):
    bind_host = "0.0.0.0" if host in ("", "0.0.0.0", "::") else host
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((bind_host, port))
            return True
        except OSError:
            return False


def main():
    parser = argparse.ArgumentParser(description="Battle Royal Squad Control UI")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8088)
    args = parser.parse_args()

    if not (WEB_DIR / "index.html").is_file():
        print(f"[!] Missing UI files in {WEB_DIR}")
        raise SystemExit(1)

    port = args.port
    if not port_free(args.host, port):
        for candidate in range(port + 1, port + 21):
            if port_free(args.host, candidate):
                print(f"[!] Port {port} is busy — using {candidate} instead")
                port = candidate
                break
        else:
            print(f"[!] Ports {args.port}-{args.port + 20} are all busy")
            raise SystemExit(1)

    print("═" * 58)
    print("  BATTLE ROYAL — SQUAD CONTROL")
    print(f"  http://{args.host}:{port}")
    print("═" * 58)
    web.run_app(build_app(), host=args.host, port=port,
                print=lambda *a, **k: None)


if __name__ == "__main__":
    main()

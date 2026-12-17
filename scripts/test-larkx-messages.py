#!/usr/bin/env python3
"""Offline contract test. Only the synthetic backend sees messages, never Feishu."""
import argparse
import base64
import contextlib
import json
import os
from pathlib import Path
import queue
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import HTTPError
from urllib.request import build_opener, ProxyHandler, Request

CHATS = {"6001": ("dm", "离线测试联系人"), "6002": ("group", "离线测试群"),
         "6003": ("group", "离线只读群")}


def offline_plugin():
    def deny_network(event, args):
        if event.startswith("socket.") and not ((event=="socket.__new__" and args[1]==socket.AF_UNIX) or
                (args and getattr(args[0], "family", None)==socket.AF_UNIX)):
            raise RuntimeError("Offline fixture must not use the network")

    sys.addaudithook(deny_network)
    sys.path.insert(0, str(Path.cwd() / "src"))
    from larkx_persona import main, connector
    connector.RESTORE_RETRY_SECONDS = 1
    from larkx_persona.fixture import FixtureBackend, ME, _message

    class Echo(FixtureBackend):
        def __init__(self):
            super().__init__()
            self.pending = queue.Queue()

        def restore(self, saved):
            if saved != self.login_finish()[1]:
                raise self.Expired()
            if Path("expired").exists():
                raise self.Expired()
            if Path("offline").exists():
                raise ConnectionError("offline")
            return super().restore(saved)

        def listen(self, on_message, on_link, stop):
            for chat, (kind, name) in CHATS.items():
                on_message(_message("start" + chat, chat, kind, 58, "u_a", name + " · 仅本机回声测试"))
            on_link("up")
            while not stop.is_set():
                try:
                    on_message(self.pending.get(timeout=.1))
                except queue.Empty:
                    continue

        def history(self, chat, positions):
            return [dict(_message("old"+chat+str(p), chat, CHATS[chat][0], p, "u_a", "历史记录 " + str(p)),
                         at=time.time() - 7200 + p)
                    for p in positions if 0 < p < 58]

        def react(self, mid, key):
            assert key not in self.owner_reacted.get(mid, [])
            self.owner_reacted[mid] = [key]

        def unreact(self, mid, key):
            self.owner_reacted[mid].remove(key)

        def reaction_counts(self, ids, mine=None):
            if mine is not None:
                mine.update(self.owner_reactions(ids))
            return {mid: {key: 1 for key in self.owner_reacted.get(mid, [])} for mid in ids}

        def outbound_chat(self, chat):
            if chat == "6003":
                return {"scope": "unknown"}
            kind, name = CHATS[chat]
            return {"scope": "owner_dm" if kind == "dm" else "group", "name": name}

        def chat_info(self, chat):
            return {"name": CHATS[chat][1], "last_position": 0}

        def user_name(self, user, chat):
            return "离线测试联系人"

        def send_media(self, chat, uploaded, root):
            assert chat=="6001" and uploaded["name"]=="hello.txt"
            assert not Path("sent-media").exists()
            Path("sent-media").touch()
            return "media-test"

        def send(self, chat, text, root, mentions=(), **kwargs):
            assert chat in CHATS and not mentions
            assert root is None or root == "start" + chat
            with open("dispatches", "a") as log:
                log.write(chat + (":" + root if root else "") + "\n")
            if text == "[unknown]":
                return None
            pos = time.time_ns() // 1000
            for i, (sender, body) in enumerate(((ME, text), ("u_a", "离线回声 · " + text))):
                msg = _message(str(pos+i), chat, CHATS[chat][0], pos+i, sender, body)
                msg["at"] = time.time() + i * .01
                self.pending.put(msg)
            return str(pos)

    main.make_backend = lambda *_: Echo()
    if "--qr" not in sys.argv:
        main.Connector._load_credentials = lambda self: self.backend.login_finish()[1]
    main.main()


def stage(root, upstream, port, qr):
    pkg = root / "fixture"
    pkg.mkdir()
    shutil.copytree(upstream / "src", pkg / "src", ignore=shutil.ignore_patterns("__pycache__"))
    manifest = json.loads((upstream / "persona-extension.json").read_text())
    assert manifest["id"] == "larkx"
    manifest["contributes"]["connectors"][0]["name"] = "飞书 · 离线测试"
    manifest["runtime"].update(command="echo", args=["--fixture"])
    if qr:
        manifest["runtime"]["args"].append("--qr")
        manifest["contributes"]["connectors"][0]["name"] = "离线扫码演示（模拟确认）"
    (pkg / "persona-extension.json").write_text(json.dumps(manifest))
    shutil.copyfile(__file__, pkg / "echo")
    (pkg / "echo").chmod(0o700)

    # Provision only the two synthetic test options produced by upstream prepare.
    sys.path.insert(0, str(pkg / "src"))
    from larkx_persona import transport
    from larkx_persona.fixture import ME
    from types import SimpleNamespace
    backend = SimpleNamespace(outbound_chat=lambda chat: {"scope": "group" if CHATS[chat][0] == "group" else "owner_dm"})
    owner = SimpleNamespace(_signed_in=True, _account_id=ME, backend=backend)
    bindings = {}
    for chat in ("6001", "6002"):
        plan = transport.prepare(owner, {"text": "test", "target": chat, "channel": "larkx"})
        assert not plan["options"][0].get("disabled")
        bindings[chat] = plan["options"][0]["option_key"]
    cfg = {"listen": "127.0.0.1:" + str(port), "data_dir": str(root / "db"),
           "node": {"enabled": False}, "push": {"disabled": True},
           "extensions": [{"enabled": True, "dir": str(pkg), "connector": "larkx",
                           "outbound_bindings": bindings}]}
    if qr:
        cfg["extensions"][0].pop("outbound_bindings")
        cfg["extensions"][0]["structured_qr"] = True
    (root / "config.yaml").write_text(json.dumps(cfg))


def run(root, binary, port, preview, qr):
    url = "http://127.0.0.1:" + str(port)
    opener = build_opener(ProxyHandler({}))

    def api(route, body=None, key=None, status=200, local=True):
        headers = {"Content-Type": "application/json", "X-Lifeagent-Admin": "1"}
        if not local:
            headers["X-Forwarded-For"] = "192.0.2.1"
        if key:
            headers["Idempotency-Key"] = key
        data = json.dumps(body).encode() if body is not None else None
        try:
            response = opener.open(Request(url + "/api/" + route, data, headers), timeout=5)
        except HTTPError as e:
            response = e
        with response:
            raw = response.read()
            assert response.status == status, (route, response.status, raw[:300])
            return json.loads(raw) if raw else None

    def wait_for(fn):
        for _ in range(150):
            if proc.poll() is not None:
                raise RuntimeError("hub exited")
            try:
                result = fn()
                if result:
                    return result
            except OSError:
                pass
            time.sleep(.1)
        raise RuntimeError(("timed out", api("connections")))

    @contextlib.contextmanager
    def hub(login="available"):
        nonlocal proc
        proc = subprocess.Popen([binary, "-config", "config.yaml"], cwd=root,
                                env={"PATH": os.environ["PATH"], "HOME": str(root)})
        try:
            if qr:
                wait_for(lambda: any(c["name"] == "离线扫码演示（模拟确认）" and c.get("login") == login
                                     for c in api("connections")))
            else:
                wait_for(lambda: any(c["name"] == "飞书 · 离线测试" and c["can_send"]
                                     for c in api("connections")))
            yield
        finally:
            proc.terminate()
            proc.wait(timeout=15)

    def conversations():
        rows = api("conversations?view=all") or []
        return {base64.urlsafe_b64decode(c["id"].split(":")[-1]+"==").decode(): c
                for c in rows} if len(rows) == 3 else None

    proc = None
    with hub():
        if preview:
            print(url + "/#/messages  (offline only)", flush=True)
            proc.wait()
            return
        if qr:
            base = "connections/extension:larkx:larkx/"
            assert api("sources")[0]["can_login"]
            first = api(base + "login", {})
            assert base64.b64decode(first["png"]).startswith(b"\x89PNG") and "url" not in first
            second = api(base + "login", {})
            assert second["flow"] != first["flow"]
            api(base + "cancel", {"flow": first["flow"]})
            api(base + "poll", {"flow": first["flow"]}, status=400)
            api(base + "cancel", {"flow": second["flow"]})
            api(base + "poll", {"flow": second["flow"]}, status=400)
            current = api(base + "login", {})
            for _ in range(2):
                time.sleep(current["interval"]+.1)
                current = api(base + "poll", {"flow": current["flow"]})
            assert current["done"]
            wait_for(lambda: api("connections")[0].get("login") == "signed_in")
            assert not api("sources")[0].get("can_login")
            assert api("sources")[0]["manual_send"] and api("connections")[0]["can_send"]
            api("sources", status=403, local=False)
            # The default manual path must not grant background sends.
            chats = wait_for(conversations)
            assert not any(c["can_send"] for c in chats.values())
            routes = {chat: "conversations/" + c["id"] for chat, c in chats.items()}
            preflight = lambda chat: routes[chat] + "/prepare-send"
            api(preflight("6003"), {}, status=422)
            api(preflight("6001"), {}, status=403, local=False)
            dm = api(preflight("6001"), {})
            group = api(preflight("6002"), {})
            assert dm != group and not (root / "fixture/dispatches").exists()
            data = dict(dm, text="扫码后离线发送")
            send = routes["6001"] + "/send"
            api(send, data, "remote", 403, local=False)
            api(send, data, status=400)
            api(send, {"text": "no confirmation"}, "no-plan", 501)
            assert dm["can_reply"] and group["can_reply"]
            api(send, dict(data, reply_to="quoted"), "quoted", 404)
            originals = {chat: api(route + "/messages")[0]["id"] for chat, route in routes.items()}
            api(send, dict(data, reply_to=originals["6002"]), "foreign", 404)
            reply = dict(data, reply_to=originals["6001"])
            api(send, reply, "remote-reply", 403, local=False)
            api(send, dict(reply, fingerprint=group["fingerprint"]), "wrong-account", 502)
            api(send, dict(reply, fingerprint=""), "no-check", 501)
            api(routes["6003"] + "/send", dict(data, reply_to=originals["6003"]), "blocked-reply", 502)
            api(routes["6002"] + "/send", data, "wrong-target", 502)
            api(routes["6003"] + "/send", data, "readonly", 502)
            assert not (root / "fixture/dispatches").exists()
            for chat, plan in (("6001", dm), ("6002", group)):
                receipt = api(routes[chat]+"/send", dict(plan, text=data["text"], receipt=True), "manual")
                api(routes[chat]+"/send", dict(plan, text=data["text"]), "manual", 204)
                wait_for(lambda: len(api(routes[chat]+"/messages")) == 3)
                assert [m["id"] for m in api(routes[chat]+"/messages") if m.get("is_self")] == [receipt["message_id"]]
                quoted = dict(plan, text=data["text"], reply_to=originals[chat])
                api(routes[chat]+"/send", quoted, "manual", 409)
                for _ in range(2):
                    api(routes[chat]+"/send", quoted, "reply", 204)
                wait_for(lambda: len(api(routes[chat]+"/messages")) == 5)
                other = api(routes[chat]+"/messages")[-1]["id"]
                api(routes[chat]+"/send", dict(quoted, reply_to=other), "reply", 409)
            assert dm["can_react"] and group["can_react"]
            assert dm["can_attach"] and "THUMBSUP" in dm["emoji_keys"], dm
            attach = routes["6001"] + "/attachment?kind=file&name=hello.txt"
            headers = {"X-Lifeagent-Admin": "1", "Idempotency-Key": "offline-attachment",
                       "X-Lifeagent-Fingerprint": dm["fingerprint"]}
            for _ in range(2):
                with opener.open(Request(url+"/api/"+attach, b"fixture", headers)) as response:
                    assert response.status == 204
            api(attach, {}, status=403, local=False)
            api(attach, {}, status=400)
            history = routes["6001"] + "/history"
            api(history, {}, status=403, local=False)
            page = api(history, {"before": 58})
            assert len(page["messages"]) == 50 and page["before"] == 8
            assert page["messages"][0]["text"] == "历史记录 8"
            assert api(history, {"before": 8})["before"] == 0
            assert api(routes["6001"] + "/messages?before_id=" + originals["6001"])[-1]["text"] == "历史记录 57"
            mid = page["messages"][-1]["id"]
            react = routes["6001"] + "/reaction"
            action = dict(message_id=mid, key="OK", active=True, fingerprint=dm["fingerprint"])
            api(react, action, "remote", 403, local=False)
            api(react, dict(action, message_id=originals["6002"]), "foreign", 404)
            api(react, dict(action, fingerprint=group["fingerprint"]), "wrong", 502)
            api(react, action, status=400)
            for _ in range(2):
                api(react, action, "add", 204)
            assert api(routes["6001"]+"/emotions")[mid] == {"mine": ["OK"], "reactions": {"OK": 1}}
            api(react, dict(action, active=False), "remove", 204)
            assert api(routes["6001"]+"/emotions")[mid] == {}
            for _ in range(2):
                api(send, dict(reply, text="[unknown]"), "uncertain-reply", 504)
            api(base + "refresh", {}, status=204)
            wait_for(lambda: api("connections")[0].get("login") == "signed_in")
            assert api(preflight("6001"), {}) == dm
            proc.kill()
            proc.wait(timeout=5)
        else:
            chats = wait_for(conversations)
            assert all(c["source"] == "extension:larkx:larkx" for c in chats.values())
            route = lambda chat: "conversations/" + chats[chat]["id"]
            messages = lambda chat: api(route(chat) + "/messages")
            assert not chats["6003"]["can_send"]
            body = {"text": "你好 🌱\n第二行"}
            api(route("6003")+"/send", body, "blocked", 501)
            api(route("6001")+"/send", body, None, 400)
            api(route("6001")+"/send", dict(body, reply_to="missing"), "quote", 501)
            for chat in ("6001", "6002"):
                assert chats[chat]["can_send"]
                send = route(chat)+"/send"
                api(send, body, "same", 204)
                api(send, body, "same", 204)
                api(send, {"text": "changed"}, "same", 409)
                wait_for(lambda: len(messages(chat)) == 3)
                assert {(m.get("is_self", False), m["text"]) for m in messages(chat)
                        if body["text"] in m["text"]} == {(True, body["text"]), (False, "离线回声 · " + body["text"])}
            for _ in range(2):
                api(send, {"text": "[unknown]"}, "uncertain", 504)
    if qr:
        offline = root / "fixture/offline"
        offline.touch()
        with hub(login=None):
            wait_for(lambda: api("connections")[0]["state"] == "error")
            assert not api("sources")[0].get("can_login")
            offline.unlink()
            wait_for(lambda: api("connections")[0].get("login") == "signed_in")
            assert api(preflight("6001"), {}) == dm
            assert api("sources")[0]["manual_send"]
            api(send, reply, "reply", 204)
            api(send, dict(reply, text="[unknown]"), "uncertain-reply", 504)
        expired = root / "fixture/expired"
        expired.touch()
        with hub():
            assert "失效" in api("sources")[0]["error"]
            assert not api("connections")[0]["can_send"]
            expired.unlink()
            current = api(base + "login", {})
            for _ in range(2):
                time.sleep(current["interval"]+.1)
                current = api(base + "poll", {"flow": current["flow"]})
            assert current["done"]
            wait_for(lambda: api("connections")[0].get("login") == "signed_in")
        with hub(login="signed_in"):
            assert api(preflight("6002"), {}) == group
            api(base + "logout", {})
            wait_for(lambda: api("connections")[0].get("login") == "available")
            api(send, data, "expired", 403)
        with hub():
            assert api("sources")[0].get("can_login")
            assert not list((root / "db/sessions").glob("*.enc"))
            assert (root / "fixture/dispatches").read_text().splitlines() == [
                "6001", "6001:start6001", "6002", "6002:start6002", "6001:start6001"]
        print("PASS offline QR: login, DM/group, topic replies, history, reactions, cross-chat isolation, unknown receipt, local checks, dedupe, reconnect, crash, offline retry, expiry, re-login, restart, logout")
        return
    with hub():
        for chat in ("6001", "6002"):
            api(route(chat)+"/send", body, "same", 204)
            assert len(messages(chat)) == 3
        api(send, {"text": "[unknown]"}, "uncertain", 504)
        assert len(messages("6003")) == 1
        assert (root / "fixture/dispatches").read_text().splitlines() == ["6001", "6002", "6002"]
    print("PASS offline larkx: DM, group, echo, read-only, idempotency, unknown receipt, restart")


if __name__ == "__main__":
    if sys.argv[1:2] == ["--fixture"]:
        offline_plugin()
        sys.exit()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("upstream", type=Path)
    parser.add_argument("--preview", type=int, metavar="PORT")
    parser.add_argument("--qr", action="store_true", help="exercise native offline QR and manual sends")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        with socket.socket() as sock:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", args.preview or 0))
            port = sock.getsockname()[1]
        stage(Path(tmp), args.upstream.resolve(), port, args.qr)
        run(Path(tmp), args.binary.resolve(), port, args.preview, args.qr)

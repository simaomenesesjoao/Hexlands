"""Minimal external bot: joins a room and plays random legal commands.

Usage: python3 examples/python_bot.py ROOM [name] [ws://host:3000/ws]
Needs: pip install websockets
"""
import asyncio
import json
import random
import sys

import websockets

RESOURCES = ["wood", "brick", "sheep", "wheat", "ore"]


def choose(update):
    legal = update["legal"]
    discard = next((p for p in legal["parameterized"] if p["type"] == "Discard"), None)
    if discard:
        pool = [r for r in RESOURCES for _ in range(update["view"]["myHand"][r])]
        random.shuffle(pool)
        resources = {}
        for r in pool[: discard["count"]]:
            resources[r] = resources.get(r, 0) + 1
        return {"type": "Discard", "resources": resources}
    commands = legal["commands"]
    if not commands:
        return None
    # Prefer building over passing; legal commands can be sent verbatim.
    building = [c for c in commands if c["type"].startswith(("Build", "Buy"))]
    return random.choice(building or commands)


async def main(room, name, url):
    async with websockets.connect(url) as ws:
        await ws.send(json.dumps({
            "t": "hello", "protocol": 1, "kind": "external",
            "name": name, "strategy": "python-example", "room": room,
        }))
        last = None
        waiting = False
        next_id = 1

        async def act():
            nonlocal waiting, next_id
            if waiting or last is None or last["view"]["phase"] not in ("setup", "playing"):
                return
            command = choose(last)
            if command is None:
                return
            waiting = True
            await ws.send(json.dumps({"t": "command", "id": next_id, "command": command}))
            next_id += 1

        async for raw in ws:
            msg = json.loads(raw)
            kind = msg["t"]
            if kind == "welcome":
                print(f"joined room {msg['room']} as {msg['playerId']}; token {msg['token']}")
            elif kind == "update":
                last = msg
                if msg["view"]["phase"] == "finished":
                    print(f"game over, winner: {msg['view']['winner']}")
                    return
                await act()
            elif kind in ("ack", "reject"):
                waiting = False
                await act()
            elif kind == "error":
                print(f"server error {msg['code']}: {msg['message']}", file=sys.stderr)


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        sys.exit("usage: python_bot.py ROOM [name] [url]")
    asyncio.run(main(args[0], args[1] if len(args) > 1 else "PyBot",
                     args[2] if len(args) > 2 else "ws://localhost:3000/ws"))

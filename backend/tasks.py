"""To-do list persisted in data/tasks.json."""
import uuid
from datetime import datetime

from store import DATA, LOCK, ApiError, load_json, save_json

TASKS_FILE = DATA / "tasks.json"


def get():
    with LOCK:
        return {"items": load_json(TASKS_FILE, [])}


def post(body):
    a, tid = body.get("action"), body.get("id")
    with LOCK:
        items = load_json(TASKS_FILE, [])
        if a == "add":
            text = body.get("text")
            text = text.strip() if isinstance(text, str) else ""
            if not 1 <= len(text) <= 500: raise ApiError(400, "text must be 1-500 characters")
            if len(items) >= 500: raise ApiError(400, "At most 500 tasks")
            items.append({"id": uuid.uuid4().hex[:12], "text": text, "done": False,
                          "created": datetime.now().isoformat(timespec="seconds")})
        elif a in ("toggle", "delete"):
            done = body.get("done")
            if a == "toggle" and not isinstance(done, bool): raise ApiError(400, "done must be a boolean")
            task = next((t for t in items if t["id"] == tid), None)
            if task is None: raise ApiError(404, "Task not found")
            if a == "toggle": task["done"] = done
            else: items.remove(task)
        else:
            raise ApiError(400, "Unknown action")
        save_json(TASKS_FILE, items)
        return {"items": items}

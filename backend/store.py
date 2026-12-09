"""Shared bits: error type, global lock, and atomic JSON file store (corrupt file -> .bad)."""
import json, os, tempfile, threading
from pathlib import Path

LOCK = threading.Lock()
# ODAK_DATA_DIR relocates data/ and uploads/ (default: next to this file)
ROOT = Path(os.environ.get("ODAK_DATA_DIR") or Path(__file__).resolve().parent).expanduser().resolve()
DATA, UPLOADS = ROOT / "data", ROOT / "uploads"


class ApiError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status = status


def load_json(path, default):
    """Missing -> default. Wrong shape/corrupt -> default, but the bad file is kept as <name>.bad."""
    try:
        data = json.loads(path.read_text())
    except FileNotFoundError:
        return default
    except ValueError:
        data = None
    if isinstance(data, type(default)):
        return data
    os.replace(path, path.with_name(path.name + ".bad"))
    return default


def save_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    os.fchmod(fd, 0o600)  # data files (tokens!) are private to the user
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, ensure_ascii=False)
    os.replace(tmp, path)

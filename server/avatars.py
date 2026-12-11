import hashlib
import hmac
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path

from flask import Response, g, jsonify, request
from PIL import Image, ImageOps, UnidentifiedImageError

from config import CaseError
from identity import COOKIE, csrf_for

SEED_DIR = Path(__file__).resolve().parent / "seed_avatars"
MAX_AVATAR_BYTES = 5 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
AVATAR_SIZE = 256

LOCAL_USERS = ("auditor", "admin", "employee", "legal")
DEFAULT_LOCAL_PRESETS = {
    "auditor": "preset-1",
    "admin": "preset-2",
    "employee": "preset-3",
    "legal": "preset-4",
}
PRESET_LABELS = {
    "preset-1": "棚拍人像 1",
    "preset-2": "简约人像 2",
    "preset-3": "暖阳人像 3",
    "preset-4": "商务人像 4",
    "preset-5": "日光人像 5",
    "preset-6": "沉稳人像 6",
    "preset-7": "职场人像 7",
    "preset-8": "正装人像 8",
}

USER_KEY_RE = re.compile(r"^(?:auditor|admin|employee|legal|u_[a-f0-9]{16,64})$")
PRESET_ID_RE = re.compile(r"^preset-[1-9][0-9]?$")


def _stamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _sort_key(path: Path):
    match = re.search(r"(\d+)$", path.stem)
    return (int(match.group(1)) if match else 999, path.name)


def _normalize_image(raw_bytes: bytes) -> bytes:
    if not raw_bytes:
        raise CaseError("请选择要上传的头像图片。", 400)
    if len(raw_bytes) > MAX_AVATAR_BYTES:
        raise CaseError("头像图片不能超过 5 MB。", 413)
    try:
        with Image.open(BytesIO(raw_bytes)) as opened:
            if opened.width * opened.height > MAX_IMAGE_PIXELS:
                raise CaseError("图片分辨率过高，请更换 4000 万像素以内的图片。", 400)
            img = ImageOps.exif_transpose(opened)
            if img.mode in ("RGBA", "LA", "PA") or (
                img.mode == "P" and "transparency" in img.info
            ):
                rgba = img.convert("RGBA")
                canvas = Image.new("RGB", rgba.size, (255, 255, 255))
                canvas.paste(rgba, mask=rgba.split()[-1])
                img = canvas
            else:
                img = img.convert("RGB")
            width, height = img.size
            if width < 16 or height < 16:
                raise CaseError("图片尺寸过小，请上传至少 16×16 像素的图片。", 400)
            side = min(width, height)
            left = (width - side) // 2
            top = (height - side) // 3 if height > width else (height - side) // 2
            cropped = img.crop((left, top, left + side, top + side))
            resized = cropped.resize((AVATAR_SIZE, AVATAR_SIZE), Image.Resampling.LANCZOS)
            out = BytesIO()
            resized.save(out, format="JPEG", quality=88, optimize=True, progressive=True)
            return out.getvalue()
    except CaseError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise CaseError("不支持的图片格式或文件已损坏，请上传 JPG、PNG 或 WebP 图片。", 400) from exc


class AvatarStore:
    """Dedicated local SQLite BLOB store for user portraits and seeded presets."""

    def __init__(self, db_path: Path, seed_dir: Path = SEED_DIR):
        self.path = Path(db_path)
        self.seed_dir = Path(seed_dir)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS avatar_presets(
                    id TEXT PRIMARY KEY,
                    label TEXT NOT NULL,
                    sort_order INTEGER NOT NULL,
                    mime TEXT NOT NULL,
                    sha256 TEXT NOT NULL,
                    data BLOB NOT NULL,
                    created TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS user_avatars(
                    user_key TEXT PRIMARY KEY,
                    source TEXT NOT NULL CHECK(source IN ('preset', 'upload')),
                    preset_id TEXT,
                    mime TEXT NOT NULL,
                    sha256 TEXT NOT NULL,
                    data BLOB NOT NULL,
                    updated TEXT NOT NULL
                );
            """)
        self.seed()

    @contextmanager
    def connect(self):
        conn = sqlite3.connect(self.path, timeout=15)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def seed(self):
        if not self.seed_dir.is_dir():
            return
        files = sorted(self.seed_dir.glob("preset-*.jpg"), key=_sort_key)
        if not files:
            return
        now = _stamp()
        presets_by_id = {}
        with self.connect() as db:
            for idx, path in enumerate(files, start=1):
                preset_id = path.stem
                if not PRESET_ID_RE.fullmatch(preset_id):
                    continue
                data = path.read_bytes()
                if not data:
                    continue
                sha = hashlib.sha256(data).hexdigest()
                label = PRESET_LABELS.get(preset_id, f"人像头像 {idx}")
                presets_by_id[preset_id] = (label, "image/jpeg", sha, data)
                db.execute(
                    """
                    INSERT INTO avatar_presets(id, label, sort_order, mime, sha256, data, created)
                    VALUES(?, ?, ?, 'image/jpeg', ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        label=excluded.label,
                        sort_order=excluded.sort_order,
                        mime=excluded.mime,
                        sha256=excluded.sha256,
                        data=excluded.data
                    """,
                    (preset_id, label, idx, sha, sqlite3.Binary(data), now),
                )
            for user_key, preset_id in DEFAULT_LOCAL_PRESETS.items():
                preset = presets_by_id.get(preset_id)
                if not preset:
                    continue
                _, mime, sha, data = preset
                db.execute(
                    """
                    INSERT OR IGNORE INTO user_avatars(user_key, source, preset_id, mime, sha256, data, updated)
                    VALUES(?, 'preset', ?, ?, ?, ?, ?)
                    """,
                    (user_key, preset_id, mime, sha, sqlite3.Binary(data), now),
                )

    def list_presets(self):
        with self.connect() as db:
            rows = db.execute(
                "SELECT id, label, sha256 FROM avatar_presets ORDER BY sort_order, id"
            ).fetchall()
        return [
            {
                "id": row["id"],
                "label": row["label"],
                "sha256": row["sha256"],
                "url": f"/api/avatars/preset/{row['id']}?v={row['sha256'][:12]}",
            }
            for row in rows
        ]

    def get_preset(self, preset_id: str):
        if not PRESET_ID_RE.fullmatch(preset_id or ""):
            raise CaseError("未找到指定的预设头像。", 404)
        with self.connect() as db:
            row = db.execute(
                "SELECT mime, sha256, data FROM avatar_presets WHERE id=?",
                (preset_id,),
            ).fetchone()
        if not row:
            raise CaseError("未找到指定的预设头像。", 404)
        return row["mime"], bytes(row["data"]), row["sha256"]

    def _default_preset_id(self, db, user_key: str) -> str:
        if user_key in DEFAULT_LOCAL_PRESETS:
            row = db.execute(
                "SELECT id FROM avatar_presets WHERE id=?",
                (DEFAULT_LOCAL_PRESETS[user_key],),
            ).fetchone()
            if row:
                return row["id"]
        rows = db.execute(
            "SELECT id FROM avatar_presets ORDER BY sort_order, id"
        ).fetchall()
        if not rows:
            raise CaseError("本地头像库尚未初始化。", 404)
        digest = hashlib.sha256(user_key.encode("utf-8")).digest()
        index = int.from_bytes(digest[:4], "big") % len(rows)
        return rows[index]["id"]

    def _ensure_user_row(self, db, user_key: str):
        row = db.execute(
            "SELECT user_key, source, preset_id, mime, sha256, data FROM user_avatars WHERE user_key=?",
            (user_key,),
        ).fetchone()
        if row:
            return row
        preset_id = self._default_preset_id(db, user_key)
        preset = db.execute(
            "SELECT mime, sha256, data FROM avatar_presets WHERE id=?",
            (preset_id,),
        ).fetchone()
        if not preset:
            raise CaseError("本地头像库尚未初始化。", 404)
        db.execute(
            """
            INSERT OR IGNORE INTO user_avatars(user_key, source, preset_id, mime, sha256, data, updated)
            VALUES(?, 'preset', ?, ?, ?, ?, ?)
            """,
            (user_key, preset_id, preset["mime"], preset["sha256"], preset["data"], _stamp()),
        )
        return db.execute(
            "SELECT user_key, source, preset_id, mime, sha256, data FROM user_avatars WHERE user_key=?",
            (user_key,),
        ).fetchone()

    def _format_meta(self, row):
        sha = row["sha256"]
        return {
            "user_key": row["user_key"],
            "source": row["source"],
            "preset": row["preset_id"],
            "sha256": sha,
            "url": f"/api/avatars/{row['user_key']}?v={sha[:12]}",
        }

    def get_user(self, user_key: str):
        with self.connect() as db:
            row = self._ensure_user_row(db, user_key)
        return row["mime"], bytes(row["data"]), row["sha256"]

    def get_user_meta(self, user_key: str):
        with self.connect() as db:
            row = self._ensure_user_row(db, user_key)
        return self._format_meta(row)

    def apply_preset(self, user_key: str, preset_id: str):
        if not isinstance(preset_id, str) or not PRESET_ID_RE.fullmatch(preset_id):
            raise CaseError("请选择有效的预设头像。", 400)
        with self.connect() as db:
            preset = db.execute(
                "SELECT id, mime, sha256, data FROM avatar_presets WHERE id=?",
                (preset_id,),
            ).fetchone()
            if not preset:
                raise CaseError("未找到指定的预设头像。", 404)
            now = _stamp()
            db.execute(
                """
                INSERT INTO user_avatars(user_key, source, preset_id, mime, sha256, data, updated)
                VALUES(?, 'preset', ?, ?, ?, ?, ?)
                ON CONFLICT(user_key) DO UPDATE SET
                    source='preset',
                    preset_id=excluded.preset_id,
                    mime=excluded.mime,
                    sha256=excluded.sha256,
                    data=excluded.data,
                    updated=excluded.updated
                """,
                (user_key, preset["id"], preset["mime"], preset["sha256"], preset["data"], now),
            )
            row = db.execute(
                "SELECT user_key, source, preset_id, mime, sha256, data FROM user_avatars WHERE user_key=?",
                (user_key,),
            ).fetchone()
        return self._format_meta(row)

    def save_upload(self, user_key: str, raw_bytes: bytes):
        jpeg_bytes = _normalize_image(raw_bytes)
        sha = hashlib.sha256(jpeg_bytes).hexdigest()
        now = _stamp()
        with self.connect() as db:
            db.execute(
                """
                INSERT INTO user_avatars(user_key, source, preset_id, mime, sha256, data, updated)
                VALUES(?, 'upload', NULL, 'image/jpeg', ?, ?, ?)
                ON CONFLICT(user_key) DO UPDATE SET
                    source='upload',
                    preset_id=NULL,
                    mime='image/jpeg',
                    sha256=excluded.sha256,
                    data=excluded.data,
                    updated=excluded.updated
                """,
                (user_key, sha, sqlite3.Binary(jpeg_bytes), now),
            )
            row = db.execute(
                "SELECT user_key, source, preset_id, mime, sha256, data FROM user_avatars WHERE user_key=?",
                (user_key,),
            ).fetchone()
        return self._format_meta(row)

    def reset_user(self, user_key: str):
        with self.connect() as db:
            preset_id = self._default_preset_id(db, user_key)
        return self.apply_preset(user_key, preset_id)


def register_avatars(app, store, json_body):
    avatar_store = AvatarStore(store.root / "avatars.sqlite3")
    app.extensions["avatars"] = avatar_store

    def _validate_user_key(user_key: str):
        if not USER_KEY_RE.fullmatch(user_key or ""):
            raise CaseError("无效的用户头像标识。", 400)

    def _authorize_read(user_key: str):
        _validate_user_key(user_key)
        if user_key in LOCAL_USERS:
            if app.config.get("AUDIT_MODE") != "local":
                raise CaseError("未找到头像资源。", 404)
            return
        if not g.user:
            raise CaseError("请先登录企业工作区。", 401)

    def _authorize_write(user_key: str):
        _validate_user_key(user_key)
        if user_key in LOCAL_USERS:
            if app.config.get("AUDIT_MODE") != "local" or g.user:
                raise CaseError("仅本机默认账号可修改此头像。", 403)
            return
        if not g.user:
            raise CaseError("请先登录企业工作区。", 401)
        if user_key != f"u_{g.user['id']}":
            raise CaseError("仅可修改当前登录账号的头像。", 403)
        token = request.cookies.get(COOKIE, "")
        if not hmac.compare_digest(
            request.headers.get("X-CSRF-Token", "").encode(),
            csrf_for(token).encode(),
        ):
            raise CaseError("会话校验已更新，请刷新后重试。", 403)

    def _image_response(mime: str, data: bytes, sha: str):
        response = Response(data, mimetype=mime)
        response.headers["ETag"] = f'"{sha[:16]}"'
        return response

    @app.get("/api/avatars/presets")
    def avatar_presets():
        return jsonify(presets=avatar_store.list_presets())

    @app.get("/api/avatars/preset/<preset_id>")
    def avatar_preset_image(preset_id):
        mime, data, sha = avatar_store.get_preset(preset_id)
        return _image_response(mime, data, sha)

    @app.get("/api/avatars/<user_key>")
    def avatar_user_image(user_key):
        _authorize_read(user_key)
        mime, data, sha = avatar_store.get_user(user_key)
        return _image_response(mime, data, sha)

    @app.get("/api/avatars/<user_key>/meta")
    def avatar_user_meta(user_key):
        _authorize_read(user_key)
        return jsonify(avatar_store.get_user_meta(user_key))

    @app.post("/api/avatars/<user_key>/preset")
    def avatar_user_preset(user_key):
        _authorize_write(user_key)
        data = json_body()
        return jsonify(avatar_store.apply_preset(user_key, data.get("preset")))

    @app.post("/api/avatars/<user_key>")
    def avatar_user_upload(user_key):
        _authorize_write(user_key)
        upload = request.files.get("file")
        if upload is None:
            raise CaseError("请选择要上传的头像图片。", 400)
        raw = upload.read(MAX_AVATAR_BYTES + 1)
        return jsonify(avatar_store.save_upload(user_key, raw))

    @app.delete("/api/avatars/<user_key>")
    def avatar_user_reset(user_key):
        _authorize_write(user_key)
        return jsonify(avatar_store.reset_user(user_key))

    return avatar_store

# MZJ: downloads new call recordings from the Grandstream UCM, transcribes them on this PC
# and sends the TEXT ONLY to the platform. Audio is deleted right after transcription.
# Read-only on the PBX: it only calls challenge, login, cdrapi and recapi.
import base64, ctypes, getpass, hashlib, json, os, ssl, sys, tempfile, time, urllib.request
from datetime import datetime, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "config.json")
STATE = os.path.join(HERE, "state.json")
LOG = os.path.join(HERE, "transcriber.log")
MIN_TALK = 15          # seconds; same limit as the platform
LOOKBACK_DAYS = 3
EVERY_SECONDS = 600


def log(text):
    line = "%s  %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), text)
    print(line, flush=True)
    if os.path.exists(LOG) and os.path.getsize(LOG) > 1_000_000:
        os.replace(LOG, LOG + ".old")
    with open(LOG, "a", encoding="utf-8") as handle:
        handle.write(line + "\n")


# Secrets are encrypted for the current Windows user (DPAPI).
def _dpapi(data, decrypt):
    class Blob(ctypes.Structure):
        _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.POINTER(ctypes.c_char))]
    source = Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    target = Blob()
    call = ctypes.windll.crypt32.CryptUnprotectData if decrypt else ctypes.windll.crypt32.CryptProtectData
    if not call(ctypes.byref(source), None, None, None, None, 0, ctypes.byref(target)):
        raise RuntimeError("Windows could not protect the secret")
    result = ctypes.string_at(target.data, target.size)
    ctypes.windll.kernel32.LocalFree(target.data)
    return result


def protect(value):
    raw = value.encode("utf-8")
    return base64.b64encode(_dpapi(raw, False) if os.name == "nt" else raw).decode()


def reveal(value):
    raw = base64.b64decode(value)
    return (_dpapi(raw, True) if os.name == "nt" else raw).decode("utf-8")


def post(url, body, headers=None, pbx=False, timeout=120):
    request = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), method="POST")
    request.add_header("Content-Type", "application/json; charset=utf-8")
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    handlers = []
    if pbx:  # self-signed certificate, accepted for the PBX only; no proxy on the local network
        handlers = [urllib.request.HTTPSHandler(context=ssl._create_unverified_context()), urllib.request.ProxyHandler({})]
    with urllib.request.build_opener(*handlers).open(request, timeout=timeout) as response:
        return response.read()


class Pbx:
    def __init__(self, config):
        self.url = "https://%s:%s/api" % (config["pbxHost"], config["pbxPort"])
        challenge = self.json({"action": "challenge", "user": config["pbxUser"], "version": "1.0"})["response"]["challenge"]
        token = hashlib.md5((challenge + reveal(config["pbxPassword"])).encode()).hexdigest()
        self.cookie = self.json({"action": "login", "user": config["pbxUser"], "token": token})["response"]["cookie"]

    def json(self, request):
        data = json.loads(post(self.url, {"request": request}, pbx=True))
        if data.get("status", 0) != 0:
            raise RuntimeError("PBX refused '%s' (status %s)" % (request["action"], data.get("status")))
        return data

    def cdr(self, start, end):
        data = self.json({"action": "cdrapi", "cookie": self.cookie, "format": "json", "numRecords": "1000",
                          "startTime": start.strftime("%Y-%m-%dT%H:%M:%S"), "endTime": end.strftime("%Y-%m-%dT%H:%M:%S")})
        return data.get("cdr_root") or data.get("response", {}).get("cdr_root") or []

    def recording(self, name):
        data = post(self.url, {"request": {"action": "recapi", "cookie": self.cookie, "filedir": "monitor", "filename": name}}, pbx=True, timeout=300)
        if len(data) < 1000 or data[:1] == b"{":
            raise RuntimeError("PBX did not return the recording (%s)" % data[:120])
        return data


def legs(node):
    """Every call leg inside a cdrapi answer (main_cdr, sub_cdr_N, or the item itself)."""
    if isinstance(node, list):
        for child in node:
            yield from legs(child)
    elif isinstance(node, dict):
        if "start" in node and "src" in node:
            yield node
        else:
            for child in node.values():
                yield from legs(child)


def digits(value):
    return "".join(ch for ch in str(value or "") if ch.isdigit())


def recording_of(leg):
    """(reference for the platform, recording file name) or None."""
    files = [item.strip().rstrip("@") for item in str(leg.get("recordfiles") or "").split(",") if item.strip().rstrip("@")]
    if not files or int(float(leg.get("billsec") or 0)) < MIN_TALK:
        return None
    src, dst, answered_by = digits(leg.get("src")), digits(leg.get("dst")), digits(leg.get("dstchannel_ext"))
    if len(src) >= 9 and len(dst) < 9:          # incoming
        phone, extension = src, answered_by or dst
    elif len(dst) >= 9 and len(src) < 9:        # outgoing
        phone, extension = dst, src
    else:
        return None                             # internal call
    started = str(leg.get("start") or "").strip().replace(" ", "T")
    if not started or not extension:
        return None
    return {"extension": extension, "phone": phone, "startedAt": started + "+03:00"}, files[0]


def collect(pbx, days):
    found = {}
    end = datetime.now()
    cursor = end - timedelta(days=days)
    while cursor < end:
        step = min(cursor + timedelta(hours=6), end)
        for leg in legs(pbx.cdr(cursor, step)):
            item = recording_of(leg)
            if item:
                found[item[1]] = item[0]
        cursor = step
    return found


def platform(config, body):
    headers = {"x-pbx-key": reveal(config["ingestKey"])}
    return json.loads(post(config["platformUrl"] + "/api/internal/pbx-transcript", body, headers))


def load(path, fallback):
    if not os.path.exists(path):
        return fallback
    with open(path, encoding="utf-8") as handle:
        return json.load(handle)


def save(path, value):
    with open(path + ".tmp", "w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=1)
    os.replace(path + ".tmp", path)


def read_config():
    config = load(CONFIG, None)
    if not config:
        raise SystemExit("Not configured yet. Run 2-setup.cmd first.")
    return config


_model = None


def transcribe(config, audio):
    global _model
    if _model is None:
        from faster_whisper import WhisperModel
        _model = WhisperModel(config.get("model", "medium"), device="cpu", compute_type="int8")
    handle, path = tempfile.mkstemp(suffix=".wav")
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(audio)
        segments, _ = _model.transcribe(path, language="ar", vad_filter=True, beam_size=5)
        return "\n".join(segment.text.strip() for segment in segments)
    finally:
        os.remove(path)


def run_once(config, days=LOOKBACK_DAYS, dry=False):
    pbx = Pbx(config)
    found = collect(pbx, days)
    state = load(STATE, {"done": []})
    done = set(state["done"])
    pending = [name for name in found if name not in done]
    needed = []
    for start in range(0, len(pending), 200):
        chunk = pending[start:start + 200]
        answer = platform(config, {"action": "need", "items": [found[name] for name in chunk]})
        needed += [chunk[index] for index in answer.get("needed", [])]
    log("Recordings on PBX (last %s days): %s, waiting for transcription: %s" % (days, len(found), len(needed)))
    if dry:
        if needed:
            log("Download test: %s bytes (nothing sent)" % len(pbx.recording(needed[0])))
        return
    for number, name in enumerate(needed, 1):
        try:
            began = time.time()
            audio = pbx.recording(name)
            text = transcribe(config, audio)
            result = platform(config, {"action": "save", "call": found[name], "transcript": text})
            if result.get("saved"):
                done.add(name)
                save(STATE, {"done": sorted(done)[-5000:]})
            log("%s/%s sent in %ss (%s)" % (number, len(needed), int(time.time() - began), result.get("reason")))
        except Exception as error:  # one bad file must not stop the rest
            log("ERROR on one recording: %s" % error)
            pbx = Pbx(config)


def setup():
    def ask(label, default):
        value = input("%s [%s]: " % (label, default)).strip()
        return value or default
    host = ask("PBX local IP", "192.168.100.31")
    port = ask("PBX API port", "8089")
    user = ask("PBX API user name", "cdrapi")
    password = getpass.getpass("PBX API password (hidden): ")
    url = ask("Platform address", "https://mzj-platform.vercel.app").rstrip("/")
    if not url.startswith("https://"):
        raise SystemExit("The platform address must start with https://")
    key = getpass.getpass("PBX_INGEST_KEY from Vercel (hidden): ").strip()
    if len(key) < 24:
        raise SystemExit("The key is too short (24 characters or more).")
    model = ask("Whisper model (small = faster, medium = better)", "medium")
    save(CONFIG, {"pbxHost": host, "pbxPort": int(port), "pbxUser": user, "pbxPassword": protect(password),
                  "platformUrl": url, "ingestKey": protect(key), "model": model})
    print("Saved. Now run 3-test.cmd")


def main(mode):
    if mode == "setup":
        return setup()
    config = read_config()
    if mode == "test":
        return run_once(config, dry=True)
    # Only one copy may run: hold a lock on a file for the whole life of the process.
    lock = open(os.path.join(HERE, "run.lock"), "w")
    if os.name == "nt":
        import msvcrt
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            return log("Already running.")
    log("Started. Checking every %s minutes." % (EVERY_SECONDS // 60))
    while True:
        try:
            run_once(config)
        except Exception as error:
            log("ERROR: %s" % error)
        time.sleep(EVERY_SECONDS)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "run")

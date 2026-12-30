#!/usr/bin/env python3
# =========================================================================
# delivery.py — 병원 물품 배송 관리 (kiosk_server.py 가 불러 쓴다)
#
#   흐름(작업 1건):
#     queued(호출 대기) → to_caller(호출한 과로 이동) → at_caller(호출한 과에서 정지 — 물품 싣고 목적지 지정)
#     → to_dest(목적지로 이동) → at_dest(목적지에서 정지 — 간호사가 물품 확인 후 '정상 도착' 인증)
#     → returning(초기 위치 = 원무과로 복귀·방향 정렬) → done
#     · 원무과 = 로봇 초기 위치: 원무과가 호출하면 이동 없이 바로 at_caller, 원무과로 보내면 그 길이 곧 복귀.
#     · 로봇 한 대 → 한 번에 한 건. 다른 과 호출은 대기열(queued)에 쌓였다가 로봇이 원무과에서 쉬면 차례로 출발.
#     · 같은 과는 진행 중인 호출이 하나만(중복 호출 방지).
#   로봇과 주고받는 방법(파일 버스, 키오스크 안내와 같은 폴더):
#     · 지시: bus/delivery_go.json {"place": 지도 목적지 이름} → return_home_watcher 가 경로 쪽으로 먼저 돌고 주행 요청
#     · 상태: bus/kiosk_status.json (return_home_watcher 가 씀) — departing/moving/arrived(hold)/returning/aligning/idle
#     · 전자석 잠금(2026-12-08): bus/lock_cmd.json {"unlock": bool, "reason", "job", "ts"} 를 바뀔 때 + 2초마다 씀
#         해제 = 로봇이 호출한 과에서 물품 싣기 대기(at_caller) · 목적지에서 수령 확인 대기(at_dest) 일 때만.
#         '출발하기'·'정상 도착 확인'·취소·대기·이동 중은 전부 잠금. 실제 핀은 scripts/lights_node.py 가 바꾸고
#         (지시가 10초 넘게 안 오면 잠금 · 움직이면 잠금) 실제 상태를 bus/lock_state.json 에 알린다.
#   기록: data/deliveries.json (작업 목록·현재 로봇 임무). 물품 메모에 환자 개인정보를 적지 않도록 화면에서 안내.
#   직원(2026-12-04 2차): 의사·간호사·직원이 **개인 병원 번호**로 로그인(앱처럼 로그인 유지) → 자기 과 기준으로 쓴다.
#     명부 data/staff.json {"staff":[{no,name,role,dept}]} · 로그인 세션 data/staff_sessions.json(무작위 토큰)
#     호출·출발·수령 확인·취소를 누가 했는지 작업에 자동 기록(called_by·sent_by·confirmed_by·canceled_by).
#     처음 실행 때 명부가 없으면 과마다 '(예시)' 직원을 넣어 둔다(직원 관리에서 지우면 됨).
#   층(2026-12-08): 건물 9층(FLOOR_COUNT). 지금 지도·과·로봇은 4층(ROBOT_FLOOR)뿐 → 화면은 층을 먼저 고르고,
#     4층이면 기존 배송 화면, 다른 층은 '준비 중' 껍데기. 과마다 층은 dept_floor()(지금은 모두 4층).
#   물품 신청(2026-12-08): 과(간호사 등)가 원무과에 '무슨 물품을 어디로' 메모처럼 신청 → 원무과가 읽고 확인·처리 완료.
#     로봇은 움직이지 않는다(배송은 원무과가 따로 로봇으로). new(새 신청) → read(원무과 확인) → done(처리 완료) / canceled.
#     같은 data/deliveries.json 의 "requests" 에 저장. 원무과는 답장(reply)을 남길 수 있음.
# =========================================================================
import json
import os
import secrets
import threading
import time
import traceback
from pathlib import Path

HOME_ID = "reception"              # 원무과 = 로봇 초기 위치
HOME_ZONE = "초기 위치"             # 지도(map_labels.json) 이름
ITEM_TYPES = ["검체(혈액·소변 등)", "약품", "수액", "의료 소모품", "서류·차트", "기타"]
STATUS_KO = {
    "queued": "호출 대기", "to_caller": "호출한 과로 이동 중", "at_caller": "물품 싣기 대기",
    "to_dest": "배송 중", "at_dest": "도착 · 수령 확인 대기", "returning": "수령 완료 · 로봇 복귀 중",
    "done": "완료", "canceled": "취소", "problem": "문제 발생",
}
OPEN = ("queued", "to_caller", "at_caller", "to_dest", "at_dest", "problem")   # 아직 끝나지 않은 작업
MOVE_STATES = ("departing", "moving", "returning", "aligning")
START_TIMEOUT = 90.0               # 지시 후 이만큼 지나도 움직임이 없으면 문제
KEEP_JOBS = 300
ROLES = ["의사", "간호사", "직원"]
LOGIN_FAIL_LIMIT = 5               # 같은 곳에서 1분에 이만큼 틀리면 잠시 막음(번호 마구 넣어 보기 방지)
UNLOCK_PHASES = ("at_caller", "at_dest")   # 전자석을 푸는 단계(물품 넣기·빼기) — 나머지는 전부 잠금
LOCK_BEAT = 2.0                    # 잠금 지시를 이 간격으로 새로 씀(lights_node 는 10초 넘은 해제 지시를 무시)
LOCK_STATE_FRESH = 8.0             # lights_node 의 실제 상태 파일이 이보다 오래되면 '모름'
FLOOR_COUNT = 9                    # 건물 층수(2026-12-08)
ROBOT_FLOOR = 4                    # 지도·과·로봇이 있는 층 — 다른 층은 화면에서 '준비 중' 껍데기
REQ_STATUS_KO = {"new": "새 신청", "read": "원무과 확인", "done": "처리 완료", "canceled": "취소"}
REQ_OPEN = ("new", "read")         # 아직 처리 안 된 신청
KEEP_REQUESTS = 300
REQ_SHOW_DAYS = 3                  # 끝난 신청을 화면에 보여 주는 기간(일)


def _now():
    return time.time()


class DeliveryManager:
    def __init__(self, bus, status_file, db_path, depts, staff_path=None, sessions_path=None, lock_file=None):
        """depts: [(id, 이름, 지도 목적지 이름)] — 원무과(HOME_ID)는 지도 이름이 '초기 위치'.
        staff_path·sessions_path: 직원 명부·로그인 세션(기본: db_path 와 같은 폴더의 staff.json·staff_sessions.json).
        lock_file: 전자석 지시 파일(기본: bus/lock_cmd.json). 실제 상태는 같은 폴더의 lock_state.json 에서 읽음.
          시뮬레이션에서 실제 전자석을 따라 움직이게 할 때만 실제 버스의 파일을 준다(sim/run_delivery_sim.sh REAL_LOCK=1)."""
        self.bus = Path(bus)
        self.lock_file = Path(lock_file) if lock_file else self.bus / "lock_cmd.json"
        self.status_file = Path(status_file)
        self.db = Path(db_path)
        self.depts = list(depts)
        self.by_id = {d[0]: d for d in self.depts}
        self.lock = threading.RLock()
        self.data = self._load()
        self._thread = None
        self.staff_path = Path(staff_path) if staff_path else self.db.parent / "staff.json"
        self.sessions_path = Path(sessions_path) if sessions_path else self.db.parent / "staff_sessions.json"
        self.staff = self._load_staff()
        self.sessions = self._read_json(self.sessions_path, {"tokens": {}})
        self._fails = {}                   # ip → [실패 횟수, 첫 실패 시각]
        self._lock_sent = None             # 마지막으로 쓴 잠금 지시 (해제?, 작업 번호)
        self._lock_at = -1e9               # time.monotonic() — 보드 시계가 부팅 뒤 맞춰져도(2000년→현재) 간격이 안 꼬이게
        self._lock_err = None

    # ── 저장 ──
    def _load(self):
        try:
            d = json.loads(self.db.read_text(encoding="utf-8"))
            d.setdefault("jobs", [])
            d.setdefault("next_id", 1)
            d.setdefault("mission", None)
            d.setdefault("requests", [])
            d.setdefault("next_req", 1)
            return d
        except (OSError, ValueError):
            return {"jobs": [], "next_id": 1, "mission": None, "requests": [], "next_req": 1}

    def _save(self):
        self.data["jobs"] = self.data["jobs"][-KEEP_JOBS:]
        self.data["requests"] = self.data["requests"][-KEEP_REQUESTS:]
        self.db.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.db.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, self.db)
        self._lock_out()                   # 상태가 바뀌면 전자석 지시도 바로

    # ── 이름 ──
    def name(self, dept_id):
        d = self.by_id.get(dept_id)
        return d[1] if d else (dept_id or "")

    def zone(self, dept_id):
        d = self.by_id.get(dept_id)
        return d[2] if d else None

    def dept_floor(self, dept_id):
        """과가 있는 층 — 지금은 모든 과가 로봇이 다니는 4층(다른 층 과가 생기면 여기서 나눔)."""
        return ROBOT_FLOOR if dept_id in self.by_id else None

    def floors(self):
        """층 선택 화면용: 1~9층, 준비됐는지(지도·로봇 있음), 그 층의 과 이름."""
        return [{"n": n, "ready": n == ROBOT_FLOOR,
                 "depts": [d[1] for d in self.depts if self.dept_floor(d[0]) == n]}
                for n in range(1, FLOOR_COUNT + 1)]

    def zone_name(self, zone):
        """지도 목적지 이름 → 화면 이름(초기 위치 → 원무과)."""
        for d in self.depts:
            if d[2] == zone:
                return d[1]
        return zone or ""

    # ── 로봇 ──
    def robot_status(self):
        try:
            return json.loads(self.status_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _go(self, zone, job_id):
        """로봇에 다음 목적지 지시(return_home_watcher 가 읽음)."""
        p = self.bus / "delivery_go.json"
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps({"place": zone, "job": job_id, "requested_at": _now()}, ensure_ascii=False),
                       encoding="utf-8")
        os.replace(tmp, p)

    # ── 전자석 잠금 ──
    def lock_target(self):
        """지금 단계에서 전자석을 풀어야 하나 → (해제?, 이유, 작업 번호)"""
        m = self.data.get("mission")
        if m is None:
            return False, "배송 임무 없음", None
        job = self._job(m["job"]) if m.get("job") is not None else None
        ph = m.get("phase")
        if job is None or ph not in UNLOCK_PHASES or job.get("status") != ph:
            return False, {"homing": "로봇 복귀 중", "problem": "배송 문제 발생"}.get(ph, STATUS_KO.get(ph, str(ph))), m.get("job")
        if ph == "at_caller":
            return True, f"{self.name(job['caller'])}에서 물품 싣기", job["id"]
        return True, f"{self.name(job.get('dest'))}에 도착 · 물품 꺼내기", job["id"]

    def _lock_out(self, force=False):
        """잠금 지시 파일 쓰기 — 바뀌었을 때 바로, 아니면 LOCK_BEAT 마다(해제를 유지하려면 계속 새로 써야 함)."""
        unlock, reason, job_id = self.lock_target()
        key = (unlock, job_id, reason)
        mono = time.monotonic()
        if not force and key == self._lock_sent and mono - self._lock_at < LOCK_BEAT:
            return
        now = _now()                       # 파일엔 벽시계(lights_node 도 같은 시계로 나이를 잼)
        p = self.lock_file
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
            tmp = p.with_suffix(".json.tmp")
            tmp.write_text(json.dumps({"unlock": unlock, "reason": reason, "job": job_id, "ts": now},
                                      ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, p)
            if key[:2] != (self._lock_sent or (None, None, None))[:2]:
                print(f"[delivery] 전자석 지시: {'해제' if unlock else '잠금'} ({reason})", flush=True)
            self._lock_sent, self._lock_at, self._lock_err = key, mono, None
        except OSError as exc:
            if str(exc) != self._lock_err:
                print(f"[delivery] ⚠ 잠금 지시 파일 쓰기 실패: {exc}", flush=True)
                self._lock_err = str(exc)

    def lock_view(self):
        """배송 화면용: 지시(target) + lights_node 가 알려 온 실제 상태(locked: True/False/None=모름)"""
        unlock, reason, job_id = self.lock_target()
        st = self._read_json(self.lock_file.with_name("lock_state.json"), {})
        try:
            fresh = _now() - float(st.get("ts", 0)) < LOCK_STATE_FRESH
        except (TypeError, ValueError):
            fresh = False
        locked = bool(st.get("locked")) if fresh and isinstance(st.get("locked"), bool) else None
        return {"target": "unlock" if unlock else "lock", "reason": reason, "job": job_id,
                "locked": locked, "why": st.get("why", "") if fresh else "",
                "gpio": bool(st.get("gpio")) if fresh else None}

    def busy(self):
        """배송 임무 중인가(키오스크 길 안내 주행을 막을 때 씀)."""
        with self.lock:
            return self.data.get("mission") is not None

    def _job(self, job_id):
        return next((j for j in self.data["jobs"] if j["id"] == job_id), None)

    def _set(self, job, status, **kw):
        job["status"] = status
        job.setdefault("t", {})[status] = _now()
        job.update(kw)

    def _leg_origin(self):
        """새 단계를 시작할 때 로봇이 있던 곳(배송 화면 지도의 출발점).
        지도 이름(원무과 = HOME_ZONE) 또는 이동 도중이면 {"a": 출발, "b": 목적지, "t": 진행률(0~1)}."""
        prev = self.data.get("mission")
        if prev is None:
            return HOME_ZONE                                   # 임무 없음 = 원무과에서 쉬는 중
        here = prev.get("zone") or HOME_ZONE
        if prev.get("phase") in ("at_caller", "at_dest"):
            return here                                        # 그 과에 서 있었음
        st = self.robot_status()                               # 이동 중(또는 멈춤 문제) → 도중 위치
        t = st.get("progress") if st.get("place") == here and isinstance(st.get("progress"), (int, float)) else 0.0
        a = prev.get("from")
        if isinstance(a, dict):                                # 도중에 또 바뀐 경우는 그 출발점으로 근사
            a = a.get("a")
        return {"a": a or HOME_ZONE, "b": here, "t": round(max(0.0, min(1.0, float(t))), 3)}

    def _start_leg(self, job, phase, zone):
        """임무 단계 시작: zone 이 None 이면 이동 없이 그 자리(원무과)."""
        m = {"job": job["id"] if job else None, "phase": phase, "zone": zone, "sent": _now(),
             "seen_move": False, "seen_home": False, "from": self._leg_origin()}
        self.data["mission"] = m
        if zone is not None:
            self._go(zone, m["job"])

    # ── 주기 처리(0.5초) ──
    def tick(self):
        with self.lock:
            st = self.robot_status()
            s, place = st.get("state", ""), st.get("place", "")
            m = self.data.get("mission")
            now = _now()
            changed = False
            if m is not None:
                if s in MOVE_STATES:
                    m["seen_move"] = True
                if s in ("returning", "aligning"):
                    m["seen_home"] = True
                job = self._job(m["job"]) if m.get("job") is not None else None
                ph = m["phase"]
                arrived_here = (m["seen_move"] and s == "arrived" and place == m.get("zone"))
                at_home = (m["seen_move"] and s in ("idle", "") and (m["seen_home"] or m.get("zone") == HOME_ZONE))
                failed = (m["seen_move"] and s in ("idle", "", "delivery_error") and not at_home) or \
                         (not m["seen_move"] and now - m["sent"] > START_TIMEOUT and m.get("zone") is not None)
                going_home = m.get("zone") == HOME_ZONE
                if ph in ("to_caller", "to_dest"):
                    if (arrived_here and not going_home) or (going_home and at_home):
                        nxt = "at_caller" if ph == "to_caller" else "at_dest"
                        m["phase"] = nxt
                        if job:
                            self._set(job, nxt)
                        changed = True
                    elif failed:
                        if job:
                            self._set(job, "problem", problem=("로봇이 출발하지 않았습니다" if not m["seen_move"] else
                                                                "목적지에 도착하지 못했습니다(주행 실패)"),
                                      problem_phase=ph)
                        m["phase"] = "problem"
                        changed = True
                elif ph == "homing":
                    if at_home or (s in ("idle", "") and now - m["sent"] > START_TIMEOUT):
                        if job and job["status"] == "returning":
                            self._set(job, "done")
                        self.data["mission"] = None
                        changed = True
            # 로봇이 쉬면(원무과·대기 상태) 다음 호출 출발
            if self.data.get("mission") is None and s in ("idle", ""):
                nxt = next((j for j in self.data["jobs"] if j["status"] == "queued"), None)
                if nxt:
                    if nxt["caller"] == HOME_ID:              # 원무과 호출 = 로봇이 이미 여기
                        self._start_leg(nxt, "at_caller", None)
                        self._set(nxt, "at_caller")
                    else:
                        self._start_leg(nxt, "to_caller", self.zone(nxt["caller"]))
                        self._set(nxt, "to_caller")
                    changed = True
            if changed:
                self._save()
            else:
                self._lock_out()            # 해제 유지 신호(2초마다)

    def _loop(self):
        while True:
            try:
                self.tick()
            except Exception:
                traceback.print_exc()
            time.sleep(0.5)

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, daemon=True, name="delivery")
            self._thread.start()

    # ── 직원 명부·로그인 ──
    @staticmethod
    def _read_json(path, default):
        try:
            return json.loads(Path(path).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return default

    @staticmethod
    def _write_json(path, obj):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, path)

    def _load_staff(self):
        d = self._read_json(self.staff_path, None)
        if d is None:                                   # 처음: 과마다 예시 직원(번호 = 1 + 과 순번 + 직종)
            demo = []
            for k, (did, dname, _) in enumerate(self.depts):
                if did == HOME_ID:
                    demo.append({"no": "1000", "name": "원무과 직원(예시)", "role": "직원", "dept": did})
                    continue
                if k <= 2:
                    demo.append({"no": f"1{k}01", "name": f"{dname} 의사(예시)", "role": "의사", "dept": did})
                demo.append({"no": f"1{k}02", "name": f"{dname} 간호사(예시)", "role": "간호사", "dept": did})
            d = {"staff": demo}
            self._write_json(self.staff_path, d)
        return d

    def _who(self, st):
        return {"no": st["no"], "name": st["name"], "role": st["role"]}

    def staff_public(self, st):
        return dict(self._who(st), dept=st["dept"], deptName=self.name(st["dept"]), floor=self.dept_floor(st["dept"]))

    def login(self, no, ip=""):
        with self.lock:
            now = _now()
            cnt, first = self._fails.get(ip, [0, now])
            if now - first > 60:
                cnt, first = 0, now
            if cnt >= LOGIN_FAIL_LIMIT:
                return {"error": "번호를 여러 번 틀렸습니다. 1분 뒤에 다시 해 주세요."}
            no = str(no or "").strip()
            st = next((x for x in self.staff["staff"] if x["no"] == no), None)
            if st is None:
                self._fails[ip] = [cnt + 1, first]
                return {"error": "등록되지 않은 병원 번호입니다"}
            self._fails.pop(ip, None)
            tok = secrets.token_hex(24)
            self.sessions["tokens"][tok] = {"no": no, "t": now}
            self._write_json(self.sessions_path, self.sessions)
            return {"ok": True, "token": tok, "me": self.staff_public(st)}

    def me(self, token):
        """토큰 → 직원(명부에서 지워졌으면 None)."""
        with self.lock:
            ses = self.sessions["tokens"].get(str(token or ""))
            if not ses:
                return None
            return next((x for x in self.staff["staff"] if x["no"] == ses["no"]), None)

    def logout(self, token):
        with self.lock:
            if self.sessions["tokens"].pop(str(token or ""), None) is not None:
                self._write_json(self.sessions_path, self.sessions)
            return {"ok": True}

    def staff_list(self):
        with self.lock:
            return {"staff": [self.staff_public(x) for x in self.staff["staff"]], "roles": ROLES,
                    "depts": [{"id": d[0], "name": d[1]} for d in self.depts]}

    def staff_add(self, no, name, role, dept):
        with self.lock:
            no, name = str(no or "").strip(), str(name or "").strip()
            if not no or len(no) > 12 or not no.isalnum():
                return {"error": "병원 번호는 숫자·영문 12자 이내로 적어 주세요"}
            if not name or len(name) > 20:
                return {"error": "이름을 20자 이내로 적어 주세요"}
            if role not in ROLES:
                return {"error": "직종을 골라 주세요"}
            if dept not in self.by_id:
                return {"error": "소속 과를 골라 주세요"}
            if any(x["no"] == no for x in self.staff["staff"]):
                return {"error": "이미 등록된 번호입니다"}
            self.staff["staff"].append({"no": no, "name": name, "role": role, "dept": dept})
            self._write_json(self.staff_path, self.staff)
            return {"ok": True}

    def staff_remove(self, no):
        with self.lock:
            before = len(self.staff["staff"])
            self.staff["staff"] = [x for x in self.staff["staff"] if x["no"] != str(no)]
            if len(self.staff["staff"]) == before:
                return {"error": "없는 번호입니다"}
            self.sessions["tokens"] = {k: v for k, v in self.sessions["tokens"].items() if v["no"] != str(no)}
            self._write_json(self.staff_path, self.staff)
            self._write_json(self.sessions_path, self.sessions)
            return {"ok": True}

    # ── 화면 요청(로그인한 직원 st 기준: 자기 과에서만) ──
    @staticmethod
    def _clean_items(items):
        """화면에서 온 물품 목록 정리: [{type(30자), qty(1~99), note(60자)}], 이름 없는 줄은 버림."""
        clean = []
        for it in items if isinstance(items, list) else []:
            if not isinstance(it, dict):
                continue
            t = str(it.get("type", "")).strip()[:30]
            if not t:
                continue
            try:
                q = max(1, min(99, int(it.get("qty", 1))))
            except (TypeError, ValueError):
                q = 1
            clean.append({"type": t, "qty": q, "note": str(it.get("note", "")).strip()[:60]})
        return clean[:20]

    def call(self, st):
        with self.lock:
            dept = st["dept"]
            if any(j["caller"] == dept and j["status"] in ("queued", "to_caller", "at_caller", "problem")
                   for j in self.data["jobs"]):
                return {"error": "이미 우리 과에서 호출 중입니다"}
            job = {"id": self.data["next_id"], "caller": dept, "dest": None, "items": [], "status": "queued",
                   "created": _now(), "t": {"queued": _now()}, "called_by": self._who(st), "memo": "", "problem": ""}
            self.data["next_id"] += 1
            self.data["jobs"].append(job)
            self._save()
            ahead = sum(1 for j in self.data["jobs"] if j["status"] == "queued" and j["id"] < job["id"])
            busy = self.data.get("mission") is not None
            return {"ok": True, "job": self._view(job), "ahead": ahead + (1 if busy else 0)}

    def send(self, st, job_id, dest, items, memo=""):
        with self.lock:
            job = self._job(job_id)
            if not job or job["status"] != "at_caller":
                return {"error": "로봇이 우리 과에서 물품을 기다리는 상태가 아닙니다"}
            if job["caller"] != st["dept"]:
                return {"error": "호출한 과에서만 출발시킬 수 있습니다"}
            if dest not in self.by_id or dest == st["dept"]:
                return {"error": "보낼 곳을 다시 골라 주세요"}
            clean = self._clean_items(items)
            if not clean:
                return {"error": "실을 물품을 하나 이상 골라 주세요"}
            job["dest"], job["items"] = dest, clean
            job["send_memo"], job["sent_by"] = str(memo or "").strip()[:100], self._who(st)
            self._set(job, "to_dest")
            self._start_leg(job, "to_dest", self.zone(dest))
            self._save()
            return {"ok": True, "job": self._view(job)}

    def confirm(self, st, job_id, memo=""):
        with self.lock:
            job = self._job(job_id)
            if not job or job["status"] != "at_dest":
                return {"error": "수령 확인을 기다리는 배송이 아닙니다"}
            if job["dest"] != st["dept"]:
                return {"error": "받는 과에서만 수령 확인할 수 있습니다"}
            job["confirmed_by"], job["memo"] = self._who(st), str(memo or "").strip()[:100]
            if job["dest"] == HOME_ID:                     # 원무과로 온 배송: 로봇이 이미 원무과
                self._set(job, "done")
                self.data["mission"] = None
            else:
                self._set(job, "returning")
                self._start_leg(job, "homing", HOME_ZONE)
            self._save()
            return {"ok": True, "job": self._view(job)}

    def cancel(self, st, job_id):
        with self.lock:
            job = self._job(job_id)
            if not job or job["status"] not in OPEN:
                return {"error": "취소할 수 없는 상태입니다"}
            if st["dept"] not in (job["caller"], job.get("dest")):
                return {"error": "보낸 과나 받는 과에서만 취소할 수 있습니다"}
            was = job["status"]
            self._set(job, "canceled", canceled_by=self._who(st), canceled_at_phase=was)
            m = self.data.get("mission")
            if m is not None and m.get("job") == job_id:
                # 로봇이 이 작업 중 → 원무과로 돌려보냄. 이미 원무과에 서 있으면(원무과 호출·원무과 도착) 그대로
                at_home_now = (m["phase"] == "at_caller" and job["caller"] == HOME_ID) or \
                              (m["phase"] == "at_dest" and job.get("dest") == HOME_ID)
                if at_home_now:
                    self.data["mission"] = None
                else:
                    self._start_leg(None, "homing", HOME_ZONE)
            self._save()
            return {"ok": True, "job": self._view(job)}

    def retry(self, st, job_id):
        with self.lock:
            job = self._job(job_id)
            m = self.data.get("mission")
            if not job or job["status"] != "problem" or not m or m.get("job") != job_id:
                return {"error": "다시 시도할 수 있는 상태가 아닙니다"}
            if st["dept"] not in (job["caller"], job.get("dest")):
                return {"error": "보낸 과나 받는 과에서만 다시 시도할 수 있습니다"}
            ph = job.get("problem_phase", "to_caller")
            zone = self.zone(job["caller"] if ph == "to_caller" else job["dest"])
            self._set(job, ph, problem="")
            self._start_leg(job, ph, zone)
            self._save()
            return {"ok": True, "job": self._view(job)}

    # ── 물품 신청(과 → 원무과 메모, 로봇은 안 움직임) ──
    def _req(self, rid):
        return next((q for q in self.data["requests"] if q["id"] == rid), None)

    def request_add(self, st, items, dest, memo="", urgent=False):
        with self.lock:
            if st["dept"] == HOME_ID:
                return {"error": "원무과는 '신청함'에서 각 과의 신청을 받아요"}
            dest = dest or st["dept"]
            if dest not in self.by_id or dest == HOME_ID:
                return {"error": "받을 곳을 다시 골라 주세요"}
            clean = self._clean_items(items)
            memo = str(memo or "").strip()[:200]
            if not clean and not memo:
                return {"error": "필요한 물품을 고르거나 메모에 적어 주세요"}
            now = _now()
            q = {"id": self.data["next_req"], "dept": st["dept"], "by": self._who(st), "items": clean, "dest": dest,
                 "memo": memo, "urgent": bool(urgent), "status": "new", "created": now, "t": {"new": now}, "reply": ""}
            self.data["next_req"] += 1
            self.data["requests"].append(q)
            self._save()
            return {"ok": True, "request": self._req_view(q)}

    def _req_home_only(self, st, rid, allowed):
        """원무과 직원만 · 지금 상태가 allowed 인 신청만 → (신청, 오류)"""
        if st["dept"] != HOME_ID:
            return None, {"error": "원무과에서만 할 수 있어요"}
        q = self._req(rid)
        if not q or q["status"] not in allowed:
            return None, {"error": "이미 처리됐거나 없는 신청이에요"}
        return q, None

    def request_ack(self, st, rid, reply=""):
        """원무과: 신청을 읽고 확인(신청한 과 화면에 '원무과 확인')."""
        with self.lock:
            q, err = self._req_home_only(st, rid, ("new",))
            if err:
                return err
            q["status"], q["read_by"] = "read", self._who(st)
            q["t"]["read"] = _now()
            if str(reply or "").strip():
                q["reply"] = str(reply).strip()[:100]
            self._save()
            return {"ok": True, "request": self._req_view(q)}

    def request_done(self, st, rid, reply=""):
        """원무과: 준비·전달까지 끝냄(확인을 건너뛰어도 됨)."""
        with self.lock:
            q, err = self._req_home_only(st, rid, REQ_OPEN)
            if err:
                return err
            now = _now()
            if q["status"] == "new":                    # 확인 없이 바로 완료 → 확인도 같이 기록
                q["read_by"] = self._who(st)
                q["t"]["read"] = now
            q["status"], q["done_by"] = "done", self._who(st)
            q["t"]["done"] = now
            if str(reply or "").strip():
                q["reply"] = str(reply).strip()[:100]
            self._save()
            return {"ok": True, "request": self._req_view(q)}

    def request_cancel(self, st, rid):
        """신청한 과: 아직 처리 전이면 취소."""
        with self.lock:
            q = self._req(rid)
            if not q or q["status"] not in REQ_OPEN:
                return {"error": "취소할 수 없는 신청이에요"}
            if q["dept"] != st["dept"]:
                return {"error": "신청한 과에서만 취소할 수 있어요"}
            q["status"], q["canceled_by"] = "canceled", self._who(st)
            q["t"]["canceled"] = _now()
            self._save()
            return {"ok": True, "request": self._req_view(q)}

    def _req_view(self, q):
        v = dict(q)
        v["deptName"] = self.name(q["dept"])
        v["destName"] = self.name(q.get("dest"))
        v["statusKo"] = REQ_STATUS_KO.get(q["status"], q["status"])
        return v

    def requests_for(self, st):
        """원무과 = 모든 과의 신청, 다른 과 = 우리 과 신청만. 처리 전 전부 + 끝난 것은 최근 며칠."""
        since = _now() - REQ_SHOW_DAYS * 24 * 3600
        out = []
        for q in self.data["requests"]:
            if st is None or (st["dept"] != HOME_ID and q["dept"] != st["dept"]):
                continue
            if q["status"] in REQ_OPEN or q.get("created", 0) > since:
                out.append(self._req_view(q))
        return out

    # ── 화면 상태 ──
    def _view(self, j):
        v = dict(j)
        v["callerName"] = self.name(j["caller"])
        v["destName"] = self.name(j.get("dest")) if j.get("dest") else ""
        v["statusKo"] = STATUS_KO.get(j["status"], j["status"])
        return v

    def robot_view(self):
        st = self.robot_status()
        s, place = st.get("state", ""), st.get("place", "")
        pn = self.zone_name(place)
        m = self.data.get("mission")
        if s in ("", "idle"):
            label = "원무과에서 대기 중" if m is None or m.get("zone") in (None, HOME_ZONE) else "멈춤"
        elif s == "departing":
            label = f"{pn} 쪽으로 출발 준비(방향 맞추는 중)"
        elif s == "moving":
            label = f"{pn}(으)로 이동 중"
        elif s == "arrived":
            label = f"{pn}에서 정지 · 다음 지시 대기" if st.get("hold") else f"{pn} 길 안내 도착(곧 복귀)"
        elif s == "returning":
            label = "원무과로 복귀 중"
        elif s == "aligning":
            label = "원무과 도착 · 방향 맞추는 중"
        elif s == "delivery_error":
            label = f"{pn} 지시 오류({st.get('reason', '')})"
        else:
            label = s
        return {"state": s, "place": pn, "zone": place, "label": label, "remaining_m": st.get("remaining_m"),
                "progress": st.get("progress"), "mission": m, "updated_at": st.get("updated_at")}

    def state(self, st=None):
        with self.lock:
            day_ago = _now() - 24 * 3600
            jobs = [self._view(j) for j in self.data["jobs"] if j["status"] in OPEN or j.get("created", 0) > day_ago]
            queue = [j["id"] for j in self.data["jobs"] if j["status"] == "queued"]
            return {"robot": self.robot_view(), "jobs": jobs, "queue": queue,
                    "me": self.staff_public(st) if st else None,
                    "depts": [{"id": d[0], "name": d[1], "floor": self.dept_floor(d[0])} for d in self.depts],
                    "itemTypes": ITEM_TYPES, "homeId": HOME_ID, "homeZone": HOME_ZONE, "lock": self.lock_view(),
                    "floors": self.floors(), "robotFloor": ROBOT_FLOOR,
                    "requests": self.requests_for(st), "now": _now()}

#!/usr/bin/env python3
"""로봇 시스템 내보내기 — 보드의 실제 작업 폴더에서 공개해도 되는 것만 robot/ 으로 복사하고 검사한다.

    python3 -I tools/export_robot.py           # robot/kiosk, robot/ros2_ws/src 를 새로 만들고 검사
    python3 -I tools/export_robot.py --check   # 복사하지 않고 지금 robot/ 만 검사

원본(보드 기준 기본값, 환경 변수로 바꿀 수 있음):
    KIOSK_SRC = /mnt/ssd/projects/myproject   키오스크 화면·음성·AI·주행 연동 — git 이 추적하는 파일만
    ROS_SRC   = /mnt/ssd/cart_ros2/src        ROS 2 패키지 — 아래 ROS_PACKAGES 만, 실제 폴더 기준

공개하지 않는 것(복사 단계에서 빼고, 검사 단계에서 한 번 더 막는다):
    환자·직원 자료(data/), 키·PIN(.admin_pin, .rrn_key, .openai_key, .env), 로그, 음성 받아쓰기 기록(bus/, outputs/),
    카메라 사진(result_outputs/), 모델 파일(whisper·Gemma·TTS·비전), 내부 작업 노트(HANDOFF·PROGRESS 등),
    사람 이름이 적힌 평면도 그림, 백업·임시 파일, 58 MB 3D 모형(cart_body.dae).
보드 로그인 사용자 이름(이 스크립트를 실행한 계정, 또는 BOARD_USER)은 'robot' 으로 바꿔 쓴다
(설치 스크립트의 기본 사용자·홈 경로). 그 이름은 이 파일에도 적지 않는다.
"""
from __future__ import annotations

import argparse
import getpass
import os
import re
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
OUT = REPO / "robot"
OUT_KIOSK = OUT / "kiosk"
OUT_ROS = OUT / "ros2_ws" / "src"

KIOSK_SRC = Path(os.environ.get("KIOSK_SRC", "/mnt/ssd/projects/myproject"))
ROS_SRC = Path(os.environ.get("ROS_SRC", "/mnt/ssd/cart_ros2/src"))

# ── 키오스크: git 이 추적하는 파일 중 이 폴더·파일만 ──
KIOSK_INCLUDE = ("scripts/", "src/", "sim/", "config/", "tts_enabled.txt")
KIOSK_EXCLUDE = [
    r"^src/assets/Screenshot",      # 4층 평면도 캡처 — 방마다 사람 이름이 적혀 있음(화면에서 쓰지 않음)
    r"(^|/)\.gitkeep$",
]

# ── ROS 2: 실제로 쓰는 패키지만(브링업·주행·라이다·IMU·모터, 키오스크가 가져다 쓰는 llm·stt 코드) ──
ROS_PACKAGES = [
    "hospital_mission",                       # 주행(Nav2 설정·지도·목적지), 목적지 처리기, 카메라 장애물 보조
    "agv_body",                               # 브링업(로봇 모형·센서·EKF 묶음)
    "agv_mapping",                            # 지도 작성 + EKF 설정(브링업이 씀)
    "sllidar_ros2",                           # RPLIDAR 2대
    "laser_filters",                          # 라이다 필터
    "ira_laser_tools",                        # 라이다 2대 → /scan_multi 병합
    "roboteq_controller_ros-galactic-devel",  # 모터 컨트롤러
    "ros2_differential_drive-ros2",           # 차동 구동 오도메트리
    "2th_NtrexAHRS_lib_ROS",                  # IMU(stella_ahrs)
    "llm_package/llm",                        # 목적지 매칭 함수(키오스크 서버가 import)
    "stt_package/stt",                        # 받아쓰기 후처리(키오스크 서버가 import)
]
# 패키지 안에서 통째로 빼는 폴더 이름
ROS_SKIP_DIRS = {".git", "__pycache__", "build", "install", "log", ".venv", "venv", "bus",
                 "outputs", "output", "models", "whisper.cpp", "result_outputs"}
ROS_SKIP_FILE_RES = [
    r"\.egg-info(/|$)",
    r"\.(bak|orig|save|swp|swo|stale|zip|pyc)$",
    r"(bak|backup)",                          # *.bak_*, *_backup.json, .backup_remote_rviz …
    r"~$", r"\(copy\)",
    r"\.(py|yaml|json|txt|xml|pgm|cpp|hpp|h|lua|urdf|rviz)\.[^/]+$",   # agv.yaml.speed_bak.123 같은 변형(.launch.py 는 진짜 파일)
    r"^llm_package/llm/\.llm_processed_files\.json$",                      # 받아쓰기 처리 기록
    r"^agv_body/urdf/cart_body\.dae$",        # 58 MB — 깃허브 권장 크기를 넘음(RViz 모양만 안 보임)
]
# hospital_mission/map 은 주행이 쓰는 지도와 목적지 정의만(예전 지도·안내도 사진은 뺌)
MAP_KEEP = {"my_map.pgm", "my_map.yaml", "map_labels.json"}

# ── 공개 전 검사 ──
FORBIDDEN_NAMES = [
    r"(^|/)\.admin_pin$", r"(^|/)\.rrn_key$", r"(^|/)\.openai_key$", r"(^|/)\.env(\..*)?$",
    r"(^|/)7839\.jpg$", r"(^|/)Screenshot", r"(^|/)logs?/", r"(^|/)bus/", r"(^|/)result_outputs/",
    r"^kiosk/data/", r"\.(gguf|ggml|pt|pth|onnx|engine|safetensors|ckpt)$", r"(^|/)ggml-[^/]*\.bin$",
    r"(^|/)HANDOFF\.md$", r"(^|/)PROGRESS\.md$", r"(^|/)CLAUDE\.md$",
]
BOARD_USER = os.environ.get("BOARD_USER") or getpass.getuser()
USER_RE = re.compile(r"(?<![A-Za-z0-9_])" + re.escape(BOARD_USER) + r"(?![A-Za-z0-9_])")

FORBIDDEN_TEXT = [
    (USER_RE.pattern, "보드 사용자 이름"),
    (r"/home/(?!robot/|<)[A-Za-z0-9_.-]+/", "개인 홈 폴더 경로"),
    (r"tail[0-9a-f]{6}\.ts\.net", "Tailscale 고정 주소"),
    (r"sk-[A-Za-z0-9_-]{20,}", "API 키"),
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----", "개인 키"),
    (r"(?<!\d)\d{6}-[1-4]\d{6}(?!\d)", "주민등록번호 형식"),
    (r"[A-Za-z0-9._%+-]+@(gmail|naver|daum|hanmail|kakao|nate)\.(com|net)", "개인 메일 주소"),
]
# 허용: 입력 안내에 쓰는 예시 주민번호, 원래 패키지 작성자 표기
ALLOWED_TEXT = {"900101-1234567", "ben.bongalon@gmail.com"}
# 남이 만든 공개 패키지(원작자 메일 표기가 라이선스·저작권 줄에 있음) — 메일 검사만 건너뛴다
THIRD_PARTY = tuple("ros2_ws/src/" + p + "/" for p in (
    "sllidar_ros2", "laser_filters", "ira_laser_tools", "roboteq_controller_ros-galactic-devel",
    "ros2_differential_drive-ros2", "2th_NtrexAHRS_lib_ROS"))
# 그림 파일은 사람이 직접 보고 확인한 것만 허용(글자로 검사할 수 없으므로)
REVIEWED_IMAGES = [
    r"^kiosk/src/assets/app-icons/[a-z-]+-(192|512)\.png$",   # 앱 아이콘(make_app_icons.py 로 만든 그림)
    r"^kiosk/src/assets/flat_map_(guide|guide_m|labeled)\.png$",  # 1층 안내도(진료과 이름만)
    r"^kiosk/src/assets/floor-4f\.svg$",                       # 방 번호만
    r"^ros2_ws/src/hospital_mission/map/my_map\.pgm$",         # 라이다로 만든 점유 지도
    r"^ros2_ws/src/sllidar_ros2/rplidar_A[12]\.png$",          # 공개 패키지 설명 그림(라이다 좌표축)
    r"^ros2_ws/src/laser_filters/doc/node_organization\.svg$",  # 공개 패키지 설명 그림(필터 구조)
    r"^ros2_ws/src/ros2_differential_drive-ros2/images/crosshair\.jpg$",  # 십자선
]
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".bmp", ".pgm", ".ppm", ".ico", ".tif", ".tiff"}
MAX_FILE = 10 * 1024 * 1024


def fail(msg: str) -> None:
    print(f"[내보내기] 중단: {msg}", file=sys.stderr)
    sys.exit(1)


def is_text(data: bytes) -> bool:
    if b"\0" in data[:8192]:
        return False
    try:
        data.decode("utf-8")
        return True
    except UnicodeDecodeError:
        return False


def copy_one(src: Path, dst: Path, stats: dict) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.is_symlink():
        target = os.readlink(src)
        if os.path.isabs(target) or ".." in Path(target).parts:
            fail(f"바깥을 가리키는 링크: {src} -> {target}")
        os.symlink(target, dst)
        stats["links"] += 1
        return
    data = src.read_bytes()
    if is_text(data):
        text, n = USER_RE.subn("robot", data.decode("utf-8"))
        if n:
            stats["renamed"] += n
            stats["renamed_files"].append(str(dst.relative_to(OUT)))
        data = text.encode("utf-8")
    dst.write_bytes(data)
    shutil.copymode(src, dst)
    stats["files"] += 1
    stats["bytes"] += len(data)


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


def export_kiosk(stats: dict) -> str:
    if not (KIOSK_SRC / ".git").exists():
        fail(f"키오스크 원본이 git 저장소가 아님: {KIOSK_SRC}")
    files = git(KIOSK_SRC, "ls-files", "-z").split("\0")
    ex = [re.compile(p) for p in KIOSK_EXCLUDE]
    for rel in sorted(f for f in files if f):
        if not rel.startswith(KIOSK_INCLUDE) or any(p.search(rel) for p in ex):
            continue
        src = KIOSK_SRC / rel
        if not src.exists() and not src.is_symlink():
            continue                                   # 추적 중이지만 지워진 파일
        copy_one(src, OUT_KIOSK / rel, stats)
    head = git(KIOSK_SRC, "rev-parse", "--short", "HEAD").strip()
    branch = git(KIOSK_SRC, "rev-parse", "--abbrev-ref", "HEAD").strip()
    dirty = git(KIOSK_SRC, "status", "--porcelain", "--untracked-files=no", "--", *KIOSK_INCLUDE).strip()
    return f"{branch} {head}" + (" (+커밋 안 된 변경)" if dirty else "")


def export_ros(stats: dict) -> None:
    skip = [re.compile(p) for p in ROS_SKIP_FILE_RES]
    for pkg in ROS_PACKAGES:
        root = ROS_SRC / pkg
        if not root.is_dir():
            fail(f"ROS 패키지가 없음: {root}")
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(d for d in dirnames
                                 if d not in ROS_SKIP_DIRS and not d.endswith(".egg-info"))
            for name in sorted(filenames):
                src = Path(dirpath) / name
                rel = src.relative_to(ROS_SRC).as_posix()
                if any(p.search(rel) for p in skip):
                    continue
                if rel.startswith("hospital_mission/map/") and name not in MAP_KEEP:
                    continue
                copy_one(src, OUT_ROS / rel, stats)


def check() -> list[str]:
    problems: list[str] = []
    names = [re.compile(p) for p in FORBIDDEN_NAMES]
    texts = [(re.compile(p), why) for p, why in FORBIDDEN_TEXT]
    images = [re.compile(p) for p in REVIEWED_IMAGES]
    count = 0
    for path in sorted(OUT.rglob("*")):
        if path.is_dir() and not path.is_symlink():
            continue
        rel = path.relative_to(OUT).as_posix()
        if rel in ("README.md", "EXPORTED_FROM.txt"):
            continue
        count += 1
        for p in names:
            if p.search(rel):
                problems.append(f"공개 금지 파일: {rel}")
        if path.is_symlink():
            continue
        size = path.stat().st_size
        if size > MAX_FILE:
            problems.append(f"너무 큰 파일({size // 1024 // 1024} MB): {rel}")
        if path.suffix.lower() in IMAGE_EXT and not any(p.search(rel) for p in images):
            problems.append(f"직접 확인하지 않은 그림: {rel}")
        data = path.read_bytes()
        if not is_text(data):
            continue
        text = data.decode("utf-8")
        for p, why in texts:
            if why == "개인 메일 주소" and rel.startswith(THIRD_PARTY):
                continue
            for m in p.finditer(text):
                if m.group(0) in ALLOWED_TEXT:
                    continue
                line = text.count("\n", 0, m.start()) + 1
                problems.append(f"{why}: {rel}:{line}")
                break
    if count == 0:
        problems.append("robot/ 에 내보낸 파일이 없음")
    return problems


def main() -> None:
    ap = argparse.ArgumentParser(description="로봇 시스템을 robot/ 으로 내보내고 공개 전 검사")
    ap.add_argument("--check", action="store_true", help="복사 없이 검사만")
    args = ap.parse_args()
    if BOARD_USER in ("root", "robot") or len(BOARD_USER) < 2:
        fail(f"보드 로그인 계정으로 실행하세요(지금: {BOARD_USER}). 다른 계정이면 BOARD_USER=<이름> 으로 알려 주세요.")

    if not args.check:
        for d in (OUT_KIOSK, OUT / "ros2_ws"):       # 이 스크립트가 만드는 폴더만 새로 만든다
            if d.exists():
                shutil.rmtree(d)
        stats = {"files": 0, "bytes": 0, "links": 0, "renamed": 0, "renamed_files": []}
        kiosk_rev = export_kiosk(stats)
        export_ros(stats)
        (OUT / "EXPORTED_FROM.txt").write_text(
            "이 폴더는 tools/export_robot.py 가 보드의 실제 작업 폴더에서 만든 것입니다. 직접 고치지 마세요.\n"
            f"내보낸 날: {date.today().isoformat()}\n"
            f"키오스크 원본 커밋: {kiosk_rev}\n"
            f"ROS 2 패키지: {', '.join(ROS_PACKAGES)}\n",
            encoding="utf-8")
        print(f"[내보내기] 파일 {stats['files']}개({stats['bytes'] / 1024 / 1024:.1f} MB), 링크 {stats['links']}개")
        print(f"[내보내기] 키오스크 원본: {kiosk_rev}")
        if stats["renamed"]:
            print(f"[내보내기] 사용자 이름 → robot: {stats['renamed']}곳, 파일 {len(stats['renamed_files'])}개")

    problems = check()
    if problems:
        print(f"[검사] 문제 {len(problems)}건 — 고친 뒤 다시 실행하세요:", file=sys.stderr)
        for p in problems:
            print("  - " + p, file=sys.stderr)
        sys.exit(1)
    print("[검사] 통과 — 공개 금지 파일·문자열 없음, 그림은 모두 확인된 것, 10 MB 넘는 파일 없음")


if __name__ == "__main__":
    main()

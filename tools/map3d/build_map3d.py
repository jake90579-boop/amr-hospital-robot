#!/usr/bin/env python3
"""로봇 지도(ROS map_server 의 pgm + yaml) → 3D 모델(.glb) + 지도 정보(.json).

    python3 tools/map3d/build_map3d.py \
        --map    <cart_ros2>/src/hospital_mission/map/my_map.yaml \
        --labels <cart_ros2>/src/hospital_mission/map/map_labels.json \
        --out    site/assets/map

만드는 것
  hospital_1f.glb    벽(높이 2.4 m)·기둥·바닥. 좌표는 로봇 지도 좌표 그대로(미터).
                     glTF 는 Y 가 위쪽이라  지도 (x, y) → glTF (x, 0, -y).
  map_meta.json      지도 범위, 목적지(이름·좌표·방향), 목적지 사이 주행 경로(체험·관제 데모용).

벽은 '로봇이 다닐 수 있는 곳(free)'의 윤곽을 직선으로 정리해서 세운다. 지도에 찍힌 점 하나하나를
벽으로 세우면 계단처럼 울퉁불퉁해지기 때문이다. 경로는 벽에서 떨어진 쪽을 좋아하는 최단 경로다
(실제 Nav2 경로와 똑같지는 않다 — 화면 연출용).
"""
import argparse
import json
import math
import struct
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

WALL_H = 2.4        # 벽 높이 (m)
WALL_T = 0.12       # 벽 두께 (m)
SIMPLIFY_PX = 1.2   # 벽 윤곽 직선화 허용 오차 (픽셀)
MIN_HOLE_PX = 40    # 이보다 작은 구멍은 지도 잡음으로 보고 메움(기둥은 남김)
PATH_CELL = 0.10    # 경로 계산 격자 (m)
ROBOT_R = 0.35      # 로봇 반지름 (m) — 이보다 벽에 가까운 곳은 지나가지 않음
PREFER_CLEAR = 1.0  # 벽에서 이만큼(m) 안쪽이면 비용을 더 매겨 복도 가운데로 가게 함

# 보이는 이름 (지도 이름 → 화면 이름 4개 언어, 종류, 키오스크 목적지 id(src/js/data/locations.js)).
# '초기 위치'는 로봇 대기 자리 = 원무과 홀. 산부인과의 키오스크 id 'wonmu' 는 예전 이름 그대로다.
DISPLAY = {
    "초기 위치": ("원무과", "Reception", "受付", "挂号收费处", "home", "reception"),
    "산부인과": ("산부인과", "Obstetrics & Gynecology", "産婦人科", "妇产科", "dept", "wonmu"),
    "내과": ("내과", "Internal Medicine", "内科", "内科", "dept", "internal"),
    "외과": ("외과", "Surgery", "外科", "外科", "dept", "surgery"),
    "영상의학과": ("영상의학과", "Radiology", "放射線科", "放射科", "dept", "pharmacy"),
    "소아청소년과": ("소아청소년과", "Pediatrics", "小児科", "儿科", "dept", "pediatric"),
    "마취통증의학과": ("마취통증의학과", "Anesthesiology", "麻酔科", "麻醉疼痛科", "dept", "pain"),
    "진단검사의학과": ("진단검사의학과", "Laboratory Medicine", "臨床検査科", "检验科", "dept", "labmed"),
    "화장실": ("화장실", "Restroom", "お手洗い", "洗手间", "facility", "toilet"),
}


# ---------------------------------------------------------------- 지도 읽기
def load_map(yaml_path):
    meta = {}
    for line in Path(yaml_path).read_text(encoding="utf-8").splitlines():
        if ":" in line and not line.lstrip().startswith("#"):
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    img = np.array(Image.open(Path(yaml_path).parent / meta["image"]))
    res = float(meta["resolution"])
    ox, oy = [float(t) for t in meta["origin"].strip("[]").split(",")][:2]
    negate = int(meta.get("negate", "0"))
    occ_t = float(meta.get("occupied_thresh", "0.65"))
    free_t = float(meta.get("free_thresh", "0.25"))
    p = img.astype(np.float32) / 255.0 if negate else (255.0 - img.astype(np.float32)) / 255.0
    # 이 지도는 free_thresh 가 0.25 라 회색 '모르는 곳'(205 → 0.196)도 free 로 계산된다.
    # 3D 바닥은 확실히 빈 흰색 칸만 쓴다.
    free = p < min(free_t, 0.1)
    occ = p > occ_t
    return free, occ, res, ox, oy


def clean_free(free):
    """가장 큰 이어진 free 영역만 남기고, 작은 구멍(잡음)은 메운다."""
    m = free.astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    big = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
    m = (lab == big).astype(np.uint8)
    inv = 1 - m
    n, lab, stats, _ = cv2.connectedComponentsWithStats(inv, connectivity=4)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        touches_edge = x == 0 or y == 0 or x + w == m.shape[1] or y + h == m.shape[0]
        if not touches_edge and area < MIN_HOLE_PX:
            m[lab == i] = 1
    return m


# ---------------------------------------------------------------- 기하
class Mesh:
    def __init__(self):
        self.pos, self.nrm, self.idx = [], [], []

    def quad(self, v, want):
        """v: 꼭짓점 4개(glTF 좌표), want: 바깥쪽 방향. 감는 방향을 바깥쪽에 맞춘다."""
        v = [np.asarray(p, dtype=np.float64) for p in v]
        n = np.cross(v[1] - v[0], v[2] - v[0])
        if np.dot(n, want) < 0:
            v = v[::-1]
            n = -n
        ln = np.linalg.norm(n)
        if ln < 1e-12:
            return
        n = n / ln
        b = len(self.pos)
        self.pos.extend(v)
        self.nrm.extend([n] * 4)
        self.idx.extend([b, b + 1, b + 2, b, b + 2, b + 3])

    def arrays(self):
        return (np.array(self.pos, np.float32), np.array(self.nrm, np.float32),
                np.array(self.idx, np.uint32))


def g(x, y, z=0.0):
    """지도 좌표 (x, y, 높이 z) → glTF 좌표."""
    return (x, z, -y)


def add_wall(sides, tops, p0, p1, t=WALL_T, h=WALL_H):
    d = p1 - p0
    L = float(np.hypot(*d))
    if L < 1e-6:
        return
    d = d / L
    n = np.array([-d[1], d[0]])
    a = p0 - d * t / 2
    b = p1 + d * t / 2
    c = [a + n * t / 2, b + n * t / 2, b - n * t / 2, a - n * t / 2]   # 바닥 네 모서리(둘레 순)
    ctr = (a + b) / 2
    for i in range(4):
        q0, q1 = c[i], c[(i + 1) % 4]
        mid = (q0 + q1) / 2
        out = mid - ctr
        sides.quad([g(*q0), g(*q1), g(*q1, h), g(*q0, h)], np.array(g(out[0], out[1])))
    tops.quad([g(*c[0], h), g(*c[1], h), g(*c[2], h), g(*c[3], h)], np.array([0, 1, 0]))


def px_to_world(col, row, H, res, ox, oy):
    return np.array([ox + (col + 0.5) * res, oy + (H - row - 0.5) * res])


def build_walls(mask, res, ox, oy):
    H = mask.shape[0]
    contours, _ = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    sides, tops = Mesh(), Mesh()     # 윗면은 따로(위에서 보면 평면도처럼 진한 선으로 보이게)
    outlines = []
    for cnt in contours:
        if len(cnt) < 4:
            continue
        ap = cv2.approxPolyDP(cnt, SIMPLIFY_PX, True).reshape(-1, 2)
        pts = [px_to_world(c, r, H, res, ox, oy) for c, r in ap]
        outlines.append([[round(float(p[0]), 3), round(float(p[1]), 3)] for p in pts])
        for i in range(len(pts)):
            add_wall(sides, tops, pts[i], pts[(i + 1) % len(pts)])
    return sides, tops, outlines


def build_floor(mask, res, ox, oy):
    """free 영역을 직사각형으로 묶어(행 단위 구간 → 세로로 이어 붙임) 바닥 면을 만든다."""
    H, W = mask.shape
    rects, open_ = [], {}
    for r in range(H + 1):
        runs = set()
        if r < H:
            row = np.concatenate([[0], mask[r], [0]]).astype(np.int8)
            dif = np.diff(row)
            starts, ends = np.where(dif == 1)[0], np.where(dif == -1)[0]
            runs = set(zip(starts.tolist(), ends.tolist()))
        nxt = {}
        for key, r0 in open_.items():
            if key in runs:
                nxt[key] = r0
            else:
                rects.append((r0, r, key[0], key[1]))     # 행 r0..r-1, 열 c0..c1-1
        for key in runs:
            if key not in nxt:
                nxt[key] = r
        open_ = nxt
    mesh = Mesh()
    for r0, r1, c0, c1 in rects:
        x0, x1 = ox + c0 * res, ox + c1 * res
        y1, y0 = oy + (H - r0) * res, oy + (H - r1) * res
        mesh.quad([g(x0, y0), g(x1, y0), g(x1, y1), g(x0, y1)], np.array([0, 1, 0]))
    return mesh, len(rects)


# ---------------------------------------------------------------- 경로
def build_paths(mask, res, ox, oy, places):
    H, W = mask.shape
    k = max(1, int(round(PATH_CELL / res)))
    h2, w2 = H // k, W // k
    sub = mask[: h2 * k, : w2 * k].reshape(h2, k, w2, k).min(axis=(1, 3)).astype(np.uint8)
    cell = res * k
    clear = cv2.distanceTransform(sub, cv2.DIST_L2, 5) * cell           # 벽까지 거리(m)
    ok = clear >= ROBOT_R
    idx = -np.ones(sub.shape, np.int64)
    idx[ok] = np.arange(int(ok.sum()))
    penalty = 1.0 + 3.0 * np.clip((PREFER_CLEAR - clear) / PREFER_CLEAR, 0, 1)
    rows, cols, wts = [], [], []
    for dr, dc in [(0, 1), (1, 0), (1, 1), (1, -1)]:      # 8방향(양방향 간선으로 넣음)
        ra = slice(0, h2 - dr) if dr >= 0 else slice(-dr, h2)
        rb = slice(dr, h2) if dr >= 0 else slice(0, h2 + dr)
        ca = slice(0, w2 - dc) if dc >= 0 else slice(-dc, w2)
        cb = slice(dc, w2) if dc >= 0 else slice(0, w2 + dc)
        a, b = idx[ra, ca], idx[rb, cb]
        pa, pb = penalty[ra, ca], penalty[rb, cb]
        both = (a >= 0) & (b >= 0)
        step = math.hypot(dr, dc) * cell
        w = step * (pa[both] + pb[both]) / 2
        rows += [a[both], b[both]]
        cols += [b[both], a[both]]
        wts += [w, w]
    n = int(ok.sum())
    graph = csr_matrix((np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n))
    rc = np.argwhere(ok)                                                # 노드 번호 → (행, 열)

    def node_of(x, y):
        """지도 좌표에서 가장 가까운 '지나갈 수 있는' 격자 칸."""
        c = (x - ox) / cell - 0.5
        r = (H - (y - oy) / res) / k - 0.5
        d2 = (rc[:, 0] - r) ** 2 + (rc[:, 1] - c) ** 2
        return int(np.argmin(d2))

    def world(node):
        r, c = rc[node]
        return ox + (c + 0.5) * cell, oy + (H - (r + 0.5) * k) * res

    srcs = [node_of(p["x"], p["y"]) for p in places]
    dist, pred = dijkstra(graph, directed=True, indices=srcs, return_predecessors=True)
    paths = {}
    for i, pi in enumerate(places):
        for j, pj in enumerate(places):
            if j <= i:
                continue
            t = srcs[j]
            if not np.isfinite(dist[i, t]):
                print(f"  ! 경로 없음: {pi['id']} → {pj['id']}")
                continue
            seq = [t]
            while seq[-1] != srcs[i]:
                seq.append(int(pred[i, seq[-1]]))
            seq.reverse()
            pts = np.array([world(s) for s in seq], np.float32)
            simp = cv2.approxPolyDP(pts.reshape(-1, 1, 2), 0.3, False).reshape(-1, 2)   # 격자 계단 없애기
            poly = [[pi["x"], pi["y"]]] + simp.tolist()[1:-1] + [[pj["x"], pj["y"]]]
            poly = chaikin(np.array(poly), 3)                                            # 모서리 둥글게
            length = float(np.sum(np.hypot(*np.diff(poly, axis=0).T)))
            paths[f"{pi['id']}|{pj['id']}"] = {
                "length": round(length, 2),
                "points": [[round(float(x), 2), round(float(y), 2)] for x, y in poly],
            }
    return paths


def chaikin(p, it):
    for _ in range(it):
        q = [p[0]]
        for a, b in zip(p[:-1], p[1:]):
            q += [0.75 * a + 0.25 * b, 0.25 * a + 0.75 * b]
        q.append(p[-1])
        p = np.array(q)
    return p


# ---------------------------------------------------------------- glb 쓰기
def srgb_to_linear(hexcol):
    c = [int(hexcol[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return [round(((v + 0.055) / 1.055) ** 2.4 if v > 0.04045 else v / 12.92, 4) for v in c] + [1.0]


def write_glb(path, meshes):
    bin_ = bytearray()
    views, accs, gmeshes, mats, nodes = [], [], [], [], []

    def view(data, target):
        while len(bin_) % 4:
            bin_.append(0)
        views.append({"buffer": 0, "byteOffset": len(bin_), "byteLength": len(data), "target": target})
        bin_.extend(data)
        return len(views) - 1

    for i, (name, mesh, color, rough) in enumerate(meshes):
        pos, nrm, idx = mesh.arrays()
        accs.append({"bufferView": view(pos.astype("<f4").tobytes(), 34962), "componentType": 5126,
                     "count": len(pos), "type": "VEC3",
                     "min": pos.min(0).tolist(), "max": pos.max(0).tolist()})
        a_pos = len(accs) - 1
        accs.append({"bufferView": view(nrm.astype("<f4").tobytes(), 34962), "componentType": 5126,
                     "count": len(nrm), "type": "VEC3"})
        a_nrm = len(accs) - 1
        if len(pos) < 65536:
            data, ctype = idx.astype("<u2").tobytes(), 5123
        else:
            data, ctype = idx.astype("<u4").tobytes(), 5125
        accs.append({"bufferView": view(data, 34963), "componentType": ctype,
                     "count": len(idx), "type": "SCALAR"})
        a_idx = len(accs) - 1
        mats.append({"name": name, "pbrMetallicRoughness": {
            "baseColorFactor": srgb_to_linear(color), "metallicFactor": 0.0, "roughnessFactor": rough}})
        gmeshes.append({"name": name, "primitives": [
            {"attributes": {"POSITION": a_pos, "NORMAL": a_nrm}, "indices": a_idx, "material": i}]})
        nodes.append({"name": name, "mesh": i})
    while len(bin_) % 4:
        bin_.append(0)
    gltf = {"asset": {"version": "2.0", "generator": "aml-hospital-robot map3d"},
            "scene": 0, "scenes": [{"name": "hospital_1f", "nodes": list(range(len(nodes)))}],
            "nodes": nodes, "meshes": gmeshes, "materials": mats, "accessors": accs,
            "bufferViews": views, "buffers": [{"byteLength": len(bin_)}]}
    js = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    js += b" " * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(bin_)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total))
        f.write(struct.pack("<I4s", len(js), b"JSON"))
        f.write(js)
        f.write(struct.pack("<I4s", len(bin_), b"BIN\x00"))
        f.write(bin_)


# ---------------------------------------------------------------- 실행
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--map", required=True)
    ap.add_argument("--labels", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    free, occ, res, ox, oy = load_map(args.map)
    mask = clean_free(free)
    H, W = mask.shape
    print(f"지도 {W}×{H}px, {res} m/px → {W * res:.1f}×{H * res:.1f} m, free {int(mask.sum())}px")

    walls, tops, outlines = build_walls(mask, res, ox, oy)
    floor, nrect = build_floor(mask, res, ox, oy)
    print(f"벽 윤곽 {len(outlines)}개(꼭짓점 {sum(map(len, outlines))}), 바닥 직사각형 {nrect}개")

    labels = json.loads(Path(args.labels).read_text(encoding="utf-8"))
    places = []
    for z in labels.get("zones", []):
        goal = z.get("nav_goal") or {}
        if z["name"] not in DISPLAY or "x" not in goal:
            continue
        c = int((goal["x"] - ox) / res)
        r = int(H - (goal["y"] - oy) / res)
        if not (0 <= r < H and 0 <= c < W and mask[r, c]):
            print(f"  ! 지도 밖 목적지 건너뜀: {z['name']}")
            continue
        ko, en, ja, zh, kind, kid = DISPLAY[z["name"]]
        places.append({"id": ko, "kioskId": kid, "mapName": z["name"], "name": {"ko": ko, "en": en, "ja": ja, "zh": zh}, "kind": kind,
                       "x": round(goal["x"], 3), "y": round(goal["y"], 3),
                       "yaw": round(math.radians(goal.get("yaw_deg", 0.0)), 4)})
    places.sort(key=lambda p: (p["kind"] != "home", p["y"]))
    print(f"목적지 {len(places)}곳: {', '.join(p['id'] for p in places)}")

    paths = build_paths(mask, res, ox, oy, places)
    print(f"경로 {len(paths)}개 (평균 {np.mean([p['length'] for p in paths.values()]):.1f} m)")

    write_glb(out / "hospital_1f.glb", [
        ("floor", floor, "#f4f6f8", 0.95),
        ("walls", walls, "#e3e8ed", 0.85),
        ("wall_tops", tops, "#4a5663", 0.9),
    ])
    ys, xs = np.nonzero(mask)
    meta = {
        "title": "병원 1층 (로봇 지도 기준)",
        "source": {"map": Path(args.map).name, "resolution": res, "origin": [ox, oy], "sizePx": [W, H]},
        "units": "m",
        "axes": "지도 (x, y) → three.js/glTF (x, 0, -y)",
        "wall": {"height": WALL_H, "thickness": WALL_T},
        "bounds": {"xmin": round(ox + xs.min() * res, 2), "xmax": round(ox + (xs.max() + 1) * res, 2),
                   "ymin": round(oy + (H - ys.max() - 1) * res, 2), "ymax": round(oy + (H - ys.min()) * res, 2)},
        "home": next((p["id"] for p in places if p["kind"] == "home"), None),
        "places": places,
        "outlines": outlines,
        "paths": paths,
    }
    (out / "map_meta.json").write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    for f in ("hospital_1f.glb", "map_meta.json"):
        print(f"  {out / f}  {(out / f).stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()

# AML 병원 안내 로봇

음성으로 접수와 길 안내를 돕고, 목적지까지 함께 걸어간 뒤 제자리로 돌아오는 병원 안내 로봇입니다.
이 저장소에는 **공개 웹사이트**(통합 관제, 키오스크 체험, 3D 맵)와 **로봇 시스템**이 함께 들어 있습니다.

- 사이트: https://jake90579-boop.github.io/amr-hospital-robot/

> 작업 중입니다. 지금은 3D 맵과 소개 화면이 완성되어 있고, 통합 관제·키오스크 체험·로봇 시스템은 차례로 들어옵니다.

## 폴더

| 폴더 | 내용 |
|---|---|
| `site/` | 공개 웹사이트(정적 파일). GitHub Pages 로 배포합니다. 모든 화면은 데모 데이터로 동작합니다. |
| `site/map/` | 3D 맵 보기 |
| `site/assets/js/map3d.js` | 3D 맵 부품(three.js). 통합 관제·키오스크 체험이 함께 씁니다. |
| `site/assets/map/` | 3D 모델 `hospital_1f.glb` 와 지도 정보 `map_meta.json`(목적지·경로) |
| `tools/map3d/` | 로봇 지도(ROS map_server 의 pgm + yaml) → 3D 모델 생성기 |
| `robot/` | 로봇 시스템(키오스크 화면·음성·AI 서버, ROS 2 주행 패키지) — 정리해서 넣을 예정 |

## 3D 맵 다시 만들기

로봇 지도가 바뀌면 다음 명령으로 3D 모델과 지도 정보를 다시 만듭니다(Python 3, numpy, OpenCV, SciPy, Pillow).

```bash
python3 tools/map3d/build_map3d.py \
  --map    <ROS 작업 공간>/src/hospital_mission/map/my_map.yaml \
  --labels <ROS 작업 공간>/src/hospital_mission/map/map_labels.json \
  --out    site/assets/map
```

- 벽은 로봇이 다닐 수 있는 곳의 윤곽을 직선으로 정리해 높이 2.4 m 로 세웁니다.
- 좌표는 로봇 지도 좌표(미터) 그대로입니다. 지도 (x, y) 는 three.js / glTF 의 (x, 0, −y) 입니다.
- 목적지 사이 경로는 벽에서 떨어진 쪽을 좋아하는 최단 경로입니다(화면 연출용이며 실제 Nav2 경로와 다를 수 있습니다).

## 사이트를 내 컴퓨터에서 보기

```bash
python3 -m http.server 8092 --directory site
# 브라우저에서 http://localhost:8092/
```

## 사용한 외부 코드

- [three.js](https://threejs.org/) r170 — MIT 라이선스(`site/vendor/three/LICENSE`)

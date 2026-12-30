# 로봇 시스템

AMR 병원 안내 로봇에서 실제로 돌아가는 프로그램입니다. 키오스크 화면, 음성·AI 서버, 물품 배송, 주행 연동, ROS 2 패키지가 들어 있습니다.
보드의 작업 폴더에서 `tools/export_robot.py` 로 뽑아 온 것이라 **이 폴더를 직접 고치지 않습니다**.
보드 쪽을 고친 뒤 다시 내보냅니다. 어느 커밋에서 뽑았는지는 [EXPORTED_FROM.txt](EXPORTED_FROM.txt)에 적혀 있습니다.

## 구성

```
 환자·의료진 화면 (브라우저, kiosk/src)
        │  HTTP
        ▼
 kiosk_server.py (:8000) ─ 접수·위치 안내·대기 번호·의료진 화면·배송 앱
   ├─ 음성 인식   reSpeaker XVF3800 → Silero VAD → whisper.cpp (whisper-server :8080)
   ├─ 판단        다국어 별칭 사전·증상 규칙(llm_package) → 보드 안 Gemma 4 E4B (llama.cpp :8095, 없으면 규칙만)
   ├─ 음성 합성   tts_server.py (MeloTTS :5002)
   ├─ 물품 배송   delivery.py (호출한 과로 이동 → 물품 싣기 → 배송 → 수령 확인 → 복귀)
   └─ 주행 지시   파일 버스(llm_package/bus/nav_request) ─┐
                                                          ▼
 ROS 2 Galactic                         nav_request_watcher → Nav2 (hospital_mission)
   agv_bringup  모터(Roboteq)·라이다 2대(RPLIDAR → 병합 /scan_multi)·IMU → EKF
   vision_obstacle_node  카메라로 사람 장애물 보조
 return_home_watcher.py  도착 → 잠시 뒤 원무과로 복귀 + 방향 정렬, 배송 단계 진행
 lights_node.py          GPIO 릴레이: 전조등·후미등·배송함 전자석
```

## 폴더

| 경로 | 내용 |
|---|---|
| `kiosk/src/` | 화면(환자 키오스크, 간호사·의사 화면, 대기실 호출판, 물품 배송 앱). 4개 언어, 화면 안 터치 키보드(한글·가나·병음) |
| `kiosk/scripts/` | 서버(`kiosk_server.py`, `tts_server.py`, `delivery.py`), 주행 감시(`return_home_watcher.py`), 실행·설치 스크립트, 마이크 자동 복구(`respeaker_ctl.py`), GPIO(`lights_node.py`), 실험 기록 도구 |
| `kiosk/sim/` | 가상 로봇 + 실제 Nav2 설정으로 주행을 흉내 내는 시뮬레이션 |
| `kiosk/config/` | 조이스틱·릴레이 핀·ROS 통신(보드 안 전용) 설정 |
| `ros2_ws/src/hospital_mission/` | Nav2 설정(`config/agv.yaml`), 지도(`map/my_map.*`), 목적지(`map/map_labels.json`), 목적지 처리기·카메라 장애물 노드 |
| `ros2_ws/src/agv_body/` | 브링업 런치(로봇 모형·라이다·IMU·EKF) |
| `ros2_ws/src/agv_mapping/` | 지도 작성(slam_toolbox·cartographer) + EKF 설정 |
| `ros2_ws/src/llm_package/llm/` | 목적지 매칭 함수(키오스크 서버가 불러 씀) |
| `ros2_ws/src/stt_package/stt/` | 받아쓰기 후처리(키오스크 서버가 불러 씀) |
| 그 밖의 `ros2_ws/src/*` | 공개 드라이버: `sllidar_ros2`, `laser_filters`, `ira_laser_tools`, `roboteq_controller`, `differential_drive`, `stella_ahrs`(IMU). 각 폴더의 라이선스를 따릅니다 |

## 하드웨어

- NVIDIA Jetson AGX Xavier (Ubuntu 20.04, L4T R35, ROS 2 Galactic)
- 차동 구동 AGV, Roboteq 모터 컨트롤러, Ntrex AHRS IMU, RPLIDAR 2대, 웹캠
- reSpeaker XVF3800 마이크 어레이(스피커는 reSpeaker 출력), 터치 모니터
- GPIO 릴레이 4채널(전조등·후미등·배송함 전자석 2개)

## 설치

스크립트 안에 보드의 폴더 위치가 적혀 있습니다. 같은 위치에 두면 그대로 동작합니다.

| 이 저장소 | 보드 위치 |
|---|---|
| `robot/kiosk/` | `/mnt/ssd/projects/myproject/` |
| `robot/ros2_ws/` | `/mnt/ssd/cart_ros2/` |

1. **ROS 2 패키지 빌드**: ROS 2 Galactic, Nav2, robot_localization, slam_toolbox 을 설치하고
   `cd /mnt/ssd/cart_ros2 && colcon build` 를 실행합니다.
2. **음성 인식**: [whisper.cpp](https://github.com/ggerganov/whisper.cpp)를 `/mnt/ssd/cart_ros2/src/stt_package/whisper.cpp` 에 받아
   `whisper-server` 를 빌드하고, 모델 `models/ggml-medium.bin` 을 받아 둡니다. 말소리 감지(Silero VAD)는 처음 실행할 때 내려받습니다.
3. **음성 합성**: MeloTTS 를 가상환경 `/mnt/ssd/cart_ros2/src/tts_package/tts/.venv` 에 설치합니다.
4. **보드 안 AI(선택)**: [llama.cpp](https://github.com/ggml-org/llama.cpp)를 `/mnt/ssd/tools/llama.cpp` 에 빌드하고
   Gemma 4 E4B(q4_0 gguf)를 `/mnt/ssd/models/llm/gemma-4-e4b/` 에 둡니다. 없거나 남은 메모리가 8 GB 보다 적으면 규칙 매칭만 씁니다.
   유료 API 는 쓰지 않습니다.
5. **사용자 이름**: 설치 스크립트의 기본 사용자와 홈 경로는 `robot` 으로 적혀 있습니다(`agv-bringup.service` 의 `User=`, 자동 시작 항목 등).
   보드의 로그인 사용자 이름으로 바꿔 씁니다.
6. **관리자 PIN**: 프로젝트 폴더에 `.admin_pin` 파일(숫자)을 만듭니다. 없으면 데모 값 `0000` 이 쓰이니 실제 운영에서는 꼭 만드세요.
   주민등록번호 암호화 키 `.rrn_key` 는 처음 실행할 때 저절로 만들어집니다. 두 파일과 `data/`(환자 정보), `logs/` 는 깃에 올리지 않습니다.

## 실행

```bash
cd /mnt/ssd/projects/myproject
sudo ./scripts/install_boot_bringup.sh   # 한 번만: 부팅 때 브링업(모터·라이다·IMU) 자동 실행
./scripts/aml_app.sh start               # 안내 서버 + 환자 화면(전체 화면). 끄기: aml_app.sh stop
./scripts/start_voice_ui.sh              # 로봇을 움직이지 않고 화면·음성만
./scripts/start_guide_sim.sh             # 자율 주행만 가상 로봇으로(실제 로봇은 조이스틱으로만 움직임)
```

- 전원을 켜면 바로 시작하게 하려면 `./scripts/install_autostart.sh`(자동 시작)와 `sudo ./scripts/enable_autologin.sh`(자동 로그인)를 한 번 실행합니다.
- 화면 주소: 환자 `http://localhost:8000/` · 간호사 `?nurse=1` · 의사 `?doctor=1` · 대기실 호출판 `?callboard=1` · 물품 배송 `/delivery.html`
- 로봇이 말할 대사는 `tts_enabled.txt` 에서 켜고 끕니다.

## 공개에서 뺀 것

| 뺀 것 | 이유 |
|---|---|
| `data/`, `.admin_pin`, `.rrn_key`, `logs/` | 환자·직원 정보, 비밀값, 실행 기록 |
| `llm_package/bus/` 안 파일, `stt/outputs/`, 카메라 사진 | 실제 사용 중 남은 음성 받아쓰기·주행 요청 기록과 사진 |
| whisper·Gemma·MeloTTS·비전 모델, `whisper.cpp` | 크기가 크고 각자 배포처가 있음(위 설치 참고) |
| `agv_body/urdf/cart_body.dae` (58 MB) | 깃허브 권장 크기를 넘음. 없으면 RViz 에서 로봇 모양만 안 보이고 동작은 같음 |
| 예전 지도(415·4f·map·result), 안내도 사진 | 지금 주행은 `my_map` 만 씀. 사진 한 장에는 사람 이름이 있음 |
| 백업·임시 파일, 내부 작업 노트 | 공개할 필요 없음 |

내보내기 스크립트는 복사한 뒤에 한 번 더 검사합니다. 금지 파일, 개인 경로·키·주민번호 형식 문자열, 직접 확인하지 않은 그림, 10 MB 넘는 파일이 하나라도 있으면 실패로 끝납니다.

참고: `llm_package/llm/src/llm/cli.py` 에는 초기 버전의 OpenAI 호출 함수가 남아 있지만 지금 시스템은 쓰지 않습니다.
키오스크 서버는 이 파일에서 목적지 매칭 함수만 불러 씁니다.

## 다시 내보내기

보드에서 저장소 루트에 서서 실행합니다. 보드 로그인 계정으로 실행해야 사용자 이름이 바뀝니다.

```bash
python3 -I tools/export_robot.py           # robot/kiosk, robot/ros2_ws 를 새로 만들고 검사
python3 -I tools/export_robot.py --check   # 검사만
```

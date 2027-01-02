# 파도 생성·소멸, 배럴 리얼리티 & 갈매기 디테일 — 최종 수정안 (v3.1)

작성일: 2026-12-31 · 대상: `coral-break` (Three.js 0.188 / React 19 / Vite 8)
관련 문서: [WAVE_SEAGULL_REALISM_DESIGN.md](./WAVE_SEAGULL_REALISM_DESIGN.md) — 1차안(v1, 1~9절)과 대체안 비교(v2, 10절). **구현 기준은 이 문서(v3.1)입니다.**

> 이 문서의 수치(프레임 타임, 절감률, 삼각형 수)는 **코드 분석에 근거한 목표/추정치**입니다. 실측값이 아니며, P0 단계 계측으로 기준선을 잡은 뒤 확정합니다.

---

## 0. 최종 결론 (한눈에 보기)

| 영역 | 1차안 (v1) | 대체안 (v2) | **최종 채택 (v3.1)** | 결정 근거 |
|---|---|---|---|---|
| 파도 생성 | `life` 스칼라로 셰이더 내 전 단계 재구성 | 전방 Shoaling 램프 | **전방 공간 Birth 램프 + 시간 섹션 `forming`** | 기존 섹션 상태머신을 그대로 활용, 회귀 최소 |
| 파도 소멸 | 후방 감쇠 + 거품 침식 | 후방(`dz>14`) 평탄화 | **시간 섹션 `dissipating`(화면 전방에서 보임) + 노이즈 기반 거품 침식** | 카메라(z=11.2)가 −z를 보므로 `dz>14` 후방은 **대부분 화면 밖** → 공간 감쇠만으로는 소멸이 안 보임 |
| 파도 플레이 안전성 | 높이 0까지 감쇠 | 높이 0까지 감쇠 | **플레이 중 최저 높이 30% 유지(inner reef 리폼), 타이틀 화면에서만 0%** | 높이 0이면 슬로프 속도·배럴·점수 로직이 무의미해짐 |
| **배럴 시작·소멸** | 미분리 | 미분리 | **`BarrelController` 5단계(`forming → open → pinching ↔ reopening → collapsing`) + 2종 엔딩(`clamp_spit`/`open_out`)** | 배럴의 형성·압박·스핏 폭발·자연 오픈을 독립 제어해 몰입감 극대화 |
| **배럴 랜덤 유지** | 미지원 | 미지원 | **4종 아키타입(`quick_cover`/`classic_tube`/`double_up`/`heavy_clamp`) + 더블업 재개방 + 숙련자 마이크로 연장** | 매 배럴의 유지 시간(2.2~12.0s)과 호흡 패턴이 달라 예측 불가한 라이딩 재미 |
| **배럴 디테일** | 기본 SSS/godRay | 기본 SSS/godRay | **천장 석션 리브 법선/음영 + 옥색 역광 SSS + 하단 셀룰러 코스틱(`uNoise.b`) + 핀치 연동 샹들리에/폼볼/배럴 스핏** | 추가 드로우콜 0으로 튜브 내부 입체감과 광학 디테일 강화 |
| 표면 노이즈 | 절차적 노이즈 유지·옥타브 조절 | 256² 노이즈 텍스처 | **256² RGBA 노이즈 `DataTexture`로 치환** | 현재 픽셀당 `noise()` 최대 약 19회(해시 약 76회) |
| 립 끝 `discard` | 유지 | 알파/스캘럽 대체 | **시작 시 셰이더 변형(`#define`) 선택**: 데스크톱 유지, 저사양 모바일은 색상 페더링 | 런타임 전환은 재컴파일 히치 유발 → 시작 시 1회만 결정 |
| 입체 거품 126개 | CPU 루프 유지 + 3→1 병합 | GPU 이관 + 1~2 드로우콜 | **GPU 버텍스 구동(CPU 루프 제거) + 드로우콜 3→2** | `renderOrder` 2(chase)와 3(roller/ball)이 달라 완전 병합 시 투명 정렬 깨짐 |
| 갈매기 메쉬 | 3-LOD(1,200/300/60 tri) | 단일 ~650 tri | **단일 ~650 tri `InstancedMesh`, 드로우콜 1** | 16마리 × 650 = 약 10k tri → LOD 불필요, 팝핑 없음 |
| 갈매기 애니메이션 | GPU 힌지 | GPU 다관절/모프 | **`MeshLambertMaterial` + `onBeforeCompile` GPU 3관절 날개·꼬리·발·머리** | 씬 조명(hemi+sun) 자동 반영, 돌고래와 톤 통일 |
| 갈매기 CPU | 버킷 재분류 | "행렬 업로드 불필요" (오류) | **마리당 행렬+애니 파라미터 갱신(16마리, 약 1.5KB/프레임)** | 위치가 움직이므로 갱신은 필요하나 비용은 무시 가능 |
| 갈매기 배치 | 정적 배경 | 패스바이 | **능선 활공조 + 패스바이조 + 원경 무리 3그룹** | 디테일 감상 + 속도감 동시 확보 |
| 타임스텝 | 1/60 고정 + 보간 | 가변 `dt` 유지 | **가변 `dt` 유지(`dt ≤ 0.05` 기존 클램프) + 신규 코드는 `THREE.MathUtils.damp`** | 자이로 입력 지연·대규모 회귀 방지 |
| 적응형 품질 | 플레이 중 4티어 DPR 변경 | 2계층 제어 | **시작 시 티어 결정 + 플레이 중 유니폼/`count`만 조절 + DPR은 안전 시점에만 변경** | 플레이 중 `setSize` = 프레임버퍼 재할당 히치 |
| 셰이더 사전컴파일 | `compile()` | `compile()` | **`compileAsync()` + 숨겨진 객체 임시 `visible=true`** | `compile`은 보이는 객체만 순회 → 돌고래·exit flare·god ray 첫 등장 시 히치 |
| 립 정점 밀도 | `u` 리매핑 | `u` 리매핑 | **기구현 완료 (백로그 제거)** | `waveMesh.ts` L783·L788에 `easedU = 1-(1-vu)^1.48`, `easedZ = vz^1.3` 이미 적용됨 |

### v2 문서의 정정 사항
1. 파도 셰이더 `noise()` 호출은 "최대 17회"가 아니라 **최대 약 19회**입니다(`organicFoamPattern` 13 + microSpark 1 + suction 1 + tear fbm 3 + fineTear 1).
2. 후방 `dz>14` 평탄화는 대부분 카메라 뒤쪽이라 **보이지 않습니다**. 소멸은 시간축 섹션으로 구현해야 합니다.
3. 갈매기도 **행렬/파라미터 갱신은 매 프레임 필요**합니다(비용은 무시할 수준).
4. 거품 드로우콜은 1이 아니라 **2**가 현실적입니다.
5. "70% 감소", "30~50% 절감", "100% 제거" 같은 표현은 **측정 전 추정**입니다.
6. `waveMesh.ts` L783·L788에서 비선형 `u`/`z` 정점 집중(`easedU`, `easedZ`)은 이미 적용되어 있으므로 P7 `u` 리매핑 항목을 백로그에서 제거합니다.

---

## 1. 파도 최종 설계 — 생성에서 소멸까지

### 1.1 라이프사이클 (공간 + 시간 결합)
```
[공간] 전방 z=-95 ─ Birth 램프 ─ z=-52 ─ 기존 jack → pitch → barrel → collapse (peelZ 기준)
[시간] forming → shoulder → jacking → peeling/barrel → closeout → dissipating → forming …
```
- **생성(공간)**: 수평선 쪽 너울(`seamY`, 약 0.3m)에서 벽이 솟아오름. 항상 화면 전방에 보임.
- **생성(시간)**: `forming` 섹션 동안 `lifeAmp`가 0.3 → 1.0으로 상승, 립/배럴은 늦게 켜짐.
- **소멸(시간)**: `closeout` 이후 `dissipating` 섹션에서 `lifeAmp` 1.0 → 0.3(플레이)/0.0(타이틀), `lifeFoam` 침식 진행 → 거품이 레이스처럼 뚫리며 사라짐.

### 1.2 셰이더 변경 (GLSL, `evalRow` 내부)
```glsl
uniform float uLifeAmp;   // 0..1 높이/곡률 엔벨로프 (CPU 섹션 상태가 구동)
uniform float uLifeFoam;  // 0..1 거품 잔존량 (1=온전, 0=완전 침식)

float birth = smoothstep(-95.0, -52.0, z);          // 전방 Shoaling 램프
float env   = birth * uLifeAmp;

r.baseHeight *= env;                                  // 벽 높이 → seamY 수면으로 수렴
r.archRx     *= mix(0.35, 1.0, env);
r.archRy     *= env;
r.curlOn     *= smoothstep(0.35, 0.75, env);          // 립은 늦게 켜지고 먼저 꺼짐
r.chopAmp     = mix(0.6, r.chopAmp, env);             // 잔물결은 남김
```
- 경계는 전부 `smoothstep`으로 겹치게 해 갑자기 나타나거나 사라지는 현상을 막습니다.
- 타이밍을 어긋나게 둡니다: **립 → 높이 → 거품** 순서로 사라집니다(거품 잔상이 가장 오래 남음).

### 1.3 거품 침식 (프래그먼트)
```glsl
uniform sampler2D uNoise;                 // 256² RGBA: R=저주파 fbm, G=고주파 fbm, B=셀룰러(레이스), A=해시
float lace = texture2D(uNoise, foamUv * 1.7).b;
float erode = smoothstep(uLifeFoam - 0.10, uLifeFoam + 0.10, 1.0 - lace);
totalFoam *= 1.0 - erode;                 // 구멍이 점점 커지며 사라짐
```

### 1.4 CPU 미러 & 상태머신
- `WaveEvalParams`에 `lifeAmp?: number`, `lifeFoam?: number`(기본값 1)를 추가합니다. 기존 호출부는 그대로 동작합니다.
- `prepareWaveRow`/`getWaveBreakProfile`에 §1.2와 **동일한 공식**을 넣습니다(1:1 미러 규칙 유지).
- `WaveSectionKind`에 `'forming' | 'dissipating'`를 추가하고, `SurfEngine.ts` 상태머신(L1309~1401)의 전이를 바꿉니다.
  - `closeout → dissipating (3.0~4.0s) → forming (3.5~4.5s) → shoulder/jacking`
  - `lifeAmp`, `lifeFoam`은 `THREE.MathUtils.damp`로 보간합니다.
  - 기존 `waveFadeAmount`(감속 시 파도 약화)는 `lifeAmp`에 곱해 한 경로로 통합합니다.
- **게임플레이 규칙**
  - `dissipating` 중에는 `isPowerfulWave = false`라서 오버테이크(덮침) 판정이 나오지 않습니다.
  - 펌핑으로 속도를 유지하면 `forming`이 0.5s 빨리 시작됩니다(보상).
  - 타이틀 화면은 `lifeAmp` 0까지 풀사이클을 보여 줍니다(연출용).

### 1.5 노이즈 텍스처 (`src/game/noiseTexture.ts`, 신규)
- 로딩 시 1회 생성합니다. 타일링 가능한 256×256 RGBA8이며, `RepeatWrapping`, `LinearFilter`, 밉맵을 씁니다.
- 생성 비용은 약 65k 픽셀이고, 로딩 단계에서 1회 실행합니다(추정 수 ms).
- `fbm3()` → `texture().r/g`, `noise()` → `texture().a`로 치환합니다. 도메인 워프는 텍스처 2회 샘플로 근사합니다.
- 바뀐 뒤 외형이 달라질 수 있으므로 **스크린샷 A/B 비교를 필수**로 합니다(배럴 안, 숄더, 화이트워터 3구도).

### 1.6 입체 거품 GPU 이관
- 기존 정점 셰이더의 `evalRow`/`evalRowPoint`를 **공유 GLSL 청크**(`WAVE_CORE_GLSL`)로 분리하고, 파도·거품 셰이더가 같이 사용합니다.
- 인스턴스 어트리뷰트: `aSeed = vec4(u, offsetZ, baseScale, phase)`, `aKind`(0 roller, 1 ball, 2 chase), `aOpacity`.
- 정점 셰이더에서 `z = WAVE_Z_MIN + mod(offsetZ + uTravel * speedMul, zSpan)`로 위치를 정하고, 섹션 강도 기반 활성도와 스케일을 계산합니다. 비활성일 때는 스케일 0입니다.
- `foamRollers` + `foamBalls`(둘 다 renderOrder 3)는 1개 메쉬로 병합하고, `chasingFoam`(renderOrder 2)은 따로 둡니다. 드로우콜은 **3 → 2**입니다.
- `waveMesh.ts` L1200~1304의 CPU 루프는 **삭제**합니다. 거품 크기와 잔존량은 `uLifeFoam`과 연동합니다.

### 1.7 배럴의 시작·소멸, 디테일, 랜덤 유지 기능 (`src/game/barrelController.ts`)
- **배럴 생성 빈도 (`8:2`, `pickNextWaveSection`)**: 브레이킹 진입 섹션(`jacking`, `peeling`) 전이 시 `BARREL_SPAWN_PROBABILITY = 0.8`(**80% 배럴 / 20% 비배럴**)로 배럴을 자주 생성하고, `forming` → `jacking`(75%)/`shoulder`(25%) 및 비배럴 타이머를 단축해 리듬감 있는 배럴 진입을 유지합니다.
- **배럴 시작 (`forming`, 짧음 1.0~1.5s / 김 1.2~1.85s)**: `jacking`에서 진입하면 `peelZ`가 서퍼 쪽(13 → 4.6)으로 부드럽게 쓸려 오고 `lipWrapScale`이 `0.55 → 1.12`로 말리며 천장(`barrelPhase`)이 형성됩니다.
- **배럴 랜덤 유지 (`open`, `pinching ↔ reopening`, 길고 짧게 `6:4`)**:
  - `BARREL_LONG_PROBABILITY = 0.6`으로 **긴 배럴(60%) / 짧은 배럴(40%)** 버킷을 먼저 결정해 길이 구간이 겹치지 않도록 분리합니다(`waveSet`/`swellBoost` 상승 시 각 버킷 내 상위 아키타입 비중↑):
    - **짧은 배럴 40% (`lengthClass: 'short'`, 재개방 없음, 약 1.8~3.6s)**:
      - `quick_cover`: 1.8~3.2s 유지, 주로 `open_out`(72%)으로 종료.
      - `heavy_clamp`: 2.3~3.6s 고에너지·강한 리브, 주로 `clamp_spit`(88%).
    - **긴 배럴 60% (`lengthClass: 'long'`, 약 5.2~14.0s)**:
      - `classic_tube`: 5.4~8.2s 유지, 45% 확률로 1회 재개방, `clamp_spit`(55%)/`open_out`(45%).
      - `double_up`: 5.2~7.0s 후 핀칭→재개방(1~2회, 재개방 2.3~4.0s), 주로 `clamp_spit`(70%).
  - 배럴마다 고유 주파수/위상으로 `peelZ`, `peelWidth`, `lipWrapScale`, `barrelPinch`가 자연스럽게 호흡합니다.
  - **숙련자 마이크로 연장**: 배럴 내부에서 크라우치하거나 기본 속도+2 이상 유지 시 타이머 소모 0.86배, 재개방 가능한 긴 배럴의 핀칭 끝 재개방 확률 +12%(최대 88%).
  - **중간 배럴 스핏**: 유지 1.8초 이후 2.4~4.5초 랜덤 주기로 압축 미스트/물방울 원뿔 분출(`spitTriggered`).
- **배럴 소멸 (`collapsing`)**:
  - `clamp_spit`: `barrelPinch → 0.98`로 튜브가 닫히며 스핏 폭발 + `playBarrelSpit()` SFX → `closeout → dissipating`.
  - `open_out`: `lipWrapScale`이 뒤로 걷히며 깔끔하게 열림 → `shoulder`/`peeling`.
- **배럴 디테일 (추가 드로우콜 0)**:
  - 내부 천장 **석션 리브(suction ribs)** 법선 요철 및 광택 줄무늬를 `uBarrelCeilingRib`로 강조.
  - 얇아진 상단 천장(`u ∈ [0.58, 0.88]`) **옥색/아쿠아 역광 SSS** 강화(`uBarrelPhase`, `uBarrelSpit`).
  - 하단 내부 벽면(`u ∈ [0.14, 0.54]`)에 `uNoise.b` 기반 **셀룰러 코스틱 빛맥** 투영.
  - `uBarrelPinch` 증가 시 샹들리에 드립 가장자리 두꺼워짐, 폼볼 팽창(`+48%`), `exitFlare` 출구 집광, 성당 공명 오디오 Q/럼블 변조.

---

## 2. 갈매기 최종 설계 (`src/game/seagull.ts`, 신규)

### 2.1 지오메트리 (절차적, 단일 `BufferGeometry` 병합 ≈ 650 tri)
| 파트 | 구성 | tri(목표) |
|---|---|---|
| 몸통+목 | `LatheGeometry` 방추형(가슴 두껍게, 목 테이퍼 포함) 12×10 | ~240 |
| 머리 | Lathe 10×6, 이마→부리 곡선 | ~120 |
| 부리 | 상·하악 원뿔 2개(노랑), 하악 끝 붉은 점(버텍스 컬러) | ~24 |
| 눈 | 짙은 원판 2개(흰 링은 버텍스 컬러) | ~16 |
| 날개 ×2 | 3분절(상완·전완·손) 캠버 스트립 + 초열깃 5장 노치(검정+흰 반점) | ~160 |
| 꼬리 | 부채꼴 깃 7장 | ~28 |
| 발 ×2 | 정강이 + 물갈퀴(주황) | ~28 |

- 색상은 **버텍스 컬러**로 칠합니다(흰 배·회색 등/날개 윗면·검은 날개 끝·노란 부리·주황 발). 텍스처는 쓰지 않습니다.
- 정점 어트리뷰트: `aPart`(0 몸통, 1 머리, 2 날개, 3 꼬리, 4 발), `aSpan`(날개: 0=어깨→1=끝, 꼬리: −1..1 깃 인덱스), `aSide`(±1). `Uint8` normalized로 패킹합니다.

### 2.2 머티리얼 & GPU 애니메이션
`MeshLambertMaterial({ vertexColors: true })` + `onBeforeCompile`로 `begin_vertex`/`beginnormal_vertex`에 주입합니다.

인스턴스 어트리뷰트(마리당 2×vec4, CPU가 매 프레임 기록):
- `aAnimA = (phase, flapFreq, glide, bank)`
- `aAnimB = (headYaw, legsDown, tailSpread, flapAmp)`

```glsl
// 날개: 3관절 위상 지연(whip) — 어깨→팔꿈치→손목
float w  = uTime * flapFreq + phase;
float a1 = flapAmp * sin(w);
float a2 = flapAmp * 0.6 * sin(w - 0.6);
float a3 = flapAmp * 0.4 * sin(w - 1.1);
// 활공: 얕은 상반각 + 손목 뒤로 꺾임(갈매기 특유의 M자)
a1 = mix(a1, 0.12, glide);  a2 = mix(a2, -0.10, glide);  a3 = mix(a3, -0.18, glide);
// 관절 피벗(aSpan 0.0 / 0.36 / 0.70)에서 순차 2D 회전(x-y 평면) × aSide
// 손목 이후 구간은 glide * 0.35 rad 만큼 y축 후퇴(sweep)
// 몸통: 다운스트로크 반동 y += -0.05 * flapAmp * sin(w) * (1-glide)
// 꼬리: 깃 인덱스 aSpan × (0.08 + tailSpread*0.35) rad 부채꼴 전개, bank 방향 비틀림
// 발: 엉덩이 피벗 x축 회전 mix(-1.3, 0.0, legsDown)  (비행 중 뒤로 접힘)
// 머리: 목 피벗 y축 회전 headYaw (±0.45 rad 제한)
```
같은 회전을 법선에도 적용합니다(회전만 있으므로 정규화 비용 없음).

### 2.3 비행 그룹 & 속도감
| 그룹 | 수(데스크톱/모바일) | 궤적 | 목적 |
|---|---|---|---|
| 능선 활공조 | 4 / 3 | 서퍼 전방 립 위(`sampleWavePoint(0.9, z).y + 2~3m`)를 따라 나란히 활공, 가끔 플랩 | 근거리 디테일 감상 |
| 패스바이조 | 5 / 3 | 전방 z −60~−90에서 생성 → 월드 속도(`speed`) − 비행속도(약 10m/s)로 접근 → 카메라 옆 x 4~8m로 스쳐 지나감 → 재생성 | 상대속도 패럴랙스 = **체감 속도감** |
| 원경 무리 | 5 / 3 | 고도 15~22m, 느린 선회 | 공간감 |

- 상태(마리당 CPU, 숫자 몇 개): `FLAP ↔ GLIDE ↔ BANK`이며, `glide`·`bank`는 `damp`로 보간합니다. 머리는 서퍼 방향으로 yaw합니다. 패스바이 직전에는 `legsDown`이 살짝 증가합니다.
- 능선 활공조의 CPU 샘플링은 마리당 `sampleWavePoint` 1회(최대 4회/프레임)입니다.
- 비용(추정): 16마리 × 약 650 tri ≈ 10k tri, **드로우콜 1**, CPU 약 0.05ms 미만. 그림자는 쓰지 않습니다.
- `environment.ts`의 4번 블록(L175~204, L389~399, dispose)을 `createSeagulls()` 호출로 교체합니다.

---

## 3. 무버퍼링 최적화 최종안

### 3.1 시작 시 (히치 제거)
1. 노이즈 텍스처를 생성하고 `renderer.initTexture(noiseTex)`로 업로드합니다.
2. **셰이더 사전컴파일**: 숨겨진 객체(돌고래, splash ring, exit flare, god ray, 장애물 풀)를 임시로 `visible = true` 처리한 뒤 `await renderer.compileAsync(scene, camera)`를 실행하고 원래 상태로 복구합니다.
3. 타이틀 화면에서 90프레임을 측정해 **초기 티어**를 결정합니다. DPR(`setSize`)과 셰이더 변형(`discard`, 노이즈 샘플 수 `#define`)을 이때 1회 확정합니다.

### 3.2 플레이 중 (리사이즈·재컴파일 없음)
| 노브 | 방식 | 범위 |
|---|---|---|
| 갈매기 수 | `InstancedMesh.count` | 16 → 6 |
| 거품 수 | `count` | 100% → 40% |
| 파티클 방출률 | 기존 타이머 배율 | 100% → 50% |
| 디테일 거리 | `uDetail` 유니폼(`detailFade` 거리 축소) | 1.0 → 0.5 |
| god ray / exit flare | `visible` | on → off |

- 측정은 프레임 타임 EMA(α=0.1)로 합니다. 하향은 EMA가 20ms 초과 상태로 1.5s 지속되면, 상향은 14ms 미만 상태로 8s 지속되면 수행합니다. 한 번에 1단계만 이동합니다.
- **DPR 변경은 예약만 해 두고** 와이프아웃, 세트 전환, 일시정지, 결과 화면 같은 안전 시점에 적용합니다.
- 기존 1회성 DPR 다운그레이드(`SurfEngine.ts` L1189~1203)는 이 컨트롤러(`src/game/qualityController.ts`)로 대체합니다.

### 3.3 CPU / 메모리 규칙
- 프레임당 신규 객체는 0개입니다(기존 scratch/`out` 패턴 유지). 갈매기 인스턴스 데이터는 `Float32Array`에 직접 씁니다.
- 가변 `dt`를 유지합니다(기존 `Math.min(rawDt, 0.05)` 클램프). 신규 보간은 `THREE.MathUtils.damp`를 씁니다. 기존 `lerp(..., dt*k)`는 바꾸지 않습니다(회귀 방지).
- 모든 신규 리소스에 `dispose()`를 보장합니다(세트 전환 5회 후 `renderer.info.memory` 증가 0).

---

## 4. 구현 계획 (최종)

| 단계 | 작업 | 파일 | 완료 기준 | 위험 |
|---|---|---|---|---|
| **P0** | 계측 오버레이(`?debug=1`: fps EMA, 1% low, `renderer.info` calls/tris, JS heap) + 기준선 기록 | `SurfEngine.ts` | 기준선 수치를 문서에 기입 | 낮음 |
| **P1** | 빠른 효과: `compileAsync` + 숨김 객체 컴파일, 플레이 중 DPR 변경 예약화 | `SurfEngine.ts` | 첫 돌고래/배럴 등장 시 50ms 초과 프레임 0 | 낮음 |
| **P2** | 갈매기 G-B (지오메트리, GPU 애니메이션, 3그룹 궤적) | `seagull.ts`(신규), `environment.ts` | 드로우콜 1, 5개 부위 육안 식별, CPU 0.1ms 미만 | 낮음 |
| **P3** | 노이즈 텍스처 치환 + `discard` 셰이더 변형 | `noiseTexture.ts`(신규), `waveMesh.ts` | 3구도 A/B 승인, 파도 패스 GPU 시간 감소(P0 대비) | 중간(외형 변화) |
| **P4** | 파도 생성·소멸 + 배럴 라이프사이클/디테일/랜덤 유지 (`uLifeAmp`/`uLifeFoam`, `BarrelController`, TS 미러) | `barrelController.ts`(신규), `waveMesh.ts`, `waveMath.ts`, `SurfEngine.ts`, `types/game.ts`, `audio.ts`, `App.tsx`, `index.css` | 생성→소멸 연속 전환, 배럴 4종 아키타입·더블업 재개방·스핏·디테일 확인, 미러 오차 < 1e-4 | 중간(게임 밸런스) |
| **P5** | 거품 GPU 이관(공유 GLSL 청크), CPU 루프 삭제, 3→2 드로우콜 | `waveMesh.ts` | 거품 CPU 0ms, 외형 동등 | 중간 |
| **P6** | 적응형 품질 컨트롤러 | `qualityController.ts`(신규), `SurfEngine.ts` | 플레이 중 `setSize` 호출 0, 단계 전환 시 튐 없음 | 낮음 |
| **P7** | 실기기 검증·튜닝 (`u`/`z` 비선형 정점 분포는 `waveMesh.ts` L783·L788에 기구현 완료로 제외) | — | 수용 기준 통과 | 낮음 |

- 순서 근거: 위험이 낮고 효과가 즉각적인 P1을 먼저 하고, 독립적인 P2·P3는 병렬로 진행합니다. 파도 본체(P4·P5)는 노이즈 텍스처(P3) 이후에 합니다(침식에 텍스처가 필요).
- **TS↔GLSL 미러 검증**: `scripts/verify-realism.mjs`(Vite `ssrLoadModule` 기반, 추가 의존성 0)로 `waveMath`, `noiseTexture`, `barrelController`, `seagull`, `qualityController` 회귀 검증을 수행합니다.

---

## 5. 수용 기준

**성능** (중급 안드로이드, 노트북 내장 GPU, 데스크톱)
- 평균 fps: 데스크톱 58 이상, 모바일 45 이상(최저 티어에서 30 보장), 1% low 40 이상
- 50ms 초과 프레임: 5분 플레이 중 0회(첫 등장 객체 포함)
- 드로우콜: 갈매기 1, 거품 2. 씬 전체는 P0 기준선 이하
- CPU: 거품 0ms, 갈매기 0.1ms 미만. JS 힙은 5분간 5MB 미만 증가

**시각**
- 파도: 수평선 너울 → 벽 생성 → 립 → 붕괴 → 거품 레이스 침식 → 수면 복귀 → 재생성이 한 사이클 안에서 끊김 없이 이어질 것
- 배럴: 형성 → 랜덤 유지(호흡·핀칭·더블업 재개방) → 스핏/오픈 소멸, 천장 석션 리브·옥색 역광·하단 셀룰러 코스틱이 육안 확인될 것
- 갈매기: 근거리에서 부리(붉은 점)·눈·3분절 날개(검은 끝깃)·몸통 명암·꼬리 전개·발 접힘이 식별될 것. 패스바이로 속도감이 체감될 것
- 품질 단계 전환 시 눈에 띄는 튐이 없을 것

---

## 6. 기각·보류한 안과 이유

| 안 | 상태 | 이유 |
|---|---|---|
| W-B 다중 파도 메쉬 교대 | 기각 | 정점·드로우콜 2배, `waveMath.ts` 충돌 판정 전면 재작성 |
| v1 단일 `life` 스칼라로 전 단계 재구성 | 기각 | 이미 있는 jack/pitch/collapse 공간 모델과 섹션 상태머신과 중복 |
| G-A 3-LOD 갈매기 | 기각 | 16마리 규모에서 드로우콜·CPU·팝핑만 증가 |
| G-C VAT 베이크 | 보류 | 모션 품질은 최고지만 float 텍스처 호환 분기 필요. G-B 결과가 부족하면 재검토 |
| G-D GLB + SkinnedMesh | 기각 | 드로우콜 6~12, 로딩(버퍼링) 발생 |
| 1/60 고정 타임스텝 | 기각 | 자이로 입력 지연, 대규모 회귀 위험 |
| 플레이 중 DPR 변경 | 기각 | 프레임버퍼 재할당 히치 |

## 7. 적용한 기본 가정 (변경 가능)
- 갈매기 톤: 돌고래/서퍼와 같은 **스타일라이즈드 리얼리즘**, 메쉬는 **코드 생성**(에셋 파일 없음)
- 최소 지원: 중급 모바일 45fps, 최저 티어 30fps 보장
- 플레이 중 파도 최저 높이 30%(리폼), 타이틀 화면은 완전 소멸 연출

---

## 8. 후속 고도화 기록 (배럴 완전 감김 · 돌고래식 갈매기 · 배럴 카메라 · 우측 바다)
- **배럴 완전 감김 (`barrelClose`)**: `waveMath.ts` / `waveMesh.ts` (`WAVE_CORE_GLSL`)에 `barrelClose` (0~1) → `closeK` 신호를 추가하고 `phiMax`를 최대 `1.58π`까지 연장해 립 끝이 수면(`floorY = seamY - 0.06` / `collapse > 0.35` 시 `seamY + 0.18 * env`)에 닿아 닫힌 튜브를 형성하도록 개선. `barrelController.ts`가 아키타입별로 완전 감김(`fullWrap`, 45~70%) 여부를 추첨하고 타이틀 데모에서도 주기적으로 완전 감김을 연출.
- **갈매기 돌고래식 색상 (`seagull.ts`)**: 돌고래의 카운터셰이딩(`0x2c6f91` → `0xe6f6fc`)을 버텍스 컬러 그라데이션으로 머리(진한 청색 정수리 → 옅은 볼/목), 꼬리(옅은 뿌리 → 중앙이 짙은 청색 끝깃, 옅은 아랫면), 다리·발(청회색 상부 → 주황 발목, 윗면 끝 청색 톤, 옅은 발바닥)에 적용. 삼각형 수(650) 및 단일 드로콜(`InstancedMesh`) 유지.
- **배럴 내부 카메라 & 수면 아래 클리핑 방지 (`SurfEngine.ts`, `waveMath.ts`, `waveMesh.ts`)**:
  - 기존에는 립이 감기고 `collapse >= 0.45`일 때 카메라를 립 바깥(`leftmostX - 1.8`)으로 밀어내어 배럴 내부 시선이 막히고, 수면 하한 가드 부재로 페이스 아래로 잠기는 문제가 있었음.
  - `barrelCamBlend` 선행 진입, 배럴 출구(`z = -14`) 중심 조준, `sampleFaceXAtY`/`sampleWaterSurfaceYAtX` 기반의 튜브 내부 회랑 클램프, 보간 후 절대 수면/립 가드(`minAllowedY = max(wyNow, wyAhead) + 1.05`), 그리고 `FOAM_CLOUD_FRAG` 근거리 렌즈 페이드를 추가해 전 구간 수면 침수 0회 및 완전 감김 배럴 시야 유지.
- **파도 너머 우측 바다 (`waveMesh.ts`, `waveMath.ts`, `environment.ts`, `constants.ts`)**:
  - `waveMath.ts`/`waveMesh.ts`의 비파괴 뒷면(`u > 0.68`, `curlOn → 0`)을 `seamY`까지 7.5m 완만하게 연결하고 `WAVE_FRAGMENT_SHADER`의 `gl_FrontFacing` 노멀 반전 및 `insideMask` 마스킹으로 닫힌 배럴 외부 음영 왜곡을 제거.
  - `OUTER_OCEAN_FRAGMENT_SHADER`를 좌우 대칭(`abs(vWorldPos.x)`)으로 확장하고 동일 프래그먼트 셰이더를 공유하는 `backOcean` 메쉬(드로우콜 +1, `x = -15.4 .. +240`) 및 `skyMat` 수평선 하단 바다 폴백을 추가.
- **배럴 착수 프랙탈 분해 & 충격 파티클 (`F1 + F2 + P1 + P2`, 드로우콜 +0 · 텍스처 +0 KB · GC 0)**:
  - **F1 (`waveMesh.ts` `evalRowPoint`)**: 시각 전용(`applyScallop`) 경로에 C1 스플래시 에이프런 곡선(수면 위 `knee = 0.42`부터 `-X` 플레어)과 4옥타브 리지드 프랙탈 스캘럽을 추가해 직선 절단 실루엣을 제거(물리·카메라 판정 무영향).
  - **F2 (`waveMesh.ts` `SHARED_FRACTAL_SPLASH_GLSL`, `evalFractalCurtain`)**: 닫힌 배럴의 `solidTip` 단색 띠를 도메인 워핑 리지드 프랙탈 물줄기 결·노멀 요철 및 태양/언더립 음영(`foamWrap`·`underLipShade`)으로 분해하고, 늘어난 UV `discard` 대신 월드 좌표 등방성 `(worldZ, vWorldPos.y)` 프랙탈 물방울 가장자리(`u > 0.952`, 착수 시 실선화·저사양 모바일 미스트 페이드)를 적용. `outerOcean`은 `WAVE_SEAM_X`에 전용 정점 열(`aSeamFactor = 1.0`)을 두고 스카이 반사·안개 계수와 월드 좌표 연속 `evalFractalSplashFoam` 거품 벨트를 일치시켜 `u = 0` 경계를 가로질러 충격 거품·동심원 리플로 융합.
  - **P1 (`particles.ts`, `SurfEngine.ts`)**: 공용 `noiseTexture`와 정적 `aSeed` 속성을 입혀 `mist`/`foam` 입자 자체를 회전·프랙탈 워핑·레이스 침식으로 찢어내고 근거리 렌즈 페이드(`vCamFade`)를 추가. `touchdownSprayTimer`가 `u = 0.99` 실제 착수 접점(`aboveWater < 0.95m`)을 추적해 `foam`·`drop`/`bubble`·저공 `mist` 3종을 방출.
  - **P2 (`waveMesh.ts` `FOAM_GPU_VERT`/`FOAM_CLOUD_FRAG`, `qualityController.ts`)**: `FOAM_PRIMARY_COUNT`를 `60 롤러 + 24 내부 볼 + 32 착수 쿠션(kind=3) = 116`(티어별 `46/70/94/116`)으로 교차 배치(interleave)해 전 품질 티어에서 착수 포말 쿠션이 유지되며, `FOAM_CLOUD_FRAG`에도 도메인 워핑 프랙탈 가장자리 침식을 적용.
- **실사 레퍼런스 기반 파도 붕괴·소멸 포말 구름 & 서퍼 배럴 자세·유체 물리 (`waveMesh.ts`, `surferMesh.ts`, `SurfEngine.ts`, `barrelController.ts`, `App.tsx`)**:
  - **파도 소멸·붕괴 포말 구름**: 붕괴(`collapse`) 구간에서 후방 포말 산맥(`FOAM_GPU_VERT` 롤러·볼·추격·보어 전선)이 두껍게 부풀어 오르고 `outerOcean` 바다 쪽(`-X`)으로 최대 `11.5m` 폭의 프랙탈 포말 잔향 띠를 남긴 뒤 `uLifeFoam` 레이스 침식으로 소멸.
  - **서퍼 배럴 턱 & 물벽 핸드드래그 IK (`surferMesh.ts`)**: 실제 파이프라인 배럴 자세(피그독/드롭니 스쿼트, 상체 수평 폴딩, 출구 응시 헤드업, 앞팔 노즈 리드, 뒷손 물벽 스킴 드래그 + 물방울 스프레이)와 화이트워터 난류 채터·펌핑 리듬·착지 무릎/노즈 충격 흡수를 구현.
  - **유체 물리 & 조작성 개선**: `↓/S`(웅크리기)를 배럴 내부에서는 공기저항 감소 가속(`+3.4~5.2` 배럴 턱)으로, 오픈 페이스에서는 감속(스톨)으로 자동 분리. 사면 중력·잭업 석션·화이트워터 횡밀림·착수 립 반발력·스핏 추진력·속도 연동 클로즈아웃 탈출·지붕 관통 점프 방지·블라인드 장애물 스폰 제거·모바일 `펌핑`/`턱` 터치 버튼을 추가.

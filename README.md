# 지적도 다운로더

대한민국의 도로명주소·지번주소 또는 지도에서 고른 지점을 기준으로, **반경 10m~3km의 연속지적도와 항공사진을 ZIP 하나에 저장**하는 Windows 앱입니다. GIS에서는 SHP를, CAD에서는 필지 경계와 항공사진을 겹쳐 놓은 통합 DXF를 열 수 있습니다.

**개발 버전** 0.1.0 · **제작** sey-choi · **기반 기술** Tauri 2, MapLibre GL JS

![서울시청 주변의 필지 경계, 선택한 필지의 흰 테두리, 반경 입력칸과 ZIP 다운로드 버튼](docs/seoul-parcels.png)

## 처음 사용하기

1. **앱을 실행합니다.** Windows 설치 파일을 받았다면 `지적도 다운로더_0.1.0_x64-setup.exe`를 실행합니다. 소스에서 시작하려면 아래의 **로컬 실행과 빌드** 절을 따르세요.
2. **브이월드 키를 등록합니다.** 브이월드에서 발급받은 키를 앱 상단의 **API 설정**에 입력하고 저장합니다. 새 키를 신청할 때 서비스유형은 **기타(QGIS, ArcGIS 등)**를 선택하고 비활성화된 서비스URL은 비워 둡니다. 상단 **사용방법**에서 신청서 선택 항목과 다운로드 과정을 화면으로 확인할 수 있습니다. 주소 검색·역지오코딩, 연속지적도 WMS/WFS, 항공영상 WMTS를 사용하며, 건물과 용도지역 조회에는 2D 데이터 API가 필요합니다. [브이월드](https://www.vworld.kr/)
3. **위치를 선택합니다.** 상단 검색창에 `세종대로 110` 또는 `태평로1가 31`처럼 입력하고 결과를 선택합니다. 지도에서 원하는 지점을 직접 클릭해도 됩니다. 선택한 필지는 검은 외곽선을 두른 흰 선으로 표시됩니다.
4. **반경을 입력하고 저장합니다.** 기본 반경은 **200m**입니다. **ZIP 다운로드**를 누른 뒤 저장 위치와 이름을 정합니다. 수집과 압축이 끝나면 **ZIP 열기** 또는 **저장 폴더 열기**를 선택할 수 있습니다.

기본 파일명은 한국 날짜 기준 `YYYY-MM-DD_주소.zip`입니다. 주소를 찾을 수 없는 지점은 좌표를 사용합니다.

## 다운로드 자료

반경 원과 교차하는 필지는 **경계 전체**가 저장됩니다. 따라서 원 가장자리의 필지는 도면에서 원 밖까지 이어질 수 있습니다.

| ZIP 내부 경로 | 내용 |
| --- | --- |
| `SHP자료/` | 필지 폴리곤과 필지고유번호(PNU)·지번·주소 속성. 자료별로 SHP, SHX, DBF, PRJ, CPG를 함께 저장합니다. |
| `DXF자료/통합지적도.dxf` | 필지, 주소 문자, 반경 원, 항공사진, 수집된 건물·용도지역을 자료별 레이어로 담은 도면입니다. |
| `JPG자료/` | 반경 원을 둘러싼 정사각형 범위의 브이월드 항공사진(`.jpg`), 픽셀 위치 정보(`.jgw`), 좌표계 정의(`.prj`)입니다. |
| `추가자료/` | 건물통합정보와 용도지역 4종(도시·관리·농림·자연환경보전지역)의 GeoJSON 및 `수집결과.txt`입니다. 결과 파일에서 자료별 건수와 수집 실패 여부를 확인할 수 있습니다. |

**CAD에서 항공사진을 보려면 ZIP 전체를 먼저 풀고 `DXF자료/통합지적도.dxf`를 여세요.** 도면은 `../JPG자료/항공사진.jpg`를 상대 경로로 참조합니다. 다른 폴더나 PC로 옮길 때도 두 폴더를 함께 옮겨야 합니다. SHP 파일과 CAD 레이어는 `연속지적도(PARCEL)`, `건물통합정보(LT_C_BLDGINFO)`처럼 표시됩니다. CAD에는 `주소(ADDRESS)`, `검색반경(RADIUS)`, `항공사진(AERIAL)` 레이어도 있습니다.

SHP·DXF·JPG는 **EPSG:5179**(미터)를 사용합니다. 추가 자료 GeoJSON은 **EPSG:4326**(경도·위도)을 사용합니다.

## 지도와 검색

- 위치 접근을 허용하면 현재 시·도에서 시작합니다. 위치를 확인할 수 없으면 남한 전도를 표시합니다.
- 일반지도에서는 필지 경계를 검은 선으로, 우측 상단 **위성지도**를 켜면 흰 선으로 표시합니다. 전체 경계선은 확대 단계 15부터 나타납니다.
- 검색이나 클릭으로 지점을 고르면 반경 원 전체가 들어오도록 지도가 이동합니다. 드래그하면 자동 이동이 멈추고, 새 지점을 선택하거나 반경을 바꾸면 다시 맞춰집니다.
- 배경지도는 보이는데 주소 검색이나 필지 조회가 실패한다면 **API 설정**의 키와 브이월드 사용 권한을 확인하세요. HTTP 503 또는 응답 시간 초과가 표시되면 잠시 후 다시 시도하세요. 배경지도와 브이월드 조회는 서로 다른 서비스를 사용합니다.

일반지도는 OpenFreeMap의 OpenStreetMap 자료, 화면의 위성지도는 Esri World Imagery를 사용합니다. 다운로드하는 항공사진과 연속지적도의 출처는 국토교통부 브이월드입니다. 국가 경계 마스크에는 Natural Earth 자료를 사용합니다.

## 로컬 실행과 빌드

Windows에 Git, Node.js 24, Rust stable, Microsoft C++ Build Tools의 **C++를 사용한 데스크톱 개발** 구성 요소, Microsoft Edge WebView2를 준비합니다. [Tauri Windows 개발 환경 안내](https://v2.tauri.app/start/prerequisites/)

```powershell
git clone https://github.com/sey-choi/-.git cadastral-downloader
cd cadastral-downloader
npm ci
npm run tauri dev
```

| 목적 | 명령 | 결과 |
| --- | --- | --- |
| 프런트엔드 빌드 | `npm run build` | `dist/` |
| 로컬 실행 파일 빌드 | `npm run tauri build -- --no-bundle` | `src-tauri/target/release/cadastral-downloader.exe` |
| Windows 설치 파일 및 업데이트 서명 생성 | `npm run tauri build` | `src-tauri/target/release/bundle/nsis/` |

설치 파일을 배포용으로 빌드할 때는 `TAURI_SIGNING_PRIVATE_KEY`에 앱의 업데이트 공개 키와 짝을 이루는 개인 키 경로 또는 내용을 지정합니다. 암호가 있는 키는 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`도 설정합니다. 사용자의 브이월드 키는 별도로 `%APPDATA%\kr.seychoi.cadastral\vworld.json`에 저장됩니다.

## 배포와 자동 업데이트

현재 개발 버전은 **0.1.0**입니다. 앱은 시작할 때 GitHub Releases의 `latest.json`을 조회하고, 더 높은 버전이 있으면 서명을 검증한 뒤 설치합니다. 같은 0.1.0으로 다시 빌드한 파일은 직접 실행하거나 설치해야 합니다.

새 버전을 배포할 때는 앱 버전을 올리고 일치하는 `v<버전>` 태그를 푸시합니다. GitHub Actions가 Windows 설치 파일, 서명, 업데이트 메타데이터를 생성합니다. 배포용 서명 키는 저장소의 Actions 시크릿으로 설정합니다. [릴리스 워크플로](.github/workflows/release.yml) · [GitHub Releases](https://github.com/sey-choi/-/releases)

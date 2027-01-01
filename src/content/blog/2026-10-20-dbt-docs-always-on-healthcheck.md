---
title: 'dbt Docs를 상시 제공하기까지: git-sync 갱신과 헬스체크 분리'
description: 'git-sync를 이용한 dbt Docs 갱신과 헬스체크 분리, 실제 경로의 검증 결과를 정리한다.'
pubDate: 2026-10-20
type: Log
tags: ['data', 'dbt', 'Airflow', 'Kubernetes', 'data engineering']
draft: false
---

안녕하세요.

dbt Docs를 상시 제공하고 문서 요청과 헬스체크를 분리한 과정을 소개합니다.

dbt 모델과 문서를 팀에서 편하게 볼 주소가 필요했습니다. 처음에는 Pod의 Python HTTP 서버에 포트 포워딩으로 접속했지만 문서를 볼 때마다 연결을 준비해야 했습니다.

기존 Airflow 환경에 dbt Docs를 상시 제공하고 Git 변경에 따라 문서를 갱신하도록 구성했습니다. 이후 반복된 연결 종료 오류를 조사해 문서 요청과 로드밸런서 헬스체크를 분리했습니다.

아래 코드와 설정은 필요한 부분만 남겼고 시스템 이름과 경로는 일반화했습니다.

## 기존 git-sync로 문서 갱신하기

Airflow는 이미 git-sync로 DAG와 dbt 프로젝트를 받고 있었습니다. 문서 때문에 이미지를 다시 빌드할 필요는 없었습니다.

DAG에서 문서를 생성해 오브젝트 스토리지에 올리는 방법도 검토했습니다. 모델과 문서 변경을 기존 Git 동기화 흐름에 연결하기 위해 기존 Pod에서 생성과 제공을 함께 처리하기로 했습니다.

Airflow 웹서버 Pod의 문서용 컨테이너에서 한 작업은 커밋 변경을 확인하고 문서를 생성하며 다른 작업은 마지막 게시 HTML을 HTTP로 제공합니다.

```mermaid
flowchart LR
    git["Git 저장소"] --> sync["git-sync"]
    subgraph pod["기존 Airflow 웹서버 Pod"]
        sync --> watcher["커밋 변경 확인·문서 생성"]
        watcher --> html["게시된 단일 HTML"]
        html --> server["문서 HTTP 서버"]
    end
    browser["브라우저"] --> alb["로드밸런서"]
    alb --> service["문서 전용 Service"]
    service --> server
```

문서 생성에는 `dbt docs generate --static`을 사용했습니다. dbt Core 1.x에서 이 명령은 프로젝트를 컴파일하고 DB 카탈로그를 조회합니다. `--static`은 필요한 정보를 HTML 하나에 담습니다. `dbt run`이나 `dbt build`는 실행하지 않지만 카탈로그 조회 권한과 연결은 필요합니다. [dbt Core 1.x 문서 생성 명령 설명](https://github.com/dbt-labs/docs.getdbt.com/blob/current/website/docs/reference/commands/cmd-docs.md)

단일 HTML은 여러 파일의 버전을 맞출 필요 없이 생성된 파일 하나를 교체해 게시할 수 있습니다.

## 생성 중인 문서는 공개하지 않기

git-sync의 심볼릭 링크가 가리키는 경로의 마지막 디렉터리 이름은 커밋 해시입니다. 이 값을 마지막 게시 커밋과 비교합니다. [git-sync의 링크와 디렉터리 계약](https://github.com/kubernetes/git-sync)

빌드 시작 시 링크를 해석해 실제 커밋 경로의 dbt 프로젝트를 임시 디렉터리에 복사합니다. 이후 복사본에서 생성하므로 빌드 중 링크가 바뀌어도 입력은 바뀌지 않습니다.

복사와 생성이 성공하면 `target/static_index.html`을 게시 디렉터리의 임시 파일로 옮기고 같은 파일시스템에서 `os.replace()`로 교체합니다.

```python
staging = public_dir / ".index.html.tmp"
shutil.copyfile(project / "target" / "static_index.html", staging)
os.replace(staging, public_dir / "index.html")
```

서비스 중인 `index.html`에 직접 덮어쓰지 않아 요청 시점에 쓰다 만 HTML이 전달되는 일을 피합니다. 마지막 게시 커밋도 교체에 성공한 뒤에만 기록했습니다.

생성이 실패하면 기존 문서를 그대로 둡니다. 실패한 커밋을 게시 완료로 기록하지 않아 다음 확인 주기에 다시 시도합니다. 빌드 도중 새 커밋이 들어오면 현재 빌드를 마친 뒤 다음 주기에 확인합니다.

기존 문서 유지는 프로세스가 살아 있는 동안의 이야기입니다. 게시 디렉터리도 임시 디렉터리이므로 재시작하면 다시 생성해야 합니다. 갱신 기준은 Git 커밋이라 같은 커밋에서 DB 메타데이터만 바뀌는 경우는 감지하지 않습니다.

## 페이지는 열리는데 연결 종료 오류가 반복됐다

상시 접속 경로를 연결한 뒤 문서는 열렸지만 서버 로그에는 일정한 간격으로 다음 기록이 남았습니다.

```text
"GET / HTTP/1.1" 200 -
...
copyfile(...)
sendall(...)
ConnectionResetError: [Errno 104] Connection reset by peer
```

처음에는 `200`으로 응답한 요청에서 오류가 난 이유가 헷갈렸습니다. `SimpleHTTPRequestHandler`는 응답을 준비하며 요청을 기록한 뒤 파일 본문을 전송합니다. 따라서 액세스 로그의 `200`만으로 본문 전체 수신을 보장할 수 없습니다. traceback은 본문 전송 경로에서 발생했습니다. [Python HTTP 서버의 응답 처리 설명](https://docs.python.org/3.12/library/http.server.html)

로드밸런서 헬스체크도 문서 루트 `/`를 요청하고 있었습니다. 요청 경로와 반복 주기를 보고 상태 확인 중 본문 전송이 끝나기 전에 상대가 연결을 닫는 상황을 의심했습니다.

로컬에서 큰 HTML을 제공하고 TCP 클라이언트가 헤더를 받은 직후 RST로 연결을 닫자 같은 본문 전송 경로에서 연결 종료 예외가 재현됐습니다.

이 실험은 응답 도중 연결이 종료되면 예외가 발생할 수 있음을 보여줍니다. 로드밸런서가 본문을 어디까지 읽는지나 연결 종료 조건을 확인한 것은 아닙니다.

예외를 잡아 로그를 줄이는 방법도 시도했지만 최종적으로는 헬스체크가 문서 본문을 요청하지 않도록 변경했습니다.

## 헬스체크에서 게시 파일의 존재만 확인하기

`/healthz`는 현재 제공할 문서의 존재 여부를 확인합니다.

| 서버 상태 | `/healthz` 응답 |
| --- | --- |
| 시작 후 아직 문서를 게시하지 못함 | `503` |
| 문서를 한 번 이상 성공적으로 게시함 | `200` |
| 이후 갱신에 실패했지만 기존 문서가 남아 있음 | `200` |
| 프로세스 재시작으로 게시 파일이 사라짐 | 새 문서를 게시하기 전까지 `503` |

핵심 분기는 다음과 같습니다.

```python
if urlsplit(self.path).path == "/healthz":
    ready = (Path(self.directory) / "index.html").is_file()
    self.send_response(200 if ready else 503)
    self.send_header("Content-Length", "0")
    self.end_headers()
    return None
```

이 분기를 `SimpleHTTPRequestHandler`의 `send_head()`에 둬 `GET`과 `HEAD`에 같은 기준을 적용했습니다. 파일을 열거나 dbt를 실행하지 않고 DB에도 연결하지 않습니다. 본문은 비우고 `Cache-Control: no-store`를 설정했습니다.

이 확인은 최신성을 보장하지 않습니다. 새 커밋의 생성에 실패해도 기존 문서를 제공할 수 있으면 `200`이며 생성 실패는 갱신 로그에서 확인해야 합니다.

문서 요청은 `/`와 `/index.html`만 허용합니다. 첫 생성 전에는 문서 요청에도 `503`을 반환합니다.

## Service를 나눠 문서 헬스체크 적용하기

서버에 `/healthz`를 추가한 뒤 로드밸런서가 실제로 그 경로를 확인하도록 설정해야 했습니다.

기존에는 Airflow 웹 UI와 문서 포트가 같은 Service에 있었습니다. NCloud ALB Ingress Controller는 Service의 헬스체크 annotation을 Ingress 설정보다 우선하므로 웹 UI와 문서의 설정 범위를 분리하기로 했습니다. [NCloud ALB Ingress 설정 안내](https://guide.ncloud-docs.com/docs/k8s-k8sexamples-albingress)

같은 Pod를 선택하는 문서 전용 Service를 추가해 문서 포트만 연결했습니다.

```yaml
metadata:
  annotations:
    alb.ingress.kubernetes.io/healthcheck-path: /healthz
    alb.ingress.kubernetes.io/healthcheck-protocol: HTTP
    alb.ingress.kubernetes.io/healthcheck-interval-seconds: "30"
```

Ingress 문서 경로도 이 Service로 연결했습니다. Service는 나뉘었지만 프로세스는 기존 Airflow 웹서버 Pod에서 실행되므로 Pod의 재시작이나 장애 영향은 분리되지 않습니다.

사용 중인 Airflow Helm chart에 임의 리소스를 추가할 `extraObjects`가 없어 Service를 관리하는 작은 chart를 별도 Helm release로 설치했습니다. 문서 헬스체크 설정을 바꿀 때 Airflow 전체 설정을 변경하지 않아도 됩니다.

## Git 반영과 프로세스, 실제 경로를 각각 확인하기

watcher는 git-sync의 새 커밋을 감지하지만 실행 중인 Python 서버 자체를 다시 읽지는 않습니다. 모델이나 설명은 문서 재생성으로 반영되지만 HTTP 처리 코드를 바꾼 이번에는 동기화를 확인한 뒤 서버 프로세스를 재시작해야 했습니다.

Ingress 변경에도 시차가 있었습니다. 병합 직후에는 `/` 요청과 연결 종료 오류가 계속 보였습니다. Argo CD는 `Synced`였지만 동기화된 리비전은 변경 전 커밋이었습니다. 새 리비전이 적용되자 Ingress 대상이 바뀌고 로그에도 `GET /healthz`가 나타났습니다.

Ingress가 새 Service를 먼저 가리켰을 때 해당 Service는 아직 없었습니다. 이후 서버 코드와 프로세스를 준비하고 Service를 설치해 최종 연결을 검증했습니다. 다시 적용한다면 다음 순서로 진행합니다.

1. 새 코드로 서버를 실행하고 내부에서 `/healthz`가 동작하는지 확인합니다.
2. 문서 전용 Service를 만들고 대상 엔드포인트가 연결됐는지 확인합니다.
3. Ingress를 새 Service로 전환합니다.
4. 로드밸런서를 거친 실제 요청과 서버 로그를 확인합니다.

## 검증한 결과와 남은 제약

로컬에서 생성 실패·시간 초과·게시 실패 시 이전 문서 유지와 실패 커밋 재시도를 검증했습니다. 생성 중 링크가 바뀌면 다음 갱신에서 새 커밋을 처리하는지도 확인했습니다.

`/healthz`는 파일 유무에 따라 `GET`과 `HEAD`의 상태 코드와 빈 본문을 확인했습니다. 문서 파일을 열지 않는 점과 일반 요청 예외를 일괄적으로 감추는 처리가 없는 점도 테스트했습니다. 관련 단위 테스트는 모두 통과했습니다.

테스트 서버 확인 후 운영에도 적용했습니다. 운영 내부 Service에서 문서 본문을 끝까지 받아 `Content-Length`와 크기를 대조했습니다. `/healthz`의 `GET`·`HEAD`는 내부 Service와 로드밸런서에서 모두 `200`과 길이 0을 반환했습니다.

경로 전환 후 테스트와 운영에서 각각 1분간 로그를 확인했습니다. `/healthz` 요청은 기록됐고 반복되던 연결 종료 예외는 관찰되지 않았습니다. 장기간 안정성을 측정한 결과는 아닙니다.

포트 포워딩 없이 문서를 열고 Git 변경에 따라 갱신할 수 있게 됐습니다.

HTTP 제공에는 Python 표준 라이브러리 서버를 사용했습니다. 공식 문서는 이를 프로덕션 용도로 권장하지 않습니다. 계속 운영하려면 정적 파일 서버와 배포 단위를 다시 검토해야 합니다. [Python HTTP 서버의 사용 범위](https://docs.python.org/3.12/library/http.server.html)

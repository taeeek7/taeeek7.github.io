---
title: 'Airflow 2.9에서 3.4로, 무엇이 달라졌을까?'
description: 'Airflow 2 지원 종료를 계기로 3.4.1로 전환하며 작업 실행 경로와 DAG 배포 방식을 다시 살펴봤다.'
pubDate: 2026-12-31
type: Article
tags: ['data', 'Airflow', 'Kubernetes', 'data engineering']
draft: false
---

안녕하세요.

오늘은 Airflow를 2.9에서 3.4로 올리면서 무엇을 바꾸고 무엇을 그대로 뒀는지 이야기해 보려고 합니다.

5일 전 누락된 데이터를 다시 적재할 때 SQL의 날짜 조건을 직접 바꾸고 로컬에서 해당 DAG를 실행하곤 했습니다. 처리 날짜를 정확히 고르고 기존 정기 실행에 영향을 주지 않는 일이 필요했습니다.

2024년 [Airflow 도입 과정](/blog/2024-10-07-airflow-intro/)에서는 Compose로 시작했습니다. 이후 Kubernetes에서 운영하며 Airflow 2의 지원 종료를 이미 알고 있었고, dbt 개편 전에 버전을 먼저 올려 2027년 관리 지점을 줄이는 계획을 준비하기로 했습니다. 기존 DAG의 호환성과 점검 시간을 확보하면서 정기 실행을 누락하지 않는 것이 우선이었습니다.

## 출발점과 목표 버전을 정하다

전환 전 차트의 앱 버전과 작업 Pod 템플릿에는 2.10.5가 표시돼 있었습니다. 반면 설정, 상시 Pod의 이미지 태그와 최근 이미지 이벤트는 2.9.3 계열을 가리켰습니다. 실행 환경을 기준으로 2.9.3을 출발점으로 삼았습니다. 2024년 Compose 예제의 버전과 숫자는 같지만, 당시 Compose와 전환 직전의 Kubernetes 운영 환경은 서로 다른 구성입니다.

[Apache Airflow 지원 정책](https://airflow.apache.org/docs/apache-airflow/2.11.1/installation/supported-versions.html)에 따르면 Airflow 2는 2026년 4월 22일 지원이 종료됐습니다. 기존 버전을 계속 쓰면 이후 발견되는 보안 문제와 호환성 문제에 대한 대응 부담이 남습니다. 3.4.1을 목표로 정했고 2.11.2는 메타데이터 DB 이전 경로를 검증하는 중간 단계로 사용했습니다. [3.4.1 릴리스 노트](https://airflow.apache.org/docs/apache-airflow/3.4.1/release_notes.html#airflow-3-4-1-2026-12-11)에는 3.4.0에서 실행 이력이 쌓일수록 부담이 커질 수 있던 렌더링 필드 정리 쿼리의 개선도 포함돼 있습니다.

전환에는 메타데이터 DB 이전과 배포 중단이 따릅니다. 버전 변경 자체가 쿼리 비용이나 SQL 실행 시간을 줄여준다고 가정하지 않았습니다.

## 작업 Pod의 실행 경로

매일 객실 실적을 집계하는 DAG를 예로 들면, Scheduler가 실행할 태스크를 정하고 KubernetesExecutor가 작업 Pod를 만듭니다. 이 방식은 전환 전후에 유지했습니다. 달라진 부분은 작업 Pod가 Airflow에 상태와 실행 정보를 요청하는 경로입니다.

```mermaid
flowchart LR
    subgraph old["Airflow 2.9"]
        S2["Scheduler"] --> P2["집계 작업 Pod"]
        P2 <--> D2[("메타데이터 DB")]
    end
    subgraph new["Airflow 3.4"]
        S3["Scheduler"] --> P3["집계 작업 Pod"]
        P3 <--> A3["Execution API"]
        A3 <--> D3[("메타데이터 DB")]
    end
```

그림은 같은 집계 태스크의 실행 지시와 Airflow 메타데이터 접근을 단순화한 것입니다. 2.9에서는 작업 프로세스가 메타데이터 DB에 직접 연결합니다. 3.4에서는 작업 실행 시 Task SDK와 Execution API를 통해 상태, Variable이나 XCom 등을 주고받습니다. API Server가 요청을 처리해 메타데이터 DB와 연결합니다. 집계 대상 데이터베이스에 접근하는 경로까지 이 API로 바뀌는 것은 아닙니다. [Airflow 3 업그레이드 안내](https://airflow.apache.org/docs/apache-airflow/3.4.1/installation/upgrading_to_airflow3.html)

이제 작업 Pod에서 DB에 직접 연결할 필요가 없는 대신 내부 API에 도달하고 인증할 수 있어야 합니다. API 장애나 인증 실패도 태스크 실행에 영향을 줄 수 있어 확인 대상에 포함했습니다. 이 설명은 작업 실행 경로에 대한 것입니다. DAG 파일을 파싱하는 코드와 Triggerer에서 실행되는 코드는 메타데이터 DB에 직접 접근할 가능성이 남아 있습니다. [Airflow 보안 모델](https://airflow.apache.org/docs/apache-airflow/3.4.1/security/security_model.html)

DAG Processor도 독립 컴포넌트로 두었습니다. DAG 파일을 파싱해 직렬화하고 Scheduler는 이를 바탕으로 실행 일정을 관리합니다. API Server는 UI와 API를 제공합니다. [Airflow 구성 요소](https://airflow.apache.org/docs/apache-airflow/3.4.1/core-concepts/overview.html)

## DAG 버전과 실행 코드는 별도로 봐야 한다

Airflow 3에는 DAG 구조의 버전 이력과 DAG 파일 및 관련 파일을 묶는 [Dag Bundle](https://airflow.apache.org/docs/apache-airflow/3.4.1/administration-and-deployment/dag-bundles.html)이 있습니다. Git에서도 이력을 볼 수 있지만 UI에서 태스크와 의존 관계의 버전을 바로 비교할 수 있기를 기대했습니다. 다만 구조 버전과 Git 커밋은 같은 값이 아닙니다. 외부 SQL이 바뀌어도 직렬화된 DAG 구조가 같으면 구조 버전은 그대로일 수 있습니다.

운영에서는 git-sync로 DAG와 dbt 프로젝트를 계속 배포하기로 했습니다. Airflow 3의 주요 실행 경로를 기존 방식으로 검증했고, 실행별 커밋 고정이 필요한 사례는 드물었기 때문입니다. 기본 LocalDagBundle은 디스크의 최신 코드를 사용하고 번들 버전을 고정하지 않습니다. 따라서 집계가 실행 중일 때 코드가 배포되면 뒤늦게 생성된 작업 Pod가 다른 코드를 읽을 수 있습니다. 호환되지 않는 DAG, SQL, manifest를 배포할 때 실행 중이거나 재시도를 기다리는 작업을 확인해야 합니다. 과거 실행을 다시 처리할 때도 당시 코드와 현재 코드의 호환성을 살펴야 합니다.

GitDagBundle은 로컬에서 별도로 시험했습니다. A 실행의 첫 태스크가 기다리는 동안 B 커밋을 배포하고 B 실행을 시작했습니다. 그 뒤 실행된 A의 후속 태스크는 여전히 A를 읽었습니다. DAG 구조를 바꾸지 않은 코드 변경과 태스크를 추가한 구조 변경도 각각 비교했습니다. 이 PoC는 격리된 Compose와 로컬 Git 저장소에서 진행했습니다. Kubernetes 환경의 인증과 네트워크, 재시도와 실제 dbt 결과까지 검증한 것은 아닙니다.

실행별 커밋 고정은 유용하지만 이번 전환에서는 GitDagBundle 도입을 보류했습니다. Kubernetes에서 별도의 접근 설정과 작업 Pod의 시작 지연, 캐시 및 재실행 동작을 검증해야 하기 때문입니다. 장시간 실행과 배포가 자주 겹치거나 과거 커밋으로 재처리할 필요가 커지면 다시 검토할 수 있습니다.

## dbt 개편을 나눈 이유

기존 dbt 모델은 Airflow 2에서도 실행할 수 있습니다. Airflow 전환과 모델의 업무 규칙 변경을 한 배포에 넣으면 결과 차이가 실행 환경에서 생겼는지 SQL 변경에서 생겼는지 구분하기 어렵습니다. 그래서 기존 저장소와 dbt 프로젝트를 유지하고, 먼저 같은 모델을 새 실행 환경에서 비교하기로 했습니다.

이 선택에는 두 번 검증하는 비용이 따릅니다. Airflow 전환 시 기존 모델의 결과를 비교하고, 이후 dbt 개편에서 바뀐 SQL을 같은 기준으로 다시 비교해야 합니다. 비교할 때는 원천 데이터의 시점과 한국 시간 기준 집계일을 맞춰야 합니다. 실행 환경을 먼저 고정하면 이후 모델 개편에서 생긴 차이를 좁혀 볼 수 있습니다. 기존 dbt 구성의 배경은 [Airflow와 dbt 도입기](/blog/2026-09-14-dbt-adoption/)에 정리했습니다.

## 날짜별 재처리와 앞으로의 운영

Airflow 3.0부터 UI의 DAG 버전 이력과 스케줄러 기반 Backfill을 사용할 수 있습니다. 3.4의 draining은 새 정기 실행을 막으면서 이미 대기하거나 진행 중인 실행을 마친 뒤 DAG를 일시정지할 수 있습니다. 수동 실행은 별도로 통제해야 합니다. 이 기능은 3.4 전환 이후 배포에 쓸 수 있으며, 2.9에서 처음 전환할 때는 사용할 수 없었습니다. [Airflow 3.0 소개](https://airflow.apache.org/blog/airflow-three-point-oh-is-here/) · [3.4 릴리스 노트](https://airflow.apache.org/docs/apache-airflow/3.4.1/release_notes.html#airflow-3-4-0-2026-11-06)

[Asset](https://airflow.apache.org/docs/apache-airflow/3.4.1/authoring-and-scheduling/assets.html)은 데이터 갱신을 후속 DAG의 실행 조건으로 표현하고, 파티션은 날짜 같은 키로 처리 대상을 나눠 추적할 수 있습니다. [Backfill](https://airflow.apache.org/docs/apache-airflow/3.4.1/core-concepts/backfill.html)은 과거 기간의 DAG 실행을 만들며 재처리 조건과 동시 실행 수를 지정할 수 있습니다. 이 기능들이 SQL 날짜 조건을 자동으로 바로잡거나 중복 적재를 막지는 않습니다. 처리 대상과 파라미터를 명확히 설계하면 날짜를 잘못 골라 적재할 가능성을 줄이고 누락과 재실행 범위를 파악하기 쉬울 것으로 기대합니다. 기존 일별 집계는 cron을 유지했고 Asset 적용은 향후 검토할 계획입니다.

앞으로 n8n, Apps Script와 별도 자동화 프로그램에 흩어진 알림을 Airflow로 모으는 방안도 살펴보고 있습니다. 공통 업무 규칙을 정비하면서 BigQuery 마트가 더 늘어날 가능성도 염두에 두고 있습니다. 아직 계획 단계이며 전환의 성과로 계산하지 않았습니다.

다음 글에서는 기존 실행 결과를 유지하기 위해 전환 경로와 검증 범위를 어떻게 정했는지 다룹니다. 전환 과정의 장애와 복구는 그다음 글에서 따로 정리합니다.

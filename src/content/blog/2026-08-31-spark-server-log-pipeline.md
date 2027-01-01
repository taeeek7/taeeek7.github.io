---
title: 'Spark와 Dataproc으로 서버 로그 분석 파이프라인 구축하기'
description: 'GCS 로그를 Spark로 정제해 BigQuery에 적재하며 스키마와 재실행, 오류 처리를 검증한다.'
pubDate: 2026-08-31
type: Log
tags: ['data', 'Spark', 'Dataproc', 'BigQuery', 'Airflow', 'data engineering']
---

안녕하세요.

Spark와 Dataproc으로 서버 로그 처리 파이프라인을 구축한 과정을 기록했습니다.

## 들어가며

Kafka를 통해 애플리케이션 로그를 GCS에 JSON.gz로 보관하고 Airflow에서 pandas/PyArrow로 Parquet을 만들어 BigQuery 외부 테이블로 조회했습니다.

운영하면서 새 필드 반영, 잘못된 로그 추적, 같은 날짜 재처리 시 중복 제어 규칙이 필요해졌습니다. 작은 파일과 외부 테이블의 조회 성능도 개선 대상이었습니다.

Spark로 로그를 정제하고 오류를 분리한 뒤 BigQuery 네이티브 테이블에 적재했습니다. 표본으로 처리 규칙을 정하고 로컬 PoC와 Dataproc 실데이터 실행을 거쳐 Airflow에 연결했습니다.

## 1. 로그 처리 구조를 다시 살펴본 계기

8월 기존 변환 태스크가 한 시간 만에 타임아웃됐습니다. 파일 4,297개 중 4,281번째를 처리하던 시점이었습니다.

스택트레이스 끝에는 GCP 인증 키 검증인 `RSA_check_key`가 나타났습니다. 앞선 파일은 같은 인증정보로 처리됐고 실행 시간은 설정된 `execution_timeout`과 일치했습니다.

파일마다 GCS 클라이언트를 새로 만들어 인증을 반복하고 있었습니다. 배치 호출부에서 만든 클라이언트를 하위 함수에 넘겨 재사용하고 불필요한 API 호출과 서비스 간 순차 의존도 정리했습니다.

파일별 처리 방식이 전체 배치 시간에 영향을 주고 있었습니다. 이후 형식 검증, 오류 보존, 재처리와 분석용 적재를 함께 설계했습니다.

Spark 도입에는 실무 데이터로 분산 batch를 경험하고 검증하려는 목적도 있었습니다. 첫 단계에서는 처리 정확성과 재실행을 확인하고 성능과 비용은 이후 비교하기로 했습니다.

## 2. Raw 수집부터 분석 테이블까지

Raw 수집은 기존 Kafka와 GCS Sink에 맡겼습니다. 원본이 남으면 변환 로직 수정 후 과거 데이터를 다시 처리하고 수집과 처리 문제를 구분할 수 있습니다.

전체 흐름은 다음과 같습니다.

```text
Server → Kafka → GCS Raw JSONL.gz
                      ↓
               Dataproc Spark batch
                 ├─ 정상 → Curated Parquet → BigQuery native table
                 └─ 변환 실패 → DLQ Parquet

Airflow: 날짜·설정 준비 → Spark 제출 → 완료 확인 → BigQuery 적재
```

Spark 코드는 `keeper-spark` 저장소의 `jobs/server_log`에 뒀습니다. Job은 파싱, 변환, 품질 검사와 Parquet 저장을 처리합니다. Airflow는 실행 날짜와 인자, 원격 작업 상태, BigQuery 적재와 알림을 관리하고 실제 데이터는 GCS, Dataproc, BigQuery 사이에서 이동합니다.

Dataproc Serverless는 batch 단위로 Spark를 실행하므로 초기 운영 부담을 줄일 수 있었습니다. executor는 2개, TTL은 30분으로 설정했습니다. 세 서비스를 한 batch에서 처리해 실행 환경의 최소 비용을 공유하며 서비스별 처리는 Python 루프에서 순차 진행합니다.

Curated Parquet은 변환과 적재 사이의 확인 지점입니다. 저장 결과를 검증하고 BigQuery 적재 실패 시 문제 단계를 구분할 수 있습니다. 최종 조회에는 BigQuery 네이티브 테이블을 사용합니다.

## 3. 표본을 확인하며 정한 스키마

처음에는 로그 안에 JSON 문자열이 중첩된 구조를 가정하고 공통 필드 외의 값을 `attributes`로 보존하는 방안을 검토했습니다.

표본의 Raw는 중첩 없는 문자열 컬럼으로 구성된 gzip JSONL이었습니다. 기존 외부 테이블처럼 컬럼을 나누고 `keeperId` 같은 필드도 반영할 수 있었습니다.

원본 키와 값을 유지하고 시간 필드에 명시적 타입을 부여하기로 했습니다.

| 항목 | 처리 규칙 |
| --- | --- |
| 일반 원본 필드 | STRING/null, 원본 이름과 값 유지 |
| 빈 문자열·없는 키 | 빈 문자열 유지, 없는 키는 NULL |
| timestamp | UTC TIMESTAMP로 변환 |
| log_date | timestamp에서 계산한 KST DATE |
| keeperId·staffId | 원본에 있으면 적재 |
| 새 문자열 키 | 정상 행의 추가 컬럼으로 반영 |
| 처리 메타데이터 | service, source_file, processed_at, run_id 추가 |

원본 필드의 의미를 보존하는 것이 중요했습니다. 빈 문자열과 없는 키는 각각 빈 문자열과 NULL로 유지합니다. 타입 불일치나 키 충돌은 실패 사유와 함께 기록해 원본을 다시 확인할 수 있도록 했습니다.

## 4. 변환 실패는 DLQ에 보존한다

JSON 파손, timestamp 누락·변환 실패, 비문자열 값, 중복 JSON 키, 메타데이터 키 충돌 등은 다음 정보와 함께 DLQ로 분리합니다.

```text
raw_payload, source_file, error_reason,
service, run_id, processed_at
```

원문과 출처, 실패 사유를 통해 실패한 입력을 추적합니다. 정상 행은 계속 처리하고 다음 식으로 결과를 대조합니다.

```text
Raw 건수 = Curated 건수 + DLQ 건수
```

`level=ERROR`인 애플리케이션 로그도 형식이 유효하면 Curated에 적재합니다. 서비스 오류를 분석할 때 ERROR 로그도 조회해야 하기 때문입니다. DLQ는 변환 규칙을 통과하기 어려운 레코드를 위한 경로입니다.

파일 자체를 읽지 못하면 Job을 실패시킵니다. 읽을 수 있는 개별 행의 형식 오류와 입력을 온전히 읽을 수 없는 상황을 구분했습니다.

## 5. 날짜 설계: 수집일과 발생일을 구분하기

날짜는 재처리와 파티션 적재의 기준입니다. GCS 폴더는 KST 수집일을, 로그 timestamp는 UTC 발생 시각을 기준으로 합니다.

입력 폴더 선택에는 `target_date`, 행의 발생일에는 `log_date`를 사용합니다. UTC `2026-09-26 15:10:00`은 KST 9월 27일이므로 해당 행의 `log_date`는 `2026-09-27`입니다.

Spark는 timestamp에서 발생일을 계산해 폴더 날짜와 다른 행 수를 집계합니다. timestamp가 없거나 변환에 실패하면 DLQ로 보내 확인할 수 있게 했습니다.

BigQuery 적재는 선택한 날짜의 파티션을 교체하므로 모든 행의 log_date가 적재 날짜와 일치해야 합니다. 불일치하면 로드가 실패합니다. 지연 도착 데이터는 해당 발생일의 기존 데이터를 포함해 재구성하는 정책이 필요합니다.

정기 실행은 매일 03:00 KST이며 Airflow 실행 구간 종료일을 기준으로 전날 폴더를 선택합니다. 실행이 지연돼도 같은 날짜를 처리할 수 있습니다. 수동 실행은 처리 날짜를 명시합니다.

## 6. 재실행 전략: 실행별 출력과 날짜별 교체

Spark 출력은 run별로 분리했습니다.

```text
curated/_runs/<run_id>/service=<service>/source_date=<date>/
dlq/_runs/<run_id>/service=<service>/source_date=<date>/
```

같은 경로가 있으면 저장을 실패시켜 기존 결과를 보호합니다. 동일 Airflow DAG run의 재시도는 같은 Dataproc Batch ID의 기존 작업에 연결하고 새 Spark 실행에는 새 DAG run을 사용합니다.

소비 단계에서는 성공한 run의 결과를 지정합니다. 동일 날짜를 여러 번 처리하면 같은 원본의 출력이 여러 경로에 존재할 수 있고 일부 서비스 처리 후 Job이 실패하면 중간 출력도 남을 수 있습니다. batch 성공 상태와 출력 경로를 함께 확인해야 합니다.

BigQuery는 `log_date` 일별 파티션과 `service` 클러스터링을 사용합니다. 적재 시 선택한 날짜 파티션을 `WRITE_TRUNCATE`로 교체합니다.

초기에는 서비스 × 로그 일자 단위의 교체를 생각했지만 최종 구현은 전체 서비스 결과로 날짜 파티션 하나를 교체합니다. batch 서비스의 결과만으로 교체하면 keeper와 indicator 데이터도 사라질 수 있어 실행 조건을 설정했습니다.

전체 서비스를 선택한 실행에서만 BigQuery 적재를 허용하고 일부 서비스 선택은 변환 검증용으로 사용합니다. 중복 방지와 별개로 재실행 시 교체할 범위도 정해야 했습니다.

## 7. 로컬 PoC와 GCS 커넥터 호환성 확인

로컬 PoC는 Python 3.11, Java 17, PySpark 3.5.3의 `local[2]`에서 시작했습니다. 9월 17일 batch 표본 세 파일에서 입력 39건, 정상 39건, DLQ 0건을 확인하고 Parquet 재조회 건수를 대조했습니다.

실패 경로는 JSON 파손, KST 날짜 경계, 타입 불일치, 빈 문자열과 NULL, 새 키, 전체 DLQ, 반복 실행을 포함한 합성 테스트 12개로 검증했습니다. 반복 실행의 내용 비교에서는 `run_id`와 `processed_at`을 제외했습니다.

GCS 직접 읽기 검증에서는 클래스 로드와 인증 토큰 발급에 성공했지만 `count()` 실행 시 `Options$OpenFileOptions` 클래스 누락 오류가 발생했습니다.

로컬 PySpark의 Hadoop은 3.3.4였고 GCS 커넥터 3.1.18은 Hadoop 3.3.6 대상이었습니다. 로컬 커넥터를 Hadoop 3용 2.2.33으로 교체하고 인증 설정을 수정했습니다.

교체 후 같은 GCS 파일에서 `count()` 31건과 첫 세 행 읽기를 확인했습니다. Dataproc은 런타임에 포함된 커넥터를 사용합니다.

클래스 로드와 인증뿐 아니라 실제 읽기 action까지 확인해야 했습니다.

## 8. Dataproc 실데이터 실행과 Airflow 연동 검증

Dataproc Runtime 2.3에서 9월 27일 batch 로그를 처리했습니다.

| 항목 | 결과 |
| --- | --- |
| 입력 파일 | 4,263개 |
| Raw | 215,063건 |
| Curated | 215,063건 |
| DLQ | 0건 |
| 수집일·발생일 불일치 | 0건 |
| 저장 후 검증 | Parquet 재조회 건수 일치 |

저장 전 정상·DLQ 분류 건수를 대조하고 저장 후 Parquet을 다시 읽었습니다. 실데이터는 정상 경로와 완전성, 합성 테스트는 오류 처리의 근거로 사용했습니다.

Airflow 연동의 단위 테스트 40개와 실제 Airflow/Provider 기반 mock 테스트 16개가 통과했습니다. 날짜 경계, 재시도 ID, batch 상태, 적재 조건과 알림을 확인했습니다.

로컬 Airflow에서 실제 Dataproc 변환, BigQuery 적재와 Slack 알림을 연결했습니다. 9월 29일 서비스별 결과는 다음과 같습니다.

| 서비스 | Curated | DLQ |
| --- | --- | --- |
| batch | 162,300행 | 0행 |
| keeper | 1,758행 | 0행 |
| indicator | 756행 | 0행 |

Spark 저장 검증과 BigQuery Load Job 완료를 확인했습니다. 최종 테이블의 별도 COUNT 대조와 테스트 서버 정기 실행은 추가 확인 항목으로 남았습니다.

## 9. 다음 단계: 처리량과 조회 성능 측정

첫 구현은 서비스별 정상·DLQ 결과를 각각 `coalesce(1)`로 저장합니다. 초기 출력 관리는 단순하지만 데이터가 늘면 쓰기 병렬성이 제한될 수 있어 처리량에 맞춰 파티션 수와 파일 크기를 조정해야 합니다.

다음에는 셔플과 스큐, executor 메모리와 spill, AQE의 영향을 비교하고 외부·네이티브 테이블의 대표 쿼리 실행 시간과 스캔량을 측정할 계획입니다. 이번 행 수와 테스트 결과는 처리 정확성의 근거이며 성능과 비용 개선 폭은 이후 비교로 평가합니다.

Raw와 변환 실패를 보존하고 실행별 결과와 날짜별 재적재를 추적할 수 있게 됐습니다. 실제 로그를 다루며 엔진 연결 외에도 빈 값의 의미, 날짜 경계, 실패 후 재실행 범위를 정해야 했습니다.

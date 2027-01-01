---
title: 'RUNNING인데 죽어 있었다 — Kafka 커넥터 장애와 조용한 데이터 유실'
description: 'BigQuery sink 커넥터가 일시적 503 하나에 죽었고, 살리는 과정에서 수만 건이 조용히 사라졌다. "커넥터 RUNNING"이라는 초록불을 믿으면 안 되는 이유, 그리고 "멈춘 시간"이 아니라 "offset"이 유실을 결정한다는 걸 몸으로 배운 기록.'
pubDate: 2026-07-14
type: Log
tags: ['data', 'Kafka', 'kafka-connect', 'CDC', 'BigQuery', 'data engineering', '장애대응']
---

안녕하세요.

실행 중으로 표시되던 Kafka 커넥터의 데이터 유실을 조사한 과정을 기록했습니다.

[Kafka CDC로 운영 DB를 BigQuery에 실시간 복제](/blog/2025-09-10-kafka-cdc/)하는 파이프라인은 몇 달 동안 잘 작동했습니다. 어느 날 아침 Slack 채널에 장애 알림이 15분 간격으로 쌓였습니다.

```
🚨 [prod] bq-sink 커넥터 이상
• task 0 state=FAILED — Exiting WorkerSinkTask due to unrecoverable exception.

🚨 [prod] MERGE 적재 정체
• 마지막 적재 365분 전 (임계 30분)
```

커넥터를 재시작한 뒤에도 적재는 멈춰 있었습니다. 워커를 다시 띄우자 적재가 재개됐지만 장애 구간의 데이터가 빠져 있었습니다.

## 두 개의 알림은 사실 한 사건이었다

처음에는 task 중단과 BigQuery 적재 정체라는 두 알림이 별개로 보였습니다. 실제로는 sink가 멈춰 Kafka 토픽을 소비하지 못하고, BigQuery MERGE도 실행되지 않아 같은 장애에서 적재 정체 알림이 발생했습니다.

task 상태만 감시하면 커넥터가 RUNNING인데 실제 작업을 하지 않는 경우를 놓칩니다. BigQuery의 마지막 적재 시각을 따로 감시하는 backstop이 이날 이 상황을 알려줬습니다. 이것이 없었다면 유실을 훨씬 늦게 알았을 것입니다.

## 재시도 없이 중단된 task

Connect REST의 `/status`에서 다음 trace를 확인했습니다.

```
Caused by: The service is currently unavailable.  (503, backendError)
POST .../datasets/<replica>/tables/<table>_tmp.../insertAll
Caused by: Exceeded configured 0 attempts for write request
```

BigQuery의 `insertAll`이 일시적인 서비스 오류인 503을 반환했습니다. 503은 재시도로 성공할 수 있지만 trace에는 `Exceeded configured 0 attempts`가 있었습니다. 재시도 횟수가 0이고 에러 허용도 꺼져 있어(`errors.tolerance=none`) 예외가 task를 중단시켰습니다.

일시 오류를 재시도하지 않아 task가 중단된 것입니다.

> 여담: 나는 처음에 이걸 스키마 문제로 의심했다. 며칠 전에 소스 쪽 decimal 처리 방식을 바꿨거든. 그럴싸한 가설이었지만 trace에는 스키마 얘기가 한 줄도 없었다. 그럴싸함에 속아 엉뚱한 데를 파지 않으려면, 추측 말고 trace 원문부터 봐야 한다. 이날 이걸 두 번 되새겼다.

REST로 task를 restart하자 상태는 `RUNNING`으로 바뀌었습니다. 하지만 `RUNNING` 상태가 적재의 재개를 뜻하지는 않았습니다.


## RUNNING인데 아무것도 안 하고 있었다

그러나 restart 이후에도 BigQuery에 데이터가 들어오지 않아 로그를 다시 확인했습니다.

```
Ignoring invalid task provided offset <topic>-0/... -- partition not assigned
```

해당 로그가 반복된 뒤 멈췄습니다. 상태 API는 `RUNNING`을 반환했지만 Kafka poll, BigQuery put, offset 커밋이 진행되지 않는 좀비 상태였습니다. 스레드는 어딘가에서 멈춰 있었습니다.

consumer group을 확인하니 모든 파티션의 커밋된 offset이 `-`로 표시됐습니다. 이 컨슈머는 offset을 한 번도 커밋하지 못했습니다.

`RUNNING` 상태만으로 적재가 진행되는지 알 수 없었습니다. 로그의 적재 시도와 BigQuery MERGE job도 확인해야 했습니다.

멈춘 스레드는 REST restart로 복구되지 않아 워커 파드를 `rollout restart`했습니다. 로그와 BigQuery 적재가 다시 흐르기 시작해 복구가 끝난 줄 알았습니다.

## 그런데 15,000건이 사라져 있었다

복구 뒤 정합성 체크 DAG을 dry-run으로 실행해 소스 DB와 BigQuery replica를 비교했습니다. 가장 큰 테이블 하나에서 수천 건이 어긋났고 전체로는 십수 개 테이블에서 만 건대 차이가 났습니다.

처음에는 MERGE가 10분 주기라 그 사이 쌓인 최신 행이라고 생각했지만 데이터를 보니 단순 지연이 아니었습니다.

- 어긋난 행은 모두 sink가 처음 중단된 장애 시작 시각 *이후*에 변경됐습니다.
- 복구 12시간 뒤에도 대부분 replica에 없었습니다.

정상 지연이라면 따라잡혔어야 했습니다. 파이프라인이 장애 구간의 변경을 건너뛴 유실이었습니다.

## 재기동 후 어디서부터 읽었나

재기동 직후 로그에서 읽기 시작한 위치를 확인했습니다.

```
Found no committed offset for partition <topic-prefix>.*
```

커밋된 offset이 없었습니다. 좀비 상태에서 커밋이 계속 거부되다 소멸한 것입니다. 이 경우 컨슈머는 `auto.offset.reset`으로 시작 위치를 정하며 당시 설정은 `latest`였습니다. 파티션 끝부터 읽으면서 장애 동안 10시간 쌓인 메시지를 건너뛰었습니다.

처음에는 커넥터가 오래 멈춰 데이터가 사라졌다고 생각했습니다. 하지만 Kafka는 retention 기간 동안 메시지를 보관합니다. 1시간이든 10시간이든 중단 시간만이 아니라 재시작 시 읽는 offset이 유실을 결정했습니다.

| 재기동 시점의 상태 | 어디서부터 읽나 | 멈춘 구간 |
|---|---|---|
| 커밋된 offset이 있음 | 마지막 커밋 지점부터 | 유실 없음 |
| offset 없음 + `latest` | 파티션 맨 끝부터 | **전부 스킵** |
| offset 없음 + `earliest` | 파티션 맨 처음부터 | 유실 없음 |

이번에는 offset이 없어 `latest`로 시작하는 두 번째 경우였습니다.

## 그래서 뭘 고쳤나

먼저 BigQuery 일시 오류에 30초 간격으로 5회 재시도하도록 설정했습니다. 일시 오류를 넘기면 task 중단, offset 소멸과 메시지 스킵으로 이어지는 상황을 피할 수 있습니다.

자동 재기동은 복구 속도를 줄여도 offset이 이미 사라졌다면 `latest`로 시작해 유실을 막지 못합니다. 복구 속도와 offset 안전성을 따로 봐야 했습니다.

`latest`를 `earliest`로 바꾸는 대안에는 이력이 있었습니다. 이전에 `earliest` 설정에서 소비자 그룹이 소멸한 뒤 27개 토픽의 100만+ 건 백로그를 한꺼번에 읽다가 힙 OOM과 크래시루프가 발생했습니다. 그래서 과거 데이터는 별도 백필, CDC는 현재 시점부터 처리하도록 `latest`를 선택했습니다. OOM을 피하는 대신 갭을 감수하고 정합성 백필로 메우는 방식이며 이번 교정도 그 백필이었습니다.

조치는 다음과 같습니다.

- 재시도로 대부분의 일시 장애를 넘겨 task 중단과 유실 가능성을 줄입니다.
- 재시도가 못 버티는 장기·영구 장애로 offset이 사라지는 극단적 경우에는 `latest` 설계를 유지하면서 정합성 백필을 최종 안전망으로 둡니다.
- RUNNING 상태만 믿지 않고 실제 적재 활동을 확인하는 backstop을 유지합니다.

## 남은 것

상태 API만 봤다면 복구된 줄 알았을 것입니다. 실제 적재 시각을 감시하고 복구 후 소스와 replica를 대조해야 합니다. latest를 유지하는 만큼 offset이 사라져 빠진 구간은 정합성 백필로 메웁니다.

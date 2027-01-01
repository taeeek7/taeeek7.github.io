---
title: '안 죽는 잡일 API 만들기 (presigned URL & 세탁 수량)'
description: '사진용 presigned URL과 세탁 수량 입력 API를 만들며 부분 실패와 입력 검증을 처리한다.'
pubDate: 2025-09-01
type: Log
tags: ['Backend', 'NCloud', 'FastAPI', 'Architecture']
---

안녕하세요.

presigned URL과 세탁 수량을 다루는 API를 안정적으로 운영하기 위해 고민한 내용을 정리했습니다.

서버 부트스트랩과 LLM 배정에 이어 운영 API 두 가지를 정리합니다. 청소·세탁 사진의 업로드와 다운로드 URL을 발급하는 API와 세탁 린넨 수량을 입력하는 API입니다.

## presigned URL: 서버를 트래픽에서 빼낸다

현장 키퍼는 청소 전후 사진을, CS팀은 세탁 클레임 사진을 올립니다. 서버가 중계하면 수백 장을 별도 가공하지 않아도 업로드 트래픽을 모두 받아야 합니다.

서버는 만료 시간이 있는 presigned URL만 발급하고 업로드·다운로드는 클라이언트와 스토리지가 직접 처리하도록 했습니다. 서버가 파일을 중계하지 않고 URL 만료 시간으로 사용 기간을 제한합니다.

## S3 호환이라 boto3를 그대로 썼다

NCloud Object Storage가 S3 호환 API를 제공하므로 AWS용 `boto3`를 사용하고 엔드포인트만 NCloud로 지정했습니다.

```python
import boto3

client = boto3.client(
    "s3",
    endpoint_url="https://kr.object.ncloudstorage.com",  # 여기만 NCloud로
    region_name="kr-standard",
    aws_access_key_id=ACCESS_KEY,
    aws_secret_access_key=SECRET_KEY,
)

url = client.generate_presigned_url(
    "get_object",
    Params={"Bucket": bucket, "Key": key},
    ExpiresIn=expires,
)
```

S3 호환 API 덕분에 새 SDK를 배우거나 서명을 직접 구현하지 않아도 됐습니다. 조회용은 `get_object`, 업로드용은 `put_object`로 발급하고 공개 가능한 이미지에는 `ACL: public-read`를 붙여 공개 URL을 만들었습니다.

## 하나 실패해도 배치가 안 죽게

여러 이미지 URL을 한꺼번에 요청할 때 부분 실패를 고려했습니다. 한 키 때문에 전체 요청이 500으로 끝나면 나머지 URL도 받지 못하므로 건별로 처리하기로 했습니다.

```python
results = []
for key in keys:
    try:
        results.append({"key": key, "presigned_url": make_url(key), "error": None})
    except Exception as e:
        results.append({"key": key, "presigned_url": None, "error": str(e)})
```

각 키를 try/except로 처리해 성공하면 URL을, 실패하면 오류 사유를 반환했습니다. 잘못된 키가 있어도 나머지 URL을 받을 수 있습니다.

## 세탁 수량: 넣기 전에 검증하고, 두 번 눌러도 안 불어나게

세탁 명세서 입력 API는 업체와 지점별 린넨 수량을 대량으로 입력합니다. 이 API에서도 두 가지에 집중했습니다.

입력 전에 세탁 업체 코드, 지점 코드, 린넨 품목 ID를 참조 테이블과 대조했습니다. 잘못된 값이 들어가 세탁비 정산이 꼬이지 않도록 하기 위해서입니다.

같은 날 같은 품목이 다시 들어오면 기존 행의 수량을 덮어씁니다.

```sql
INSERT INTO ... VALUES (...)
ON DUPLICATE KEY UPDATE quantity = VALUES(quantity), update_id = ...
```

`ON DUPLICATE KEY UPDATE`로 upsert해 같은 요청을 반복해도 데이터가 늘어나지 않도록 했습니다. 재시도에 대비한 멱등성(idempotency)입니다. 앞 글의 배정 쿼리와 달리 이 DAO는 처음부터 `%s` 파라미터 바인딩으로 입력값을 처리했습니다.

## 남는 이야기

사진 URL 발급에서는 한 건의 실패가 다른 건에 영향을 주지 않도록 했습니다. 세탁 수량 입력에서는 잘못된 참조값과 중복 요청을 처리했습니다.

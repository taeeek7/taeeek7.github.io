---
title: '우당탕탕 Airflow 도입 과정'
description: 'docker-compose로 Airflow를 처음 띄워본 도입기. (2년 뒤 DAG 117개가 됐다.)'
pubDate: 2024-10-07
type: Log
tags: ['data', 'Airflow', 'Docker']
---

안녕하세요.

Airflow를 도입하며 docker-compose로 설치한 과정을 정리했습니다.

### Airflow란?
Airflow는 초기 에어비엔비(Airfbnb) 엔지니어링 팀에서 개발한 워크플로우 오픈 소스 플랫폼입니다.<br/>
정해진 스케줄에 작업을 실행하고 실행 상태를 확인할 수 있는 웹 화면을 제공합니다. 데이터 워크플로우 관리나 ETL 자동화에 많이 사용합니다.
<br/>
<br/>

### 도입 과정
Airflow를 운영하는 방법 중 공식 문서의 간단한 방법부터 따라가기로 했습니다. docker-compose로 웹서버를 띄우는 방식입니다. Docker가 처음이라 생소했지만 공식 문서를 보며 설치했습니다.

## Airflow 설치
docker-compose로 Airflow를 실행하기 위한 설치 명령입니다.

```
//airflow docker-compose 생성
curl -LfO 'https://airflow.apache.org/docs/apache-airflow/2.9.3/docker-compose.yaml'

//디렉토리 생성 및 airflow UID 확인
mkdir -p ./dags ./logs ./plugins ./config
echo -e "AIRFLOW_UID=$(id -u)" > .env

//docker-compose 실행 
docker compose up airflow-init
docker compose up
```

<br/>

## 빌드 이미지 확인

docker compose up을 실행한 뒤 컨테이너의 실행 상태를 확인합니다.

```
docker ps 
```

실행되는 컨테이너는 다음과 같습니다.

- airflow-scheduler
- airflow-webserver
- airflow-worker
- airflow-trigger
- postgres
- redis

<br/>

localhost:8080 을 접속하면 airflow admin 로그인 화면을 볼 수 있습니다. <br/>
기본적으로 username과 패스워드는 airflow입니다.

<br/>
여기까지 Airflow 기본 설정을 마쳤습니다. 이후 필요한 작업을 DAG로 작성할 수 있습니다.


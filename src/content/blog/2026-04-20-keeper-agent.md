---
title: '사내 지식 MCP 서버 구축기 (RAG 걷어낸 사연)'
description: '사내 지식 MCP 서버에서 문서 검색 방식을 바꾸고 코드와 문서를 동기화한 과정을 기록한다.'
pubDate: 2026-04-20
type: Log
tags: ['AI', 'RAG', 'MCP', 'LLM', 'Architecture']
---

사내 정책 문서와 API 스펙, DB 스키마가 흩어져 있어 필요한 내용을 찾고 최신 여부를 확인하는 데 시간이 들었다. 문서를 한 저장소에 모으고 AI가 조회할 수 있는 지식 서버(`Keeper Agent`)를 만들었다.

FastAPI 기반 Python MCP 서버로 구현했다. 처음에는 RAG를 사용했지만 일주일 뒤 구조를 바꿨다.

## 처음에는 RAG로 검색했다

처음에는 문서를 청크로 나누고 임베딩해 벡터 DB에서 유사도를 검색한 뒤 LLM에 전달하는 RAG(Retrieval-Augmented Generation)를 사용했다. Qdrant와 TEI(multilingual-e5-base)를 Docker로 실행하고 Confluence 문서를 연동했다.

테스트하면서 이 검색 구조가 데이터에 맞는지 다시 검토했다.

## RAG 대신 파일을 통째로 넘기기

API 스펙(Swagger)과 DB 스키마를 테스트했을 때 파일 전체를 LLM에 전달하는 편이 벡터 검색보다 정확하고 빨랐다.

청킹과 임베딩, Qdrant 검색 레이어를 제거했다. MCP 도구(`search_policy`, `search_api_spec`, `search_schema` 등)가 `knowledge/`의 원본 파일을 읽어 반환하면 LLM이 필요한 내용을 찾아 요약하도록 바꿨다.

테스트에서는 잘못된 문서를 검색해 발생하던 환각이 사라지고 응답도 빨라졌다. 문서 크기가 작고 구조화된 경우 원본 전체를 전달하는 방식이 더 적합할 수 있다. 기존 RAG 코드는 문서량 증가에 대비해 주석으로 남겼다.

## 도구(Tool) 설명으로 라우팅 대체하기

RAG 라우터를 제거한 뒤 LLM이 읽을 파일을 선택할 방법이 필요했다.
MCP 도구의 `description`에 조회할 수 있는 문서 목록을 명시했다.

LLM이 설명을 보고 필요한 도구를 판단해 호출하고 필요하면 여러 도구를 병렬 호출해 정보를 조합하도록 했다.
예를 들어 `search_server_enums`를 인자 없이 호출해 전체 enum 목록 요약을 보고, 상세 내용이 필요하면 `KeeperLevel` 같은 이름을 인자로 전달하는 2단계 구조로 컨텍스트 낭비를 줄였다.

## 접속 방식 변경 (진입 장벽 낮추기)

처음에는 stdio로 실행했지만 팀원이 사용하려면 각자 Python과 uv를 설치해야 했다. 개발자가 아닌 동료에게 설치부터 요청하기는 어려웠다.

FastAPI로 HTTP 서버를 실행하고 Claude Desktop이나 Claude Code의 `.mcp.json`에 `mcp-remote`와 Bearer 토큰을 설정해 연결하도록 바꿨다.
팀원이 로컬 개발 환경 없이 사용할 수 있도록 하는 데 우선순위를 뒀다.

## 문서와 실제 코드 동기화

문서를 모은 뒤에는 문서의 정책과 상태값이 실제 서버 코드와 다른 경우도 발견했다.

서버 코드(Kotlin)의 `@Entity` KDoc 주석과 `enum class` 값을 파싱해 지식 저장소에 동기화하는 파이프라인을 추가했다.
서버 저장소에서 PR이 머지될 때 GitHub Actions(`sync-keeper-agent.yml`)가 `entities.json`과 `enums.json`을 갱신하는 PR을 만든다.

에이전트는 질문을 받으면 다음 순서로 확인한다.
1. `search_policy` 도구로 정책 텍스트 확인
2. 정책서에 적힌 `KeeperLevel.LV3` 같은 값을 `search_server_enums` 로 실제 코드 값과 대조 검증
3. `search_entity_prefix` 도구로 데이터 관계 파악 후 최종 답변

문서의 상태값과 관계를 실제 코드와 대조할 수 있게 됐다.

## 마무리

AI가 실제 코드를 근거로 잘못 알고 있던 정책을 "주장이 틀렸습니다"라고 정정할 때 보람을 느꼈다. 이번처럼 문서가 작고 구조가 정해진 경우에는 원본을 그대로 전달하는 방식이 더 잘 맞았다.
앞으로 배포 시점에 정책 문서를 자동으로 정리하는 기능도 검토할 계획이다.

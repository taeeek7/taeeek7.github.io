---
title: '슬랙봇 기본 세팅 가이드'
description: '슬랙 앱 생성부터 토큰과 권한 설정까지 메시지 발송과 이벤트 수신에 필요한 과정을 정리한다.'
pubDate: 2024-06-11
type: Article
tags: ['Slack', '슬랙봇']
---

슬랙봇으로 메시지를 보내고 이벤트를 받으려면 앱 생성과 권한 설정이 필요하다. Slack API 페이지에서 앱을 만들고 두 기능에 필요한 설정을 정리했다.

먼저 아래 페이지 오른쪽 상단의 your apps로 들어간다. <br/>
https://api.slack.com/



## 1. 앱 생성하기

- Create New App 선택
- create an app > from scratch 선택

<center><img src="https://github.com/taeeek7/taeeek7.github.io/assets/141909748/9e32488f-be83-4a48-8aa8-c09666829109" width= "600" height= "500"/></center>

## 2. app name 설정
- 마음에 드는 이름으로 앱 이름 설정
- app name을 한글로 설정했을 경우
        
        App Home에서 display name과 default name을 설정해줘야 함 (영어로만 가능한듯)


## 3. 권한 설정
- OAuth & Permissions에서 기본 권한으로 `chat:write.public` `chat:write` `channels:history` 3가지를 설정한다.

<center><img src="https://github.com/taeeek7/taeeek7.github.io/assets/141909748/7b94d9f4-ddd7-4048-80a9-16e91f0e1d77" width= "650" height= "500"/></center>


## 4. install to workspace
- 워크스페이스에 슬랙 앱을 설치한다.

<br/>
<br/>

여기까지 설정하면 봇으로 메시지를 보내거나 기존 메시지를 읽을 수 있다. 특정 이벤트를 받아 처리하려면 아래 설정도 필요하다.
<br/>
<br/>

## 반응형 슬랙봇이 필요하다면?

1. Basic Information > App-Level Tokens > Generate Token and Scopes 클릭
2. 토큰 이름 작성 후 기본 옵션 설정
    - `connections:write`
    <center><img src="https://github.com/taeeek7/taeeek7.github.io/assets/141909748/4822fe06-4c28-489f-b0b0-1ed11347fcde" width= "450" height= "450"/></center>
3. Socket Mode > Enable Socket Mode 체크 설정
4. Event Subscriptions > Enable Events 체크 설정
    - `message.channels` 권한 부여
    <center><img src="https://github.com/taeeek7/taeeek7.github.io/assets/141909748/188fef84-f8aa-4c26-a140-38dc3ea21007" width= "600" height= "300"/></center>


<br/>
<br/>
<br/>
<br/>

여기까지 메시지 발송과 이벤트 수신을 위한 기본 설정을 마쳤다.
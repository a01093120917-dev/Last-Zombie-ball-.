# Last Zombie Ball — Render 배포용

이 프로젝트는 Node.js HTTP 서버와 WebSocket을 사용하는 게임입니다.
정적 사이트가 아닌 Render의 Web Service로 배포해야 합니다.

Render 설정은 render.yaml에 들어 있습니다.
- Build command: npm install
- Start command: npm start
- Plan: Free

무료 인스턴스는 15분간 요청이 없으면 잠들며, 다시 접속할 때 약 1분 정도 시작 시간이 걸릴 수 있습니다.
무료 서비스의 로컬 파일 변경사항은 재시작/배포/절전 시 유지되지 않을 수 있습니다.

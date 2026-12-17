#!/usr/bin/env python3
"""식약처 공공데이터 API 2종을 받아 data/mfds_raw.json 에 저장하고, 줄인 data/mfds.js 를 만듭니다.

  - 화장품 원료성분정보   (data.go.kr 15111774)
  - 화장품 사용제한 원료정보 (data.go.kr 15111772)

키 넣는 법 (셋 중 하나, 키는 파일이나 채팅에 남기지 않는 것을 권장):
  1) 실행하면 키를 물어봅니다. 붙여넣어도 화면에 보이지 않습니다.  (가장 간단)
  2) 환경변수:  MFDS_API_KEY=발급받은키 python3 tools/fetch_mfds.py
  3) 저장소 폴더에 .env 파일을 만들고  MFDS_API_KEY=발급받은키  (.gitignore 에 들어 있어 GitHub 에 올라가지 않음)

공공데이터포털 마이페이지의 '일반 인증키(Decoding)' 를 쓰세요. Encoding 키를 넣어도 자동으로 풀어 씁니다.
파이썬 기본 기능만 씁니다 (추가 설치 없음).
"""
import getpass
import json
import ssl
import subprocess
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "mfds_raw.json"

APIS = {
    "ingredients": "https://apis.data.go.kr/1471000/CsmtcsIngdCpntInfoService01/getCsmtcsIngdCpntInfoService01",
    "restricted": "https://apis.data.go.kr/1471000/CsmtcsUseRstrcInfoService/getCsmtcsUseRstrcInfoService",
}
ROWS = 100


def ssl_context() -> ssl.SSLContext:
    """macOS 의 python.org 파이썬은 시스템 키체인의 인증서를 쓰지 않습니다.
    학교·회사 네트워크처럼 보안 장비가 자체 인증서를 쓰는 곳에서는 인증서 오류가 나므로,
    macOS 키체인(시스템·로그인)에 있는 인증서를 함께 믿도록 합니다. 검증 자체는 끄지 않습니다."""
    ctx = ssl.create_default_context()
    if sys.platform == "darwin":
        pem = ""
        for args in (["security", "find-certificate", "-a", "-p"],
                     ["security", "find-certificate", "-a", "-p", "/Library/Keychains/System.keychain"],
                     ["security", "find-certificate", "-a", "-p", "/System/Library/Keychains/SystemRootCertificates.keychain"]):
            try:
                pem += subprocess.run(args, capture_output=True, text=True, timeout=30).stdout
            except Exception:
                pass
        added = 0
        for block in pem.split("-----END CERTIFICATE-----"):
            if "-----BEGIN CERTIFICATE-----" not in block:
                continue
            try:
                ctx.load_verify_locations(cadata=block.strip() + "\n-----END CERTIFICATE-----\n")
                added += 1
            except ssl.SSLError:
                pass
        print(f"(macOS 키체인 인증서 {added}개 사용)")
    return ctx


CTX = None


def get_key() -> str:
    key = os.environ.get("MFDS_API_KEY", "").strip()
    env = ROOT / ".env"
    if not key and env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("MFDS_API_KEY="):
                key = line.split("=", 1)[1].strip().strip('"').strip("'")
    if not key:
        key = getpass.getpass("공공데이터포털 인증키(Decoding)를 붙여넣고 Enter (화면에 표시되지 않음): ").strip()
    if "%" in key:  # Encoding 키를 넣은 경우
        key = urllib.parse.unquote(key)
    if not key:
        sys.exit("키가 없습니다.")
    return key


def call(url: str, key: str, page: int) -> dict:
    q = urllib.parse.urlencode({"serviceKey": key, "pageNo": page, "numOfRows": ROWS, "type": "json"})
    req = urllib.request.Request(f"{url}?{q}", headers={"User-Agent": "ingredient-analyzer/0.1"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30, context=CTX) as r:
                body = r.read().decode("utf-8", errors="replace")
            break
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt == 2:
                if "CERTIFICATE_VERIFY_FAILED" in str(e):
                    sys.exit("인증서 확인에 실패했습니다. 학교·회사 네트워크의 보안 장비 때문일 수 있어요. "
                             "다른 네트워크(예: 휴대폰 핫스팟)에서 다시 실행해 보세요.")
                raise
            print(f"  재시도 ({e})")
            time.sleep(2)
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        # 키 오류 등은 XML 로 옵니다
        msg = body[:400]
        hint = ""
        if "SERVICE_KEY_IS_NOT_REGISTERED" in body or "SERVICE KEY" in body.upper():
            hint = "\n→ 키가 아직 활성화되지 않았거나(발급 후 1~2시간 걸릴 수 있음) 잘못된 키입니다."
        elif "LIMITED_NUMBER_OF_SERVICE_REQUESTS" in body:
            hint = "\n→ 오늘 호출 한도를 넘었습니다. 내일 다시 실행하세요."
        sys.exit(f"API 응답을 읽을 수 없습니다:\n{msg}{hint}")


def unwrap(d: dict):
    """응답 모양이 {header, body} 또는 {response:{header, body}} 둘 다 가능해서 모두 처리."""
    if "response" in d:
        d = d["response"]
    header, body = d.get("header", {}), d.get("body", {})
    code = str(header.get("resultCode", "00"))
    if code not in ("00", "0", "000"):
        sys.exit(f"API 오류 {code}: {header.get('resultMsg')}")
    items = body.get("items") or []
    if isinstance(items, dict):
        items = items.get("item") or []
    if isinstance(items, dict):
        items = [items]
    # 일부 API 는 [{"item": {...}}] 모양
    items = [it.get("item", it) if isinstance(it, dict) and set(it) == {"item"} else it for it in items]
    return items, int(body.get("totalCount") or 0)


def fetch_all(name: str, url: str, key: str) -> list:
    items, total = unwrap(call(url, key, 1))
    print(f"[{name}] 전체 {total}건")
    page = 1
    while len(items) < total:
        page += 1
        more, _ = unwrap(call(url, key, page))
        if not more:
            break
        items.extend(more)
        print(f"  {len(items)}/{total}", end="\r")
        time.sleep(0.15)
    print(f"  {len(items)}건 받음          ")
    if items:
        print(f"  항목 이름: {', '.join(items[0].keys())}")
    return items


def main():
    global CTX
    key = get_key()
    CTX = ssl_context()
    data = {"fetchedAt": date.today().isoformat()}
    for name, url in APIS.items():
        data[name] = fetch_all(name, url, key)
    RAW.parent.mkdir(parents=True, exist_ok=True)
    RAW.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print(f"원본 저장: {RAW}")
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import build_db
    build_db.write(build_db.build(data))
    print("이제 index.html 을 새로고침하면 식약처 데이터가 함께 쓰입니다.")

if __name__ == "__main__":
    main()

"""식약처 원본 응답(data/mfds_raw.json)을 분석기가 쓰기 좋은 작은 파일(data/mfds.js)로 줄입니다.

- 원료성분정보: [표준명, 영문명, CAS, 기원 및 정의, 이명]
- 사용제한 원료: 한국·EU 는 제한 내용 전체, 그 밖의 나라는 '금지/한도' 구분만 남김
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data" / "mfds_raw.json"
OUT = ROOT / "data" / "mfds.js"
FULL = {"한국", "EU", "유럽"}


def clean(v):
    if v is None:
        return ""
    return " ".join(str(v).replace("\r", "").replace("\t", " ").split(" ")).strip()


def build(raw: dict) -> dict:
    ingr = []
    for it in raw.get("ingredients", []):
        name = clean(it.get("INGR_KOR_NAME"))
        if not name:
            continue
        ingr.append([name, clean(it.get("INGR_ENG_NAME")), clean(it.get("CAS_NO")),
                     clean(it.get("ORIGIN_MAJOR_KOR_NAME")), clean(it.get("INGR_SYNONYM"))])
    restrict = {}
    for it in raw.get("restricted", []):
        name = clean(it.get("INGR_STD_NAME"))
        if not name:
            continue
        r = restrict.setdefault(name, {"en": clean(it.get("INGR_ENG_NAME")), "cas": clean(it.get("CAS_NO")),
                                       "syn": clean(it.get("INGR_SYNONYM")), "kr": [], "eu": [], "other": {}})
        country = clean(it.get("COUNTRY_NAME"))
        row = [clean(it.get("REGULATE_TYPE")), clean(it.get("NOTICE_INGR_NAME")),
               clean(it.get("LIMIT_COND")), clean(it.get("PROVIS_ATRCL"))]
        if country == "한국":
            r["kr"].append(row)
        elif country in FULL:
            r["eu"].append(row)
        else:
            r["other"][country] = row[0]
    return {"fetchedAt": raw.get("fetchedAt", ""), "ingr": ingr, "restrict": restrict}


def write(db: dict):
    OUT.write_text("// tools/build_db.py 가 만든 파일 (식약처 공공데이터를 줄인 것)\nwindow.MFDS = "
                   + json.dumps(db, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    print(f"저장: {OUT}  ({OUT.stat().st_size / 1e6:.1f} MB, 원료 {len(db['ingr'])}건, 사용제한 {len(db['restrict'])}종)")


if __name__ == "__main__":
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else RAW
    write(build(json.loads(src.read_text(encoding="utf-8"))))

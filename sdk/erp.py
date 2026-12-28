"""Read the authorized form. Use --submit FILE to explicitly submit an ERP order."""
import argparse
import json
import os
from pathlib import Path
from qinghe import QingheClient


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--submit", type=Path)
    args = parser.parse_args()
    client = QingheClient(os.environ["QH_BASE_URL"], os.environ["QH_TOKEN"])
    identity = client.me()
    ids = identity.get("appIds") or []
    if len(ids) != 1 or "records:create" not in identity["scopes"]:
        raise ValueError("需要单应用建单密钥")
    definitions = client.list("apps")["data"]
    if len(definitions) != 1 or definitions[0]["id"] != ids[0]:
        raise ValueError("请核对应用授权")
    form = definitions[0]
    if not args.submit:
        print(json.dumps(dict(app=form["id"], appVersion=form["version"],
                              fields=form["extra"], rules=form.get("fieldRules")),
                         ensure_ascii=False))
        return
    order = json.loads(args.submit.read_text(encoding="utf-8-sig"))
    if order["row"]["app"] != form["id"]:
        raise ValueError("请核对目标应用")
    result = client.create_record(order["row"], order["key"])
    record_id = result["data"]["id"]
    latest = client.list("records", app=form["id"], recordId=record_id)["data"]
    if not latest:
        raise ValueError("已收到建单回执，当前无法读取原单，请核对权限")
    print(json.dumps(dict(id=record_id, replayed=result["replayed"],
                          status=latest[0]["status"], version=latest[0]["version"]),
                     ensure_ascii=False))


if __name__ == "__main__":
    main()

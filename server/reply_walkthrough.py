"""Record the development agent's response to one personal walkthrough note."""

import argparse
import uuid

from config import DATA, CaseError
from storage import Store, encode
from walkthrough import append_reply


def main():
    parser = argparse.ArgumentParser(description="给已核对的走查意见写处理说明")
    parser.add_argument("note", help="走查意见编号")
    parser.add_argument("status", choices=("open", "needs_info", "done"))
    parser.add_argument("text", help="实际处理结果，或需要反馈人补充的信息")
    parser.add_argument("--seen", type=int, required=True, help="处理时已读的回复数")
    parser.add_argument("--workspace", default="local")
    parser.add_argument("--author", default="local", help="意见所属账号编号")
    args = parser.parse_args()
    key = encode([args.workspace,args.author,args.note,args.seen,args.status,args.text.strip()])
    reply = {"id": uuid.uuid5(uuid.NAMESPACE_URL,key).hex, "text":args.text}
    try:
        note, _ = append_reply(Store(DATA), args.workspace, args.author, args.note, reply,
                               agent_status=args.status, seen=args.seen)
    except CaseError as exc:
        parser.exit(1, str(exc)+"\n")
    print(encode({"id":note["id"],"status":note["status"],"replies":len(note["replies"])}))


if __name__ == "__main__":
    main()

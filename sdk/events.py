"""一次处理一页，仅在独立测试订阅上执行。消费后断点会推进。Python 3.9+。"""
import os
import sqlite3
from qinghe import QingheClient

if __name__ == "__main__":
    # 使用受保护的本地目录。每个密钥及青禾实例使用单独的数据库文件。
    os.umask(0o077)
    client = QingheClient(os.environ["QH_BASE_URL"], os.environ["QH_TOKEN"])
    topic = os.environ["QH_EVENT_TOPIC"]
    inbox = sqlite3.connect(os.environ["QH_EVENT_DB"])
    try:
        page = client.events(topic, page_size=100)
        if page["receipt"]:
            with inbox:
                inbox.execute("CREATE TABLE IF NOT EXISTS handled(topic TEXT, seq INTEGER, "
                              "kind TEXT, PRIMARY KEY(topic,seq))")
                for row in page["data"]:
                    # 在同一事务中处理首次见到的序号。示例只登记事件类型。
                    inbox.execute("INSERT INTO handled VALUES(?,?,?) ON CONFLICT(topic,seq) DO NOTHING",
                                  (topic, row["seq"], row["type"]))
            client.ack_events(topic, page["receipt"])
        print("本页可见事件数", len(page["data"]), "还有下一页", page["hasMore"])
    finally:
        inbox.close()

"""只读联调，不创建申请，且不改变任何同步游标。"""
import os
from qinghe import QingheClient

client = QingheClient(os.environ["QH_BASE_URL"], os.environ["QH_TOKEN"])
identity = client.me()
print("绑定角色", identity["role"], "到期日", identity["expires"])
if "employees:read" in identity["scopes"]:
    print("可见员工人数", len({x["id"] for x in client.iterate("employees")}))
if "workflows:read" in identity["scopes"]:
    print("待审批申请数", sum(x["status"] == "待审批" for x in client.iterate("workflows")))

if "leaveCalendar:read" in identity["scopes"] and all(
    os.getenv(key) for key in ("QH_EMPLOYEE_ID", "QH_START_DATE", "QH_END_DATE")
):
    preview = client.leave_calendar(
        employeeId=os.environ["QH_EMPLOYEE_ID"],
        startDate=os.environ["QH_START_DATE"],
        endDate=os.environ["QH_END_DATE"],
    )
    print("扣假天数", preview["days"], "分钟", preview["minutes"],
          "排休日数", len(preview["off"]), "冲突日数", len(preview["conflicts"]))
    # 用户确认预览后，提交时将 preview["token"] 作为 calendarToken 传入。
if "attributes:read" in identity["scopes"] and os.getenv("QH_EMPLOYEE_ID"):
    print("可读取的扩展字段数", client.list("attributes", employeeId=os.environ["QH_EMPLOYEE_ID"])["total"])

// The router and server use the same scope labels. The server validates permissions independently.
const common=['工作台','档案字段','制度中心','员工调研','人事材料','排班管理','人才发展','员工服务','智能助手','业务应用','员工档案','考勤管理','审批中心','绩效考核','晋升管理','薪酬管理','消息中心']
const leader=['人力报表','组织架构']
const hr=['招聘管理','账号管理','开放接口','操作日志','数据管理','企业设置','月结管理']
export function permits(role,page){
 return common.includes(page)||(role!=='staff'&&leader.includes(page))||(role==='admin'&&hr.includes(page))
}

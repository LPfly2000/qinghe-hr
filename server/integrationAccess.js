import {allApps,canSee} from '../shared/catalog.js'
import {appList} from './extensions.js'
import {ensure} from './db.js'

// Keep keys issued by earlier builds usable, but capture an upper bound once.
// A later promotion must not silently grant an integration more personal data.
export function setupLimits(db){
 db.run(`CREATE TABLE IF NOT EXISTS integration_limits(
   id TEXT PRIMARY KEY REFERENCES integration_keys(id) ON DELETE CASCADE,
   employeeId TEXT NOT NULL,issuedRole TEXT NOT NULL,departmentId TEXT,appIds TEXT)`)
 db.run(`CREATE TRIGGER IF NOT EXISTS integration_bind_identity AFTER INSERT ON integration_keys BEGIN
   INSERT INTO integration_limits(id,employeeId,issuedRole,departmentId)
   SELECT NEW.id,a.employeeId,a.role,d.id FROM accounts a JOIN employees e ON e.id=a.employeeId
   LEFT JOIN departments d ON d.name=e.department WHERE a.username=NEW.username;
 END`)
 db.run(`INSERT INTO integration_limits(id,employeeId,issuedRole,departmentId)
   SELECT k.id,a.employeeId,a.role,d.id FROM integration_keys k JOIN accounts a ON k.username=a.username
   JOIN employees e ON e.id=a.employeeId LEFT JOIN departments d ON d.name=e.department
   WHERE NOT EXISTS (SELECT 1 FROM integration_limits l WHERE l.id=k.id)`)
}
export const limitFields=' l.employeeId AS ownerId,l.issuedRole,l.departmentId AS ownerUnit,l.appIds,d.id AS currentUnit,'
export const limitJoins=' LEFT JOIN integration_limits l ON l.id=k.id LEFT JOIN departments d ON d.name=e.department '
const grades=['staff','manager','admin']
export function accessLimit(row){
 const role=grades[Math.min(grades.indexOf(row.issuedRole),grades.indexOf(row.role))]
 const blocked=!role||row.employeeId!==row.ownerId||role==='manager'&&row.issuedRole==='manager'&&(!row.ownerUnit||row.ownerUnit!==row.currentUnit)
 return {role:role||'staff',blocked,appIds:row.appIds==null?null:JSON.parse(row.appIds)}
}
export function saveLimit(db,id,account,requested,apps){
 if(apps!==undefined){
   ensure(requested.includes('apps:read')||requested.includes('records:read'),'限制应用前请先勾选应用目录或业务记录')
   ensure(Array.isArray(apps)&&apps.length>0&&apps.length<=500&&new Set(apps).size===apps.length,'请选择需要接入的应用，不能重复')
   const allowed=allApps({customApps:appList(db,account)}).filter(a=>!a.archived&&canSee(a,account.role))
   ensure(apps.every(id=>typeof id==='string'&&allowed.some(a=>a.id===id)),'应用不存在、已归档或超出绑定账号可见范围',403)
 }
 db.put('integration_limits',{id,issuedRole:account.role,employeeId:account.employeeId,departmentId:account.departmentId,appIds:apps?JSON.stringify(apps):null})
}
export function effectiveApps(db,user,appIds){
 if(!appIds)return null
 const include=new Set(appIds)
 return allApps({customApps:appList(db,user)}).filter(a=>include.has(a.id)&&!a.archived&&canSee(a,user.role)).map(a=>a.id)
}

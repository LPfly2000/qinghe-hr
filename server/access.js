import {ensure} from './db.js'

// Use only trusted column names from server code. Every value derived from a request is bound.
export function scope(user,field='employeeId'){
 if(user.role==='admin')return ['1',[]]
 if(user.role==='manager')return [field+' IN (SELECT id FROM employees WHERE department=?)',[user.department]]
 return [field+'=?',[user.employeeId]]
}
export function visibleEmployee(db,user,id){
 ensure(typeof id==='string'&&id.length>0&&id.length<=80,'无效人员')
 const [where,args]=scope(user,'id')
 const e=db.one('SELECT * FROM employees WHERE id=? AND '+where,id,...args)
 ensure(e,'人员不在可见范围内',403)
 if(user.role!=='admin')delete e.salary
 return e
}
export function monthBounds(month){
 ensure(typeof month==='string'&&/^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(month),'请选择有效月份')
 const start=month+'-01'
 const end=new Date(Date.parse(start)+32*86400000).toISOString().slice(0,7)+'-01'
 return [start,end]
}
export function pageBounds(query,maximum=100){
 const numeric=(x,fallback,max)=>{
  if(x==null)return fallback
  ensure(typeof x==='string'&&/^[1-9]\d*$/.test(x)&&Number(x)<=max,'分页参数不正确')
  return Number(x)
 }
 const page=numeric(query.page,1,1000000),limit=numeric(query.pageSize,20,maximum)
 return {page,limit,offset:(page-1)*limit}
}
export function term(v,limit=100){
 if(v==null)return ''
 ensure(typeof v==='string'&&v.length<=limit&&!v.includes('\0'),'筛选条件不正确')
 return v.trim()
}

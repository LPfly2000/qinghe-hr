// Conditions are evaluated in visible order. The first match wins.
import {routeNames} from './workflow.js'

export const approvalUnits = { 请假: '天', 加班: '小时' }
export function ruleText(rule, department) {
  const lines = [rule.departmentId ? department || '原部门已移除' : '全部部门', rule.type]
  if (rule.minimum > 0) lines.push('单次满 ' + rule.minimum + ' ' + approvalUnits[rule.type])
  return lines.join(' · ') + ' → ' + routeNames[rule.route]
}
export function findRule(rules,type,dept,value) {
  return rules.findIndex(rule => rule.type===type && (!rule.departmentId || rule.departmentId===dept)
    && rule.minimum <= value)
}
export function shadowedBy(rules, idx) {
  const r=rules[idx]
  return rules.findIndex((prev,i)=> i<idx && r.type===prev.type && (!prev.departmentId || prev.departmentId===r.departmentId) && prev.minimum<=r.minimum)
}

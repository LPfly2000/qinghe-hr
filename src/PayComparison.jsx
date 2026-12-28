import React from 'react'
import { money } from './shared'
import { yuan } from '../shared/pay'
import './payVariance.css'
export const amount=x=>x==null?'—':money(yuan(x))
export const impact=x=>(x<0?'−':x>0?'+':'')+amount(Math.abs(x))
export function Delta({value}) {
 return <span className={'pv-amount '+(value<0?'pv-down':value>0?'pv-up':'')}>{impact(value)}</span>
}
export function Compare({value:v,month,prior}){
 return <div className="pv-compare">
  <div className="pv-pair">
    <div><small>{prior} 已发布</small><b>{amount(v.before)}</b></div>
    <div><small>{month} 合计</small><b>{amount(v.after)}</b></div>
    <div><small>实发变化</small><b>{v.before==null||v.after==null?'—':<Delta value={v.delta}/>}</b></div>
  </div>
  {v.before==null||v.after==null?<p className="pv-muted">有一期缺少工资单，无法计算变化。请核对计薪范围。</p>:null}
  {v.lines.length?<div className="pv-lines">
    {v.lines.map((x,i)=><div className="pv-line" key={i}>
        <div><b>{x.label}</b><small>{x.label==='基本工资'?'基本':x.side==='minus'?'扣减':'增发'}　{amount(x.before)} → {amount(x.after)}</small></div>
        {v.before!=null&&v.after!=null&&<Delta value={x.change}/>}
    </div>)}
    {v.before!=null&&v.after!=null&&<p className="pv-muted">右侧为对实发金额的影响。扣减减少会使实发增加。</p>}
   </div>:<p className="pv-muted">{v.before==null?'这两个月均无可比工资单。':'与上月相比，各项金额未变。'}</p>}
  {!!v.gap&&<p className="fl-warn">明细与合计相差 {amount(Math.abs(v.gap))}，请联系薪酬经办人核实。</p>}
 </div>
}
export function StatementDelta({value,month}){
 if(!value)return null
 return <details className="wide pv-own"><summary>与上月相比　<Delta value={value.delta}/>{value.sameTotal?' · 明细有变化':''}</summary>
 <Compare value={value} month={month} prior={value.month}/></details>
}

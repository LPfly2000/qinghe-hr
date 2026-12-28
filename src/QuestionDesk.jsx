import React,{useEffect,useRef,useState} from 'react'
import {ArrowRight, ArrowUpRight, ChevronDown, RotateCcw, Sparkles, X} from 'lucide-react'
import './questions.css'

export default function QuestionDesk({data,api,go,open,initialFilter,startChat}) {
 const start=typeof initialFilter?.ask==='string'?initialFilter.ask.slice(0,140):null
 const [q,edit]=useState(start||''),[out,set]=useState(null),[busy,wait]=useState(false),[error,fail]=useState('')
 const [expanded,toggle]=useState(false)
 const field=useRef(),active=useRef(),region=useRef()
 const prompts=data.questionExamples||[]
 const visible=expanded?prompts:prompts.slice(0,4)
 useEffect(()=>()=>active.current?.abort(),[])
 useEffect(()=>{if(start!==null)field.current?.focus()},[start])
 useEffect(()=>{
  if(out)region.current?.scrollIntoView({block:'nearest'})
 },[out])
 function reset(){
  active.current?.abort()
  set(null);fail('');edit('');wait(false)
  field.current.focus()
 }
 async function ask(query){
  const question=query.trim()
  if(!question)return
  active.current?.abort()
  const controller=new AbortController()
  active.current=controller
  wait(true);fail('');set(null);edit(question)
  try{
   const value=await api('assistants/ask',{question},{signal:controller.signal})
   if(controller.signal.aborted)return
   set({...value,question,revision:data.revision})
   toggle(false)
  }catch(e){if(!controller.signal.aborted)fail(e.message)}
  finally{if(!controller.signal.aborted)wait(false)}
 }
 const stale=!!out&&out.revision!==data.revision
 return <section className="paper qh-ask" aria-label="问青禾">
  <div className="qh-ask-head"><b><Sparkles size={17}/>问青禾</b><span>本地规则查询 · 只打开草稿，不自动提交</span>
   {startChat&&<button type="button" className="qh-ask-chat" disabled={busy} onClick={()=>startChat(q.trim())}>{q.trim()?'在对话中发送':'进入连续对话'}<ArrowUpRight size={15}/></button>}
  </div>
  <form className="qh-ask-input" onSubmit={ev=>{ev.preventDefault();ask(q)}}>
   <input ref={field} type="text" aria-label="问青禾" placeholder="例如，我明天上什么班？" value={q} maxLength={140} autoComplete="off" onChange={ev=>{edit(ev.target.value);fail('')}}/>
   <button className="act primary" disabled={!q.trim()||busy}>{busy?'查询中…':'查询'}<ArrowRight/></button>
  </form>
  <div className="qh-ask-chips" role="group" aria-label="常见问法">
   {visible.map(({id,example})=><button type="button" key={id} onClick={()=>ask(example)}>{example}</button>)}
   {prompts.length>4&&<button type="button" className="link" aria-expanded={expanded} onClick={()=>toggle(!expanded)}>{expanded?'收起':'更多问法'}<ChevronDown size={14}/></button>}
  </div>
  {error&&<div className="qh-ask-error" role="alert">{error}<button className="link" onClick={reset}>重新提问</button></div>}
  {out&&<article className="qh-answer" aria-live="polite" ref={region}>
    <header>
     <div><small>{out.question}</small><h2>{out.title}</h2></div>
     <button type="button" onClick={reset} aria-label="清除本次查询"><X size={17}/></button>
    </header>
    {stale?<p>数据已更新，请重新查询后再核对。</p>:<>
     <p>{out.text}</p>
     {!!out.rows.length&&<dl className={out.tool==='policy'?'extract':''}>
      {out.rows.map((row,i)=><div key={i}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
     </dl>}
     <div className="qh-answer-links">
      {out.actions.map((action,i)=><button key={i} type="button" onClick={()=>action.page?go(action.page,action.filter):open(action.key,action.row)}>{action.label}<ArrowUpRight size={14}/></button>)}
     </div>
    </>}
    <footer><small>依据　{out.source}　·　{out.at}</small><button className="link" type="button" onClick={()=>ask(out.question)}><RotateCcw size={13}/>重新查询</button></footer>
  </article>}
 </section>
}

import React, { useState, useEffect, useRef, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './base.css'
import Shell, { Logo } from './Shell'
import {ViewBoundary} from './defer'
import Workspace,{preparePage} from './Workspace'
import Editor,{prepareEditor} from './Editor'
import Login from './Login'
import SessionWarning from './SessionWarning'
import {api,timedApi} from './client'
import {useLive} from './live'
import {PageMemory,routeStore} from './PageMemory'
const AgentPage=lazy(()=>import('./dispatch/AgentPanel'))
const currentMonth=()=>new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}).slice(0,7)
const home=()=>({page:'工作台',month:currentMonth(),range:'',filter:'',memory:new Map()})
function fromLocation(){
  let page=''
  try{page=decodeURIComponent(location.hash.slice(1))}catch{}
  return {...home(),page:page==='chat'?'工作台':page||'工作台'}
}
function unpack(result){
  const cols=result.attendanceColumns
  if(cols){
    result.attendance=result.attendance.map(values=>{
      const row={}
      cols.forEach((c,i)=>{row[c]=values[i]})
      return row
    })
  }
  return result
}
function App() {
  const [data, setData] = useState(),
    [modal, setModal] = useState(),
    [toast, setToast] = useState(''),
    [offline, setOffline] = useState(false),
    [loading,setLoading]=useState(false),
    [destination,setDestination]=useState(null),
    [viewId, bump] = useState(0)
  const route=useRef(fromLocation()), target=useRef(route.current)
  const [historyViews]=useState(routeStore)
  const [chat,setChat]=useState(()=>location.hash==='#chat'?{message:''}:null)
  const chatView=useRef(chat),chatBack=useRef()
  function startChat(message=''){
    chatView.current={message}
    setChat(chatView.current)
    history.pushState({chat:true},'',location.pathname+'#chat')
  }
  function exitChat(){
    chatBack.current=null
    chatView.current=null
    setChat(null)
    historyViews.save(route.current)
    document.title=route.current.page+' · '+data.settings.company+' · 青禾人事'
    requestAnimationFrame(()=>document.querySelector('.qda-name,.qh-ask-chat')?.focus({preventScroll:true}))
  }
  const timer = useRef(),version=useRef(0),modalVersion=useRef(0),pending=useRef(false)
  function notify(msg) {
    setToast(msg)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(''), 4000)
  }
  function close(){
    modalVersion.current++
    setModal(null)
  }
  async function load(next, navigate=false, push=false){
    const id = ++version.current
    target.current=next
    pending.current=true
    setLoading(true)
    setDestination(next.page===route.current.page?null:next.page)
    try{
      const query=new URLSearchParams({page:next.page,month:next.month,range:next.range,compact:'1'})
      const [result]=await Promise.all([api('workspace?'+query),preparePage(next.page)])
      const state=unpack(result)
      if (id !== version.current)return
      const identity=data?.user
      if(identity&&['department','role','employeeId'].some(k=>identity[k]!==state.user[k])){
        chatView.current=null;setChat(null)
        historyViews.clear()
        close()
        if(next.page!=='工作台')return load(home(),true)
        next=home()
        navigate=true
      }
      route.current=target.current={...next,range:state.range||''}
      if(!chatView.current)historyViews.save(route.current,push)
      if (navigate){
        close()
        bump(i=>i+1)
        window.scrollTo(0,0)
      }
      document.title=(state.drill?'[恢复演练] ':'')+(chatView.current?'问青禾':next.page)+' · '+state.settings.company+' · 青禾人事'
      setData(state)
      setOffline(false)
      return state
    }catch(e){
      if(id!==version.current)return
      target.current=route.current
      if(e.status===403&&next.page!=='工作台'){
        notify('当前身份不可访问该页面，已返回工作台')
        history.replaceState(null,'',location.pathname)
        return load(home(),true)
      }
      if(!e.status)setOffline(true)
      throw e
    }finally{
      if (id===version.current){pending.current=false;setLoading(false);setDestination(null)}
    }
  }
  function refresh(){return load(target.current,target.current.page!==route.current.page)}
  function go(page, filter=''){
    if(page===route.current.page&&filter===route.current.filter&&!modal&&!['业务应用','智能助手','制度中心','员工调研','人事材料'].includes(page)){
      return load(route.current).catch(e=>notify(e.message))
    }
    const range=['考勤管理','排班管理'].includes(page)&&filter?.date?
     (page==='排班管理'?'week':filter.mode==='月度汇总'?(filter.detail&&filter.employeeId?'detail':'month'):'day')+':'+filter.date+(page==='考勤管理'&&filter.mode==='月度汇总'&&filter.employeeId?':'+filter.employeeId:''):
     filter?.range||''
    return load({...home(),page,filter,range,month:filter?.date?.slice(0,7)||filter?.month||currentMonth()},true,true).catch(e=>notify(e.message))
  }
  function change(params){
    const next={...target.current,...params}
    if(Object.keys(params).every(k=>params[k]===target.current[k])&&!offline)return
    load(next).catch(e=>notify(e.message))
  }
  async function open(key, row = {}) {
    const id=++modalVersion.current
    let extra={}
    try{
      const prepare=prepareEditor(key,row)
      if(key==='candidates'&&data.page!=='招聘管理')extra=await api('openings')
      if(row.id){
        const path={employees:'profile',requests:'request',record:'record',payroll:'payroll/item'}[key]
        const [result]=await Promise.all([path?api(path+'?id='+encodeURIComponent(row.id)):null,prepare])
        if(result)extra=result
        row=extra.employee||extra.request||extra.record||extra.slip||row
        if(key==='record')await prepareEditor(key,row)
      }else await prepare
      if(id===modalVersion.current)setModal({key,id,row:{...row},extra})
    }catch(e){if(id===modalVersion.current)notify(e.message)}
  }
  useEffect(() => {
    function reset() {
      close()
      chatView.current=null;setChat(null);chatBack.current=null
      setOffline(false)
      setToast('')
      version.current++
      pending.current=false
      setLoading(false)
      setDestination(null)
      setData(null)
      document.title='登录 · 青禾人事'
      historyViews.clear()
      route.current=target.current=home()
      history.replaceState(null,'',location.pathname)
    }
    function pop(){
      if(chatView.current&&chatBack.current?.()){
        history.pushState({chat:true},'',location.pathname+'#chat')
        return
      }
      chatView.current=location.hash==='#chat'?{message:''}:null
      setChat(chatView.current)
      load(historyViews.restore(fromLocation()),true).catch(e=>notify(e.message))
    }
    window.addEventListener('signedout', reset)
    window.addEventListener('popstate',pop)
    refresh().catch(async err=>{
     if(err.status===401){setData(null);return}
     if(route.current.page!=='工作台'){
       history.replaceState(null,'',location.pathname)
       try{await load(home(),true);notify('原页面未能加载，已返回工作台');return}catch{}
     }
     setData(null)
    })
    return () => {window.removeEventListener('signedout', reset);window.removeEventListener('popstate',pop)}
  }, [])
  const deferredUpdate=useRef(false)
  useLive(Boolean(data), async()=>{
    if(!data)return
    if(pending.current){deferredUpdate.current=true;return}
    const at=version.current,dialog=modalVersion.current
    try{
      const {revision,date,identity}=await api('check?page='+encodeURIComponent(data.page))
      if(at!==version.current||pending.current){if(pending.current)deferredUpdate.current=true;return}
      const changed=identity.department!==data.user.department||identity.role!==data.user.role||identity.employeeId!==data.user.employeeId
      if(changed){historyViews.clear();close();await load(home(),true)}
      else if(revision!==data.revision||date!==data.today||offline){
        if(modal||dialog!==modalVersion.current)deferredUpdate.current=true
        else await refresh()
      }
      setOffline(false)
    }catch(err){if(at===version.current&&err.status!==401)setOffline(true)}
  })
  useEffect(()=>{
    if(!data)deferredUpdate.current=false
    if(!modal&&data&&deferredUpdate.current&&!pending.current){
      deferredUpdate.current=false
      refresh().catch(e=>notify(e.message))
    }
  },[modal,data,loading])
  async function logout() {
    try {
      await api('logout', {})
    } catch (e) {
      notify(e.message)
    }
  }
  if(data===undefined)return <div className="boot" role="status"><Logo/> 正在连接青禾人事…</div>
  if(!data)return <Login refresh={refresh}/>
  const page=data.page
  return <>
    {loading&&<div className="loading-line" role="progressbar" aria-label="正在加载"/>}
    {chat?<ViewBoundary close={exitChat}><Suspense fallback={<div role="status" className="boot">正在打开对话…</div>}>
      <AgentPage backLabel={page==='智能助手'?'返回智能助手':'返回工作台'} key={JSON.stringify([data.user.employeeId,data.user.role,data.user.department])} initial={chat.message} close={exitChat} setBackHandler={fn=>{chatBack.current=fn}} {...{data,api:timedApi,go,open,refresh,offline}}/>
    </Suspense></ViewBoundary>:<Shell {...{data,page,go,open,logout,destination,refresh,startChat}}>
      {destination?<div className="switching-page" role="status" aria-live="polite">正在打开{destination}…</div>:page!=='工作台'&&<ViewBoundary key={page+viewId}><PageMemory.Provider value={route.current.memory}><Workspace {...{data,page,notify,refresh,go,open,api,startChat}}
         initialFilter={route.current.filter}
         selectMonth={month=>change({month})}
         selectRange={range=>change({range})}
        /></PageMemory.Provider></ViewBoundary>}
    </Shell>}
    {modal&&<ViewBoundary key={modal.id} close={close}><Editor {...{modal,go,open,notify,refresh,api,close}}
       data={modal.extra.employee?{...data,requests:modal.extra.requests,reviews:modal.extra.reviews}:modal.extra.openings?{...data,openings:modal.extra.openings}:data}/></ViewBoundary>}
    <SessionWarning/>
    {(toast||offline)&&<div role="status" className="notice">
      {toast||<>暂时无法同步 <button className="act" onClick={()=>refresh().catch(e=>notify(e.message))}>重试</button></>}
    </div>}
  </>
}
createRoot(document.getElementById('root')).render(<App />)

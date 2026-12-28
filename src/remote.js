import {useEffect,useState} from 'react'
import {api} from './client'
import {useViewState} from './PageMemory'

export function useRemote(path,revision='',delay=0) {
  const [state,set]=useState({}),[retry,setRetry]=useState(0)
  const key=path?JSON.stringify([path,revision,retry]):''
  useEffect(()=>{
    if(!key)return
    const ctrl=new AbortController()
    async function read(){
      try{
        const result=await api(path,undefined,{signal:ctrl.signal})
        if(!ctrl.signal.aborted)set({key,result})
      }catch(error){if(!ctrl.signal.aborted)set({key,error:error.message})}
    }
    const timer=setTimeout(read,delay)
    return ()=>{clearTimeout(timer);ctrl.abort()}
  },[key])
  const same=!!key&&state.key===key
  return {loading:!!key&&!same,result:same?state.result:null,error:same?state.error:null,retry:()=>setRetry(n=>n+1)}
}

export function useList(data,resource,defaults={},initial={}){
  const [params,set]=useViewState('list:'+resource+':'+JSON.stringify([defaults,initial]),{...defaults,...initial})
  const clean=Object.fromEntries(Object.entries(params).filter(([key,v])=>v!=null&&v!==''&&!(key==='page'&&v===1)))
  const query=new URLSearchParams(clean).toString()
  const first=data.list&&query===new URLSearchParams(defaults).toString()
  const remote=useRemote(first?null:'list/'+resource+'?'+query,data.revision,params.q?140:0)
  const current=first?data.list:remote.result
  function change(changes){set(p=>({...p,page:1,...changes}))}
  useEffect(()=>{
    if(current&&current.page>1&&!current.items.length)change({page:Math.max(1,Math.ceil(current.total/current.pageSize))})
  },[current])
  const pagination=current&&{total:current.total,page:current.page,pageSize:current.pageSize,setPage:page=>{change({page});window.scrollTo(0,0);const table=document.querySelector('.qh-row-list');if(table)table.scrollTop=0}}
  async function collect(){
    if(!current)throw Error('数据仍在加载')
    // Re-read even a single page. The visible list may predate a transfer,
    // a withdrawal or a change to the current user's viewing permissions.
    const fresh=await api('check')
    const identity=fresh.identity
    if(['role','employeeId','department'].some(k=>identity[k]!==data.user[k]))throw Error('可见范围已变化，请重新打开后核对')
    const rows=[]
    let version
    const batch=500
    for(let i=1;rows.length<current.total;i++){
      const result=await api('list/'+resource+'?'+new URLSearchParams({...clean,page:i,pageSize:batch}))
      if(version&&version!==result.revision||result.total!==current.total||!result.items.length)throw Error('数据已变化，请刷新后重新导出')
      version=result.revision
      rows.push(...result.items)
    }
    const offset=(current.page-1)*current.pageSize
    if(JSON.stringify(rows.slice(offset,offset+current.items.length))!==JSON.stringify(current.items))throw Error('列表内容已变化，请刷新后核对')
    return rows
  }
  return {...remote,params,change,pagination,summary:current?.summary,items:current?.items||[],total:current?.total,reset:()=>set(defaults),collect}
}

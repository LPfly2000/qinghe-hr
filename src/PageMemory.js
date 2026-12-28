import {createContext,useContext,useState,useLayoutEffect} from 'react'
import {randomId} from './identifier'
// Only low-risk filter selections live in JS memory for this login, never form
// contents, salary rows, access tokens or inquiry results. History gets a random handle.
export const PageMemory=createContext(null)
export function useViewState(name,initial){
 const memory=useContext(PageMemory)
 const [value,set]=useState(()=>memory?.has(name)?memory.get(name):typeof initial==='function'?initial():initial)
 useLayoutEffect(()=>{memory?.set(name,value)},[memory,name,value])
 return [value,set]
}
export function routeStore(){
 const recent=new Map()
 return {
   save(view,push=false){
    const id=!push&&history.state?.qh&&recent.has(history.state.qh)?history.state.qh:randomId()
    const hash=encodeURIComponent(view.page)
    const url=location.pathname+(view.page==='工作台'?'':'#'+hash)
    const write=push?'pushState':'replaceState'
    history[write]({qh:id},'',url)
    recent.delete(id)
    recent.set(id,view)
    if(recent.size>48)recent.delete(recent.keys().next().value)
   },
   restore(fallback){
    const view=recent.get(history.state?.qh)
    return view?.page===fallback.page?view:fallback
   },
   clear(){recent.clear()}
 }
}

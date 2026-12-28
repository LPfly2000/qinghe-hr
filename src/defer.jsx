import React from 'react'

// Start fetching the module and the authorized page data together. Never replay writes.
export function deferred(load,name='default'){
 let promise,loaded
 function preload(){
   return promise??=(load().then(mod=>{
    loaded=mod[name]
    if(!loaded)throw Error('组件不存在')
    return loaded
   }).catch(error=>{promise=null;throw new Error('页面资源暂不可用，可能刚完成升级。请保存未提交内容后重新加载。',{cause:error})}))
 }
 function Deferred(props){
   if(!loaded)throw preload()
   return React.createElement(loaded,props)
 }
 Deferred.preload=preload
 return Deferred
}
export class ViewBoundary extends React.Component{
 state={failed:false}
 static getDerivedStateFromError(){return {failed:true}}
 render(){
   if(!this.state.failed)return this.props.children
   return <section className="work" role="alert"><div className="paper empty">
    <h2>暂时无法显示此页面</h2>
    <p>可能是连接中断或应用刚完成更新。请重新加载，提交前先检查上一笔操作的结果。</p>
    <div className="buttons"><button className="act" onClick={()=>{this.props.close?.();this.setState({failed:false})}}>重试</button>
    <button className="act primary" onClick={()=>location.reload()}>重新加载</button></div>
   </div></section>
 }
}

import React,{useCallback,useEffect,useRef,useState} from 'react';
import { Alert, Button, Input, Spin } from 'antd';
import {useParams} from 'react-router-dom';
import {Entry,loadVisitor,publicApi,RequestError,saveVisitor,Visitor} from '../services/merchantApi';
import './PublicChatPage.css';

const PublicChatPage:React.FC=()=>{
  const {publicId}=useParams<{publicId:string}>();
  const [name,setName]=useState('在线客服'),[visitor,setVisitor]=useState<Visitor|null>(null),[entries,setEntries]=useState<Entry[]>([]);
  const [manual,setManual]=useState(false),[input,setInput]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[error,setError]=useState('');
  const epoch=useRef(0);
  const readSeq=useRef(0);
  const pending=useRef(false);
  const pollPending=useRef(false);
  const end=useRef<HTMLDivElement>(null);
  const fail=useCallback((e:unknown,id:string)=>{
    if(e instanceof RequestError && (e.status===401||e.status===404||e.status===410)){
      saveVisitor(id,null);setVisitor(null);setEntries([]);setManual(false);
      setError('客服入口不可用或会话已失效。若客服仍在线，可开启新会话。');
    }else setError(e instanceof Error?e.message:'网络连接失败，请刷新重试。');
  },[]);
  const update=useCallback(async(id:string,v:Visitor,generation:number)=>{
    const sequence=++readSeq.current;
    try {
      const result=await publicApi.history(id,v);
      if(epoch.current!==generation||readSeq.current!==sequence)return;
      setEntries(result.history||[]);setManual(result.manual_mode);
    } catch(e) { if(epoch.current===generation&&readSeq.current===sequence)throw e; }
  },[]);
  useEffect(()=>{
    if(!publicId)return;
    const generation=++epoch.current;
    setReady(false);setError('');setEntries([]);setVisitor(null);setManual(false);
    (async()=>{
      try{
        const shop=await publicApi.shop(publicId);
        if(epoch.current!==generation)return;setName(shop.name);
        let saved=loadVisitor(publicId);
        if(saved){
          try{await update(publicId,saved,generation);}
          catch(e){
            if(!(e instanceof RequestError)||![401,404,410].includes(e.status))throw e;
            saveVisitor(publicId,null);saved=null;
          }
        }
        if(!saved){saved=await publicApi.start(publicId);if(epoch.current!==generation)return;saveVisitor(publicId,saved);await update(publicId,saved,generation);}
        if(epoch.current!==generation)return;setVisitor(saved);setReady(true);
      }catch(e){if(epoch.current===generation){fail(e,publicId);setReady(true);}}
    })();
    return()=>{ if(epoch.current===generation)epoch.current=generation+1; };
  },[publicId,update,fail]);
  useEffect(()=>{
    if(!publicId||!visitor)return;
    const generation=epoch.current;
    const timer=window.setInterval(()=>{if(!pending.current&&!pollPending.current){pollPending.current=true;update(publicId,visitor,generation).catch(e=>{if(epoch.current===generation)fail(e,publicId);}).finally(()=>{pollPending.current=false;});}},5000);
    return()=>window.clearInterval(timer);
  },[publicId,visitor,update,fail]);
  useEffect(()=>{end.current?.scrollIntoView?.({block:'end'});},[entries]);
  async function action(run:()=>Promise<void>){
    if(pending.current)return;pending.current=true;++readSeq.current;setBusy(true);setError('');
    const generation=epoch.current;
    try{await run();}catch(e){if(publicId&&epoch.current===generation)fail(e,publicId);}
    finally{pending.current=false;if(epoch.current===generation)setBusy(false);}
  }
  function refresh(){if(publicId&&visitor)action(()=>update(publicId,visitor,epoch.current));}
  async function newChat(){
    if(!publicId||busy)return;
    if(entries.length&&!window.confirm('开启新会话后，将不再显示当前会话。确定继续？'))return;
    await action(async()=>{
      const generation=epoch.current;
      const v=await publicApi.start(publicId);
      if(epoch.current!==generation)return;
      saveVisitor(publicId,v);setVisitor(v);setEntries([]);setManual(false);setReady(true);await update(publicId,v,generation);
    });
  }
  async function send(event:React.FormEvent){
    event.preventDefault();if(!publicId||!visitor||!input.trim())return;
    const message=input.trim();
    await action(async()=>{
      const generation=epoch.current;
      await publicApi.ask(publicId,visitor,message);
      if(epoch.current!==generation)return;
      setInput('');await update(publicId,visitor,generation);
    });
  }
  async function handoff(){if(publicId&&visitor)await action(async()=>{const generation=epoch.current;await publicApi.handoff(publicId,visitor);await update(publicId,visitor,generation);});}
  if(!publicId)return <main className="support-view"><section className="support-card support-unavailable"><h1>客服链接已更新</h1><p>请向商家索取新的客服链接，旧版链接无法使用。</p></section></main>;
  const embedded=new URLSearchParams(window.location.search).get('embed')==='1';
  return <main className={embedded?'support-view support-embedded':'support-view'}><section className="support-card">
    <header className="support-heading"><div><div className="support-eyebrow">CUSTOMER SUPPORT</div><h1>{name}</h1><small>{manual?'人工模式 · 商家回复后会自动更新':'在线客服'}</small></div><Button size="small" onClick={newChat} disabled={busy||!ready}>新会话</Button></header>
    {error&&<Alert type="warning" showIcon message={error}/>}
    <div className="support-history" aria-live="polite">
      {!ready&&<Spin/>}{ready&&!entries.length&&!error&&<div className="support-empty"><h2>你好，今天有什么可以帮你？</h2><p>输入发货、产品或售后方面的问题。</p></div>}
      {entries.map((h,i)=><article key={i} className={h.type==='user'?'support-message user':'support-message'}><b>{h.type==='user'?'你':h.type==='system'?'系统':h.sender==='merchant'||h.type==='human'?'商家':'客服'}</b><p>{h.content}</p></article>)}
      {busy&&<div className="support-status"><Spin size="small"/> 正在处理…</div>}<div ref={end}/>
    </div>
    <div className="support-actions"><Button size="small" disabled={!visitor||busy||manual} onClick={handoff}>{manual?'已请求人工':'联系人工客服'}</Button><Button size="small" type="text" disabled={!visitor||busy} onClick={refresh}>刷新消息</Button><small>每 5 秒更新</small></div>
    <form className="support-input" onSubmit={send}><Input.TextArea aria-label="输入问题" placeholder={manual?'给商家留言…':'输入问题…'} value={input} onChange={e=>setInput(e.target.value)} rows={2} disabled={!visitor||busy} maxLength={2000}/><Button htmlType="submit" type="primary" disabled={!visitor||!input.trim()||busy}>发送</Button></form>
  </section></main>;
};
export default PublicChatPage;

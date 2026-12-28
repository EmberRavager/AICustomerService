import React, {useEffect,useState} from 'react';
import {Alert, Button, Card, Empty, Input, Select, Space, Tag, Typography} from 'antd';
import {FAQ, InboxSession, merchantApi, RequestError, Shop, supportLink, embedCode} from '../services/merchantApi';
import './MerchantWorkbench.css';

const errorText=(error:unknown)=>error instanceof Error ? error.message:'操作失败，请重试';
export const MerchantLogin:React.FC<{onLogin:()=>void}>=({onLogin})=>{
  const [username,setUsername]=useState(''), [password,setPassword]=useState('');
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  async function login(event:React.FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {await merchantApi.login(username,password);setPassword('');onLogin();}
    catch(e){setError(errorText(e));}finally{setBusy(false);}
  }
  return <main className="merchant-login"><Card className="merchant-login-card">
    <div className="merchant-eyebrow">PROACTIVE CUSTOMER SUPPORT</div><h1>商家工作台</h1><p>登录后配置商店、常见问题和在线客服。</p>
    {error && <Alert type="error" showIcon message={error}/>}
    <form onSubmit={login} className="merchant-stack">
      <label>管理员账号<Input aria-label="管理员账号" autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required /></label>
      <label>管理员密码<Input.Password aria-label="管理员密码" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /></label>
      <Button type="primary" htmlType="submit" loading={busy} block>登录工作台</Button>
    </form>
  </Card></main>;
};

const MerchantWorkbench:React.FC<{onLogout:()=>void}>=({onLogout})=>{
  const [shops,setShops]=useState<Shop[]>([]),[shop,setShop]=useState<Shop|null>(null),[name,setName]=useState('');
  const [faqs,setFaqs]=useState<FAQ[]>([]),[question,setQuestion]=useState(''),[preview,setPreview]=useState('');
  const [sessions,setSessions]=useState<InboxSession[]>([]),[sessionId,setSessionId]=useState(''),[reply,setReply]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [loaded,setLoaded]=useState(false);
  const current=sessions.find(s=>s.id===sessionId);
  const dirty=!!shop && JSON.stringify(shop.faqs || [])!==JSON.stringify(faqs);
  function setDetails(s:Shop) {setShop(s);setFaqs(s.faqs || []);setPreview('');setQuestion('');setSessions([]);setSessionId('');setReply('');}
  async function action(work:()=>Promise<void>) {
    setBusy(true);setError('');setNotice('');
    try{await work();}catch(e){
      if(e instanceof RequestError && e.status===401) onLogout();else setError(errorText(e));
    }finally{setBusy(false);}
  }
  useEffect(()=>{
    let alive=true;
    merchantApi.list().then(list=>{if(alive){setShops(list);setLoaded(true);}}).catch(e=>{if(alive){if(e instanceof RequestError&&e.status===401)onLogout();else setError(errorText(e));setLoaded(true);}});
    return()=>{alive=false;};
  },[onLogout]);
  const loadShop=(id:string)=>action(async()=>{const s=await merchantApi.get(id);setDetails(s);setSessions(await merchantApi.inbox(id));});
  const syncInbox=(id:string)=>merchantApi.inbox(id).then(setSessions);
  function updateFaq(i:number,field:'question'|'answer',value:string){setFaqs(prev=>prev.map((f,index)=>index===i?{...f,[field]:value}:f));}
  async function create(){await action(async()=>{const s=await merchantApi.create(name.trim());setShops(prev=>[...prev,s]);setDetails(s);setName('');setNotice('商店已创建，先填写常见问题。');});}
  async function save(){if(!shop)return; await action(async()=>{const s=await merchantApi.save(shop.id,faqs.map(f=>({...f,question:f.question.trim(),answer:f.answer.trim()})));setShop(s);setFaqs(s.faqs||[]);setNotice(shop.published?'草稿已保存，点击更新发布后才会应用于顾客。':'常见问题已保存。');});}
  async function publish(published:boolean){if(!shop)return;await action(async()=>{const s=await merchantApi.publish(shop.id,published);setShop(s);setShops(old=>old.map(x=>x.id===s.id?s:x));setNotice(published?'客服已发布，可以分享链接。':'已取消发布，外部访客无法继续访问。');});}
  async function testPreview(){if(!shop)return;await action(async()=>{const result=await merchantApi.preview(shop.id,question.trim());setPreview(result.message);});}
  async function takeover(enabled:boolean){if(!shop||!current||current.closed)return;await action(async()=>{await merchantApi.takeover(shop.id,current.id,enabled);await syncInbox(shop.id);});}
  async function sendReply(){if(!shop||!current||current.closed)return;await action(async()=>{await merchantApi.reply(shop.id,current.id,reply.trim());setReply('');await syncInbox(shop.id);});}
  async function copy(value:string){try{await navigator.clipboard.writeText(value);setNotice('已复制');}catch{setError('复制失败，请手动复制下方内容。');}}
  return <main className="merchant-workbench">
    <div className="merchant-top"><div><div className="merchant-eyebrow">一处管理 · 两种接入</div><h1>商家工作台</h1><p>准备常见问题，测试回复，然后把客服页面分享给顾客。</p></div><Button onClick={onLogout}>退出登录</Button></div>
    {error&&<Alert type="error" showIcon message={error} closable onClose={()=>setError('')}/>}
    {notice&&<Alert type="success" showIcon message={notice} closable onClose={()=>setNotice('')}/>}
    <Card title="选择或创建商店">
      <div className="merchant-shop-row"><Select aria-label="选择商店" placeholder="选择已有商店" value={shop?.id} loading={!loaded} disabled={busy||dirty} options={shops.map(s=>({value:s.id,label:s.name}))} onChange={loadShop}/>
      <Input aria-label="商店名称" placeholder="例：青禾手作店" value={name} onChange={e=>setName(e.target.value)} maxLength={100}/><Button type="primary" disabled={busy||dirty||!name.trim()} onClick={create}>创建商店</Button></div>
      {!shop&&loaded&&<div className="merchant-muted">还未选择商店。创建后即可编辑和测试客服。</div>}
    </Card>
    {shop&&<>
      <div className="merchant-shop-title"><div><h2>{shop.name}</h2><span className="merchant-muted">先配置知识，再开放客服入口</span></div><Tag color={shop.published?'green':'default'}>{shop.published?'已发布':'未发布'}</Tag></div>
      <div className="merchant-grid">
        <Card title="1. 常见问题" extra={<Button onClick={()=>setFaqs(prev=>[...prev,{question:'',answer:''}])} disabled={busy||faqs.length>=200}>添加问题</Button>}>
          {!faqs.length&&<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无常见问题。可先填写发货、售后或产品说明。"/>}
          {faqs.map((f,i)=><div className="merchant-faq" key={f.id||i}>
            <label>顾客问题<Input aria-label={`问题 ${i+1}`} value={f.question} onChange={e=>updateFaq(i,'question',e.target.value)} placeholder="多久发货？" maxLength={250}/></label>
            <label>标准答案<Input.TextArea aria-label={`答案 ${i+1}`} rows={3} maxLength={2000} value={f.answer} onChange={e=>updateFaq(i,'answer',e.target.value)} placeholder="工作日下单后 48 小时内发货。" /></label>
            <Button size="small" danger type="text" disabled={busy} onClick={()=>setFaqs(prev=>prev.filter((_,j)=>j!==i))}>删除问题</Button>
          </div>)}
          <Space wrap><Button type="primary" onClick={save} loading={busy} disabled={!dirty||faqs.some(f=>!f.question.trim()||!f.answer.trim())}>{shop.published?"保存草稿":"保存常见问题"}</Button>{dirty&&<Button onClick={()=>setFaqs(shop.faqs||[])} disabled={busy}>放弃修改</Button>}<Typography.Text type="secondary">{dirty?'有未保存修改':`已保存 ${faqs.length} 条`}</Typography.Text></Space>
        </Card>
        <Card title="2. 测试客服">
          <p className="merchant-muted">使用已保存的常见问题和服务端配置的模型，测试不会进入顾客收件箱。</p>
          <Input.TextArea aria-label="测试问题" rows={3} maxLength={2000} placeholder="输入顾客可能会问的问题" value={question} onChange={e=>setQuestion(e.target.value)} />
          <Button className="merchant-action" onClick={testPreview} loading={busy} disabled={dirty||!question.trim()}>测试回复</Button>
          {preview&&<div className="merchant-preview"><b>客服回复</b><p>{preview}</p></div>}
        </Card>
      </div>
      <Card title="3. 发布与接入" extra={<Space wrap>{shop.published ? <><Button type="primary" onClick={()=>publish(true)} loading={busy} disabled={dirty||!faqs.length}>更新发布</Button><Button danger onClick={()=>publish(false)} loading={busy}>取消发布</Button></> : <Button type="primary" onClick={()=>publish(true)} loading={busy} disabled={dirty||!faqs.length}>发布客服</Button>}</Space>}>
        {!shop.published ? <p>发布后才会开放独立客服页面和嵌入入口。取消发布将关闭入口。</p> : <div className="merchant-stack">
          <p className="merchant-muted">已保存的草稿不会自动更改顾客服务，点击更新发布生效。取消发布会结束现有访客会话。</p><div className="merchant-link-row"><Input aria-label="客服链接" readOnly value={supportLink(shop.public_id)}/><Button onClick={()=>copy(supportLink(shop.public_id))}>复制</Button><a href={supportLink(shop.public_id)} target="_blank" rel="noreferrer">打开客服 ↗</a></div>
          <label>网站嵌入代码<Input.TextArea aria-label="网站嵌入代码" readOnly rows={3} value={embedCode(shop.public_id)}/></label><Button onClick={()=>copy(embedCode(shop.public_id))}>复制嵌入代码</Button>
        </div>}
      </Card>
      <Card title="4. 顾客收件箱" extra={<Button loading={busy} onClick={()=>action(async()=>syncInbox(shop.id))}>刷新收件箱</Button>}>
        <p className="merchant-muted">顾客发来新消息后可刷新列表；人工接管后可直接回复顾客。</p>
        <div className="merchant-inbox"><div className="merchant-thread-list">{sessions.length===0?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无顾客会话"/>:sessions.map(s=><button key={s.id} className={s.id===sessionId?'merchant-thread active':'merchant-thread'} onClick={()=>{setSessionId(s.id);setReply('');}}><span>{s.history?.filter(h=>h.type==='user').slice(-1)[0]?.content||'顾客会话'}</span><small>{s.closed?'已关闭':s.manual_mode?'人工模式':'AI 模式'}</small></button>)}</div>
        <section className="merchant-thread-detail">{!current?<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择会话查看消息"/>:<>
          <div className="merchant-link-row"><Tag color={current.closed?'default':current.manual_mode?'orange':'blue'}>{current.closed?'已关闭':current.manual_mode?'人工模式':'AI 模式'}</Tag><Button loading={busy} disabled={current.closed} onClick={()=>takeover(!current.manual_mode)}>{current.manual_mode?'恢复 AI 回复':'人工接管'}</Button></div>
          <div className="merchant-history">{current.history?.map((h,i)=><article key={i}><b>{h.type==='user'?'顾客':h.type==='system'?'系统':h.sender==='merchant'?'商家':'AI 客服'}</b><p>{h.content}</p></article>)}</div>
          <Input.TextArea aria-label="人工回复" rows={3} maxLength={2000} value={reply} disabled={current.closed||!current.manual_mode} placeholder={current.closed?'此会话已关闭':current.manual_mode?'给顾客回复…':'请先人工接管'} onChange={e=>setReply(e.target.value)}/><Button className="merchant-action" type="primary" onClick={sendReply} disabled={current.closed||!current.manual_mode||!reply.trim()} loading={busy}>发送人工回复</Button>
        </>}</section></div>
      </Card>
    </>}
  </main>;
};
export default MerchantWorkbench;

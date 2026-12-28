import React from 'react';
import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import '@testing-library/jest-dom';
import MerchantWorkbench from './MerchantWorkbench';
import PublicChatPage from './PublicChatPage';
import {MemoryRouter,Route,Routes} from 'react-router-dom';

jest.setTimeout(180000);
beforeEach(()=>{
  localStorage.clear();
  Object.defineProperty(window,'matchMedia',{writable:true,value:jest.fn().mockImplementation(query=>({matches:false,media:query,addListener:jest.fn(),removeListener:jest.fn(),addEventListener:jest.fn(),removeEventListener:jest.fn(),dispatchEvent:jest.fn()}))});
});
const response=(data:unknown,status=200)=>({ok:status<400,status,json:async()=>({success:status<400,data})});
async function click(label:string){const button=()=>screen.getByRole('button',{name:new RegExp('^'+label.split('').join(' *')+'$')});await waitFor(()=>expect(button()).toBeEnabled(),{timeout:15000});fireEvent.click(button());}
function fill(label:string,value:string){fireEvent.change(screen.getByLabelText(label),{target:{value}});}

test('merchant creates a shop, saves FAQ, previews and publishes the credential-free link',async()=>{
  localStorage.setItem('auth_token','admin');
  let shop={id:'internal-a',name:'青禾手作店',public_id:'public-a',published:false,faqs:[] as any[]};
  global.fetch=jest.fn(async(url,options)=>{
    const path=String(url),body=options?.body?JSON.parse(String(options.body)):null;
    if(path==='/api/merchant/shops')return response(options?.method==='POST'?shop:[]);
    if(path.endsWith('/faqs')){shop={...shop,faqs:body.faqs};return response(shop);}
    if(path.endsWith('/preview'))return response({message:'工作日 48 小时内发货'});
    if(path.endsWith('/publish')){shop={...shop,published:body.published};return response(shop);}
    if(path.endsWith('/inbox'))return response([{id:'closed-visitor',updated_at:'T',manual_mode:true,closed:true,history:[{type:'user',content:'旧会话',timestamp:'T'}]}]);
    return response([]);
  }) as any;
  render(<MerchantWorkbench onLogout={()=>{}}/>);
  fill('商店名称','青禾手作店');await click('创建商店');
  await screen.findByText('先配置知识，再开放客服入口');
  await click('添加问题');fill('问题 1','多久发货？');fill('答案 1','工作日 48 小时内发货');
  await click('保存常见问题');
  await screen.findByText('常见问题已保存。');
  fill('测试问题','多久发货？');await click('测试回复');
  await screen.findByText('工作日 48 小时内发货',{selector:'p'});
  await click('发布客服');
  await screen.findByText('客服已发布，可以分享链接。');
  expect((screen.getByLabelText('客服链接') as HTMLInputElement).value).toContain('/support/public-a');
  expect((screen.getByLabelText('网站嵌入代码') as HTMLTextAreaElement).value).not.toContain('internal-a');
  await click('取消发布');
  await screen.findByText('已取消发布，外部访客无法继续访问。');
  expect(screen.queryByLabelText('客服链接')).not.toBeInTheDocument();
  await click('刷新收件箱');
  fireEvent.click(await screen.findByRole('button',{name:/旧会话/}));
  expect(screen.getByLabelText('人工回复')).toBeDisabled();
  expect(screen.getByRole('button',{name:'恢复 AI 回复'})).toBeDisabled();
});

test('public visitor requests handoff and reads human reply without sending admin credentials',async()=>{
  localStorage.setItem('auth_token','admin-secret');
  let history:{type:string;content:string;timestamp:string}[]=[];
  let manual=false;
  global.fetch=jest.fn(async(url,options)=>{
    const path=String(url);
    if(path.endsWith('/shops/public-a'))return response({name:'青禾手作店'});
    if(path.endsWith('/sessions'))return response({session_id:'visitor-a',token:'visitor-only'});
    if(path.endsWith('/chat'))history.push({type:'user',content:'多久发货？',timestamp:'T'},{type:'assistant',content:'需要商家确认。',timestamp:'T'});
    if(path.endsWith('/handoff'))manual=true;
    if(path.endsWith('/history'))return response({history,manual_mode:manual});
    return response({message:'OK'});
  }) as any;
  render(<MemoryRouter initialEntries={['/support/public-a']}><Routes><Route path="/support/:publicId" element={<PublicChatPage/>}/></Routes></MemoryRouter>);
  await screen.findByText('你好，今天有什么可以帮你？');
  fill('输入问题','多久发货？');await click('发送');
  await screen.findByText('需要商家确认。');
  await click('联系人工客服');await screen.findByText('已请求人工');
  history=[...history,{type:'human',content:'店主：周五会发货。',timestamp:'T'}];
  await click('刷新消息');await screen.findByText('店主：周五会发货。');
  for(const [url,options] of (global.fetch as jest.Mock).mock.calls){
    expect(options.headers.Authorization).not.toBe('Bearer admin-secret');
    if(String(url).includes('/sessions/visitor-a/'))expect(options.headers.Authorization).toBe('Bearer visitor-only');
  }
  expect(localStorage.getItem('support_visitor:public-a')).toContain('visitor-only');
});

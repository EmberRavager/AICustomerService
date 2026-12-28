export type FAQ = {id?: string; question: string; answer: string};
export type Shop = {id:string; name:string; public_id:string; published:boolean; faqs:FAQ[]};
export type Entry = {type:string; content:string; timestamp:string; sender?:string};
export type InboxSession = {id:string; updated_at:string; manual_mode:boolean; closed?:boolean; history:Entry[]};
export type Visitor = {session_id:string; token:string};
export type VisitorHistory = {history:Entry[]; manual_mode:boolean};
const base = (process.env.REACT_APP_API_URL || '').replace(/\/$/, '');
export class RequestError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}
async function request<T>(path:string, options:{method?:string; body?:unknown; token?:string|null}={}):Promise<T> {
  const {method='GET',body,token} = options;
  const headers: Record<string,string> = {'Content-Type':'application/json'};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base+path,{method,headers, ...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result = await res.json().catch(() => null);
  if (!res.ok || !result || result.success === false) {
    const detail = result?.detail || result?.message;
    throw new RequestError(typeof detail === 'string' ? detail : `请求失败 (${res.status})`, res.status);
  }
  return result.data;
}
const merchant = <T>(path:string, method='GET',body?:unknown) => request<T>('/api/merchant/shops'+path,{method,body,token:localStorage.getItem('auth_token')});
const shopPath = (id:string)=>'/'+encodeURIComponent(id);
export const merchantApi = {
  login: async (username:string,password:string) => {
    const data = await request<{access_token:string}>('/api/admin/login',{method:'POST',body:{username,password}});
    if (!data?.access_token) throw new Error('登录未返回凭证');
    localStorage.setItem('auth_token',data.access_token);
  },
  list:()=> merchant<Shop[]>(''),
  create:(name:string)=>merchant<Shop>('','POST',{name}),
  get:(id:string)=>merchant<Shop>(shopPath(id)),
  save:(id:string,faqs:FAQ[])=>merchant<Shop>(shopPath(id)+'/faqs','PUT',{faqs}),
  publish:(id:string,published:boolean)=>merchant<Shop>(shopPath(id)+'/publish','POST',{published}),
  preview:(id:string,message:string)=>merchant<{message:string}>(shopPath(id)+'/preview','POST',{message}),
  inbox:(id:string)=>merchant<InboxSession[]>(shopPath(id)+'/inbox'),
  takeover:(id:string,sid:string,enabled:boolean)=>merchant(shopPath(id)+'/inbox/'+encodeURIComponent(sid)+'/takeover','POST',{enabled}),
  reply:(id:string,sid:string,message:string)=>merchant(shopPath(id)+'/inbox/'+encodeURIComponent(sid)+'/reply','POST',{message}),
};
const publicPath=(id:string)=>'/api/public/shops/'+encodeURIComponent(id);
const sessionPath=(id:string,v:Visitor)=>publicPath(id)+'/sessions/'+encodeURIComponent(v.session_id);
export const publicApi = {
  shop:(id:string)=>request<{name:string}>(publicPath(id)),
  start:(id:string)=>request<Visitor>(publicPath(id)+'/sessions',{method:'POST'}),
  history:(id:string,v:Visitor)=>request<VisitorHistory>(sessionPath(id,v)+'/history',{token:v.token}),
  ask:(id:string,v:Visitor,message:string)=>request<{message:string}>(sessionPath(id,v)+'/chat',{method:'POST',body:{message},token:v.token}),
  handoff:(id:string,v:Visitor)=>request(sessionPath(id,v)+'/handoff',{method:'POST',token:v.token}),
};
const visitorKey=(id:string)=>'support_visitor:'+id;
export function loadVisitor(id:string):Visitor|null {
  try {
    const raw=localStorage.getItem(visitorKey(id));
    const saved=raw && JSON.parse(raw);
    return saved && typeof saved.token==='string' && typeof saved.session_id==='string' ? saved:null;
  } catch {return null;}
}
export function saveVisitor(id:string,v:Visitor|null) {
  try {
    if(v) localStorage.setItem(visitorKey(id),JSON.stringify(v));
    else localStorage.removeItem(visitorKey(id));
  } catch { /* browsers may block third-party storage; session lives in memory */ }
}
export function supportLink(publicId:string) {
  return window.location.origin+'/support/'+encodeURIComponent(publicId);
}
export function embedCode(id:string) {
  return `<iframe src="${supportLink(id)}?embed=1" title="在线客服" width="360" height="560" style="border:0;max-width:100%" loading="lazy"></iframe>`;
}
